import { useEffect, useState } from "react";
import type { AttachmentSnapshot } from "@silverhand/shared";
import { getPlatform } from "@/platform";
import {
  getAttachmentBlobUrl,
  loadAttachmentBlobUrl,
  useAttachmentBlobToken,
} from "@/features/attachments/attachment-blob-cache";
import { t } from "@/lib/i18n";
import { saveAttachmentToDisk } from "../model/save-attachment";
import { AttachmentDownloadGlyph } from "./attachment-task-glyph";
import { AttachmentLabelBadge, formatBytes } from "./message-attachments";

type MediaKind = "audio" | "video";

/**
 * Resolves a playable URL for an audio/video attachment:
 * - On hosts with privileged authenticated Range streaming (Desktop
 *   `silverhand-media://`), returns the streaming URL directly so Chromium
 *   seeks and buffers via HTTP `206` without loading large media into RAM.
 * - On non-streaming hosts, defers full-file blob download until the user
 *   explicitly clicks to play.
 */
function useAttachmentMediaUrl(attachmentId: string): {
  url: string | null;
  loading: boolean;
  error: string | null;
  loadOnDemand: () => void;
} {
  const token = useAttachmentBlobToken(attachmentId);
  const streamUrl = getPlatform().client.getAttachmentMediaUrl?.(attachmentId, token) ?? null;

  const [blobState, setBlobState] = useState<{
    token: string;
    url: string | null;
    loading: boolean;
    error: string | null;
  }>(() => ({
    token,
    url: streamUrl ? null : (getAttachmentBlobUrl(attachmentId) ?? null),
    loading: false,
    error: null,
  }));

  useEffect(() => {
    if (streamUrl) return;
    setBlobState((prev) =>
      prev.token === token
        ? prev
        : {
            token,
            url: getAttachmentBlobUrl(attachmentId) ?? null,
            loading: false,
            error: null,
          },
    );
  }, [attachmentId, streamUrl, token]);

  function loadOnDemand(): void {
    if (streamUrl || blobState.loading) return;
    setBlobState({ token, url: null, loading: true, error: null });
    void loadAttachmentBlobUrl(attachmentId)
      .then((url) => {
        setBlobState((prev) =>
          prev.token === token ? { token, url, loading: false, error: null } : prev,
        );
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        setBlobState((prev) =>
          prev.token === token ? { token, url: null, loading: false, error: message } : prev,
        );
      });
  }

  return {
    url: streamUrl ?? blobState.url,
    loading: !streamUrl && blobState.loading,
    error: !streamUrl ? blobState.error : null,
    loadOnDemand,
  };
}

export function AttachmentMediaTile({
  attachment,
  kind,
  label,
  canExport = true,
  onMediaError,
}: {
  attachment: AttachmentSnapshot;
  kind: MediaKind;
  label?: string;
  canExport?: boolean;
  onMediaError: () => void;
}): JSX.Element {
  const { url, loading, error, loadOnDemand } = useAttachmentMediaUrl(attachment.id);
  const controlsList = canExport ? undefined : "nodownload";

  if (kind === "audio") {
    return (
      <div
        data-attachment-media="audio"
        className="flex w-[min(320px,100%)] min-w-0 flex-col gap-1"
      >
        <div className="flex flex-col gap-1.5 overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating px-2.5 py-2">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <span className="min-w-0 flex-1 truncate font-medium text-text-primary">
              {attachment.filename}
            </span>
            <span className="shrink-0 text-(length:--text-badge) text-text-muted">
              {formatBytes(attachment.size)}
            </span>
            {canExport ? (
              <button
                type="button"
                onClick={() => void saveAttachmentToDisk(attachment)}
                className="flex shrink-0 items-center justify-center text-text-muted hover:text-text-primary focus-outline"
                title={t("messages.download")}
                aria-label={t("messages.downloadFile", { file: attachment.filename })}
              >
                <AttachmentDownloadGlyph attachmentId={attachment.id} />
              </button>
            ) : null}
          </div>
          {url ? (
            <audio
              controls
              preload="metadata"
              controlsList={controlsList}
              src={url}
              onError={onMediaError}
              className="h-9 w-full"
            />
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={loadOnDemand}
              className="flex h-9 w-full items-center justify-center rounded-(--control-radius) bg-bg-hover/60 px-2 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary focus-outline disabled:opacity-60"
            >
              {loading ? t("messages.loading") : (error ?? attachment.filename)}
            </button>
          )}
        </div>
        {label ? <AttachmentLabelBadge label={label} /> : null}
      </div>
    );
  }

  return (
    <div data-attachment-media="video" className="flex w-[min(360px,100%)] min-w-0 flex-col gap-1">
      <div className="overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating">
        {url ? (
          <video
            controls
            playsInline
            preload="metadata"
            controlsList={controlsList}
            src={url}
            onError={onMediaError}
            className="block max-h-[280px] w-full bg-black object-contain"
          />
        ) : (
          <button
            type="button"
            disabled={loading}
            onClick={loadOnDemand}
            className="flex h-44 w-full items-center justify-center bg-black/85 px-4 text-xs text-white/85 hover:bg-black/75 focus-outline disabled:opacity-60"
          >
            {loading ? t("messages.loading") : (error ?? attachment.filename)}
          </button>
        )}
        <div className="flex items-center gap-2 border-t border-border-subtle px-2.5 py-1.5 text-xs text-text-secondary">
          <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
          <span className="shrink-0 text-(length:--text-badge) text-text-muted">
            {formatBytes(attachment.size)}
          </span>
          {canExport ? (
            <button
              type="button"
              onClick={() => void saveAttachmentToDisk(attachment)}
              className="flex shrink-0 items-center justify-center text-text-muted hover:text-text-primary focus-outline"
              title={t("messages.download")}
              aria-label={t("messages.downloadFile", { file: attachment.filename })}
            >
              <AttachmentDownloadGlyph attachmentId={attachment.id} />
            </button>
          ) : null}
        </div>
      </div>
      {label ? <AttachmentLabelBadge label={label} /> : null}
    </div>
  );
}
