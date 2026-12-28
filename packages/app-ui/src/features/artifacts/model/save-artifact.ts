import {
  apiPaths,
  type ArtifactDetailDto,
  type ArtifactSummaryDto,
  type ArtifactVersionDto,
  type SearchDto,
} from "@silverhand/shared";
import { api, fetchArtifactFileBytes } from "@/lib/api";
import { getPlatform } from "@/platform";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { describeArtifactActionError } from "@/features/artifacts/components/artifact-composer-primitives";
import { extractArtifactNumbers } from "./extract-artifact-refs";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Packs files into an uncompressed (Store, method 0) PKZIP archive with UTF-8
 * filenames. Dependency-free and natively readable by macOS Archive Utility,
 * Windows Explorer, and iOS Files.
 */
export function buildStoreZip(
  files: ReadonlyArray<{ path: string; bytes: Uint8Array }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const cleanPath = file.path.replace(/^\/+/, "");
    const nameBytes = encoder.encode(cleanPath);
    const data = file.bytes;
    const checksum = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method: store
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0, true); // Mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory header signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cv.setUint16(10, 0, true); // Compression method: store
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
}

function safeFileStem(title: string, fallback: string): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ");
  return cleaned || fallback;
}

function entryBasename(relPath: string): string {
  const parts = relPath.split("/").filter(Boolean);
  return parts.at(-1) ?? relPath;
}

function singleFileDownloadName(title: string, entryPath: string): string {
  const base = entryBasename(entryPath);
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot) : "";
  const stem = safeFileStem(title, "");
  if (!stem) return base;
  if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) {
    return stem;
  }
  return `${stem}${ext}`;
}

/**
 * Downloads an artifact to disk using the platform's native save dialog:
 * single-file artifacts save their entry file directly; multi-file bundles
 * package all version files into a `<title>.zip` archive.
 */
export async function saveArtifactToDisk(
  artifact: Pick<
    ArtifactSummaryDto,
    "id" | "title" | "current_version" | "entry_path" | "file_count"
  > & { versions?: ArtifactVersionDto[] },
  version?: number,
): Promise<void> {
  const targetVersion = version ?? artifact.current_version;
  try {
    let filename: string;
    let bytes: Uint8Array;
    let detail: ArtifactDetailDto | null = null;

    const versionMeta = artifact.versions?.find((v) => v.version === targetVersion);
    let fileCount: number;
    let entryPath: string;
    if (targetVersion === artifact.current_version) {
      fileCount = artifact.file_count;
      entryPath = artifact.entry_path;
    } else if (versionMeta) {
      fileCount = versionMeta.file_count;
      entryPath = versionMeta.entry_path;
    } else {
      detail = await api<ArtifactDetailDto>(
        `${apiPaths.artifact(artifact.id)}?version=${encodeURIComponent(String(targetVersion))}`,
      );
      const fetchedMeta = detail.versions.find((v) => v.version === targetVersion);
      fileCount = fetchedMeta?.file_count ?? detail.files.length;
      entryPath = fetchedMeta?.entry_path ?? detail.files[0]?.rel_path ?? detail.entry_path;
    }

    if (fileCount <= 1) {
      const fetched = await fetchArtifactFileBytes(artifact.id, targetVersion, entryPath);
      filename = singleFileDownloadName(detail?.title ?? artifact.title, entryPath);
      bytes = fetched.bytes;
    } else {
      if (!detail) {
        detail = await api<ArtifactDetailDto>(
          `${apiPaths.artifact(artifact.id)}?version=${encodeURIComponent(String(targetVersion))}`,
        );
      }
      const entries = await Promise.all(
        detail.files.map(async (f) => {
          const fetched = await fetchArtifactFileBytes(artifact.id, targetVersion, f.rel_path);
          return { path: f.rel_path, bytes: fetched.bytes };
        }),
      );
      filename = `${safeFileStem(detail.title, `artifact-${detail.artifact_number}`)}.zip`;
      bytes = buildStoreZip(entries);
    }

    const result = await getPlatform().files.saveAttachment({ filename, bytes });
    if (result.ok) {
      toast.success(t("messages.saved"));
      return;
    }
    if ("canceled" in result) return;
    toast.error(t("messages.saveFailed", { reason: result.reason }));
  } catch (err) {
    toast.error(
      t("messages.saveFailed", {
        reason: describeArtifactActionError(err, t("conversationShell.download")),
      }),
    );
  }
}

/**
 * Finds the most recent message in `channelId` referencing `#artifact:<num>`.
 */
export async function findArtifactMessage(
  channelId: string,
  artifactNumber: number,
): Promise<{ messageId: string; threadRootId: string | null } | null> {
  const params = new URLSearchParams({
    conversation_id: channelId,
    q: `#artifact:${artifactNumber}`,
    limit: "10",
  });
  const res = await api<SearchDto>(`${apiPaths.search}?${params.toString()}`);
  for (const hit of res.results) {
    if (hit.type !== "message") continue;
    if (extractArtifactNumbers(hit.message.content).includes(artifactNumber)) {
      return {
        messageId: hit.message.id,
        threadRootId: hit.message.thread_root_id ?? null,
      };
    }
  }
  return null;
}
