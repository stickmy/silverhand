import { getPlatform } from "@/platform";
import { fetchAttachmentBytes } from "@/lib/api";
import { useState, type ReactNode } from "react";
import { DocumentIcon, ExpandIcon } from "@/icons";
import { useCompactLayout } from "@/navigation/layout";
import type { AttachmentSnapshot } from "@silverhand/shared";
import { attachmentMediaKind, resolveAttachmentLabels } from "@silverhand/shared";
import {
  attachmentImageUrl,
  useAttachmentImage,
} from "@/features/attachments/use-attachment-image";
import { AttachmentMediaTile } from "./attachment-media-tile";
import { Lightbox } from "./lightbox";
import { AttachmentDownloadGlyph, AttachmentTaskGlyph } from "./attachment-task-glyph";
import { saveAttachmentToDisk } from "../model/save-attachment";
import { openAttachmentExternally } from "../model/open-attachment";
import { attachmentPreviewKind } from "@/features/attachments/attachment-preview";
import { t } from "@/lib/i18n";

export function AttachmentList({
  attachments,
  lead,
  canExport = true,
  onOpenAttachment,
  onExpandAttachment,
}: {
  attachments: AttachmentSnapshot[];
  /** Leads the strip as its first item, so it sits right before the first tile
   *  on either side: an own attachment-only message's hover time. Wrapping the
   *  strip in a box beside it instead would size the tiles against their own
   *  width again. */
  lead?: ReactNode;
  /** Whether the viewer may export (download / open-external) an attachment.
   *  `false` for a non-member browsing a public channel: inline
   *  PREVIEW stays, but the download / open affordances are withheld. */
  canExport?: boolean;
  /** Preview a md/html attachment beside the conversation. Absent → the tile
   *  keeps the open-with-OS main click for every type. */
  onOpenAttachment?: (attachment: AttachmentSnapshot) => void;
  /** Preview a md/html attachment in a main-pane tab. */
  onExpandAttachment?: (attachment: AttachmentSnapshot) => void;
}): JSX.Element {
  // Resolve every tile's label once at the list level so ordinals match the
  // agent-facing stdin suffix exactly (same shared resolver). This lets a
  // reader map an agent's "Image #1" back to the actual tile (#task:1324).
  const labels = resolveAttachmentLabels(attachments);
  const [expanded, setExpanded] = useState(false);

  const images = attachments.filter(isImageAttachment);
  const stacked = images.length >= STACK_MIN_IMAGES && !expanded;

  const tile = (att: AttachmentSnapshot, i: number): JSX.Element => (
    <AttachmentTile
      key={att.id}
      attachment={att}
      label={labels[i]}
      canExport={canExport}
      onOpenAttachment={onOpenAttachment}
      onExpandAttachment={onExpandAttachment}
    />
  );

  return (
    <div data-attachment-list className="mt-2 flex flex-wrap items-start gap-2">
      {lead}
      {stacked ? (
        <>
          <ImageStack images={images} onExpand={() => setExpanded(true)} />
          {attachments.map((att, i) => (isImageAttachment(att) ? null : tile(att, i)))}
        </>
      ) : (
        attachments.map(tile)
      )}
      {images.length >= STACK_MIN_IMAGES && expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="self-end rounded-(--control-radius) px-1.5 py-0.5 text-(length:--text-meta) text-text-muted hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          {t("messages.showFewerImages")}
        </button>
      ) : null}
    </div>
  );
}

/** Two or more images in one message fold into a stack; one image stays as is. */
const STACK_MIN_IMAGES = 2;

function isImageAttachment(attachment: AttachmentSnapshot): boolean {
  return attachmentMediaKind(attachment.content_type, attachment.filename) === "image";
}

/** Tilt of the cards behind the top picture, nearest first. */
const STACK_TILTS = [-6, 5];

/**
 * The folded form: the first picture on top, the next two tilted behind it so
 * the pile reads as several pictures at a glance.
 */
function ImageStack({
  images,
  onExpand,
}: {
  images: AttachmentSnapshot[];
  onExpand: () => void;
}): JSX.Element | null {
  const first = images[0];
  const { load, onImageError } = useAttachmentImage(first?.id ?? "", first !== undefined);
  const imageUrl = attachmentImageUrl(load);
  const behind = images.slice(1, 1 + STACK_TILTS.length);
  const label = t("messages.imageCount", { count: images.length });

  if (!first) {
    return null;
  }

  // The padding keeps the tilted corners inside the row instead of over the
  // text above and the reactions below.
  return (
    <button
      type="button"
      data-image-stack
      onClick={onExpand}
      aria-label={label}
      title={label}
      className="relative block max-w-[min(340px,100%)] rounded-(--chip-radius) p-2.5 focus-outline"
    >
      {behind
        .map((image, i) => <StackCard key={image.id} attachment={image} tilt={STACK_TILTS[i]!} />)
        .reverse()}
      <span className="relative block overflow-hidden rounded-(--chip-radius) bg-bg-floating shadow-[0_2px_8px_rgb(0_0_0/0.18)]">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={first.filename}
            onError={onImageError}
            className="block max-h-64 max-w-full object-contain"
          />
        ) : (
          <span className="flex h-32 w-48 items-center justify-center text-xs text-text-muted">
            {load.status === "failed" ? first.filename : t("messages.loading")}
          </span>
        )}
        <span className="absolute bottom-1.5 left-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-(length:--text-badge) leading-none text-white">
          {label}
        </span>
      </span>
    </button>
  );
}

function StackCard({
  attachment,
  tilt,
}: {
  attachment: AttachmentSnapshot;
  tilt: number;
}): JSX.Element {
  const { load } = useAttachmentImage(attachment.id, true);
  const imageUrl = attachmentImageUrl(load);

  return (
    <span
      aria-hidden
      className="absolute inset-2.5 overflow-hidden rounded-(--chip-radius) bg-bg-elevated shadow-[0_2px_8px_rgb(0_0_0/0.18)]"
      style={{ transform: `rotate(${tilt}deg)` }}
    >
      {imageUrl ? <img src={imageUrl} alt="" className="size-full object-cover" /> : null}
    </span>
  );
}

export function AttachmentTile({
  attachment,
  label,
  canExport = true,
  onOpenAttachment,
  onExpandAttachment,
}: {
  attachment: AttachmentSnapshot;
  label?: string;
  canExport?: boolean;
  onOpenAttachment?: (attachment: AttachmentSnapshot) => void;
  onExpandAttachment?: (attachment: AttachmentSnapshot) => void;
}): JSX.Element {
  const compact = useCompactLayout();
  const mediaKind = attachmentMediaKind(attachment.content_type, attachment.filename);
  const isImage = mediaKind === "image";
  const [mediaDecodeFailed, setMediaDecodeFailed] = useState(false);
  // The owner supplies the destination tab controller, directly or via a sibling
  // pane relay. Legacy generic MIME types still classify by filename suffix.
  const previewable =
    onOpenAttachment != null &&
    attachmentPreviewKind(attachment.content_type, attachment.filename) != null;
  // A cache hit (the composer's local file, or an earlier fetch) shows without a
  // loading frame; an in-place update (#task:1769) swaps the picture without
  // unmounting it.
  const { load, onImageError } = useAttachmentImage(attachment.id, isImage);
  const imageUrl = attachmentImageUrl(load);
  const decodeFailed = load.status === "failed" && load.cause === "decode";
  const loadError = load.status === "failed" && load.cause === "fetch" ? load.message : null;
  const [openError, setOpenError] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  async function downloadAndOpen(): Promise<void> {
    // Non-image attachments must NOT be opened via `window.open(blob_url)` —
    // Electron's setWindowOpenHandler hands the URL to
    // `shell.openExternal`, which can't resolve `blob:` URLs (they're
    // scoped to the renderer process). The result was that clicking
    // any non-image attachment silently did nothing — the symptom that
    // surfaced as the original `.html` bug (`#task:383`).
    //
    // Instead: fetch the bytes through the authenticated backend route,
    // ship them to main over IPC, and let main write a temp file +
    // `shell.openPath`. The OS default handler picks the right app from the
    // extension. HTML therefore opens in the user's real browser, not in
    // any Electron-controlled WebContents — which keeps untrusted HTML
    // outside the app's process tree.
    //
    // Main applies a strict extension allowlist (`isSafeOpenExtension`);
    // `unsafe_extension` and IPC failures surface through the shared
    // `open-attachment` helper — this tile shows them as an inline error
    // (the chip has its own error slot); the Attachments panel opts into
    // toasts.
    await openAttachmentExternally(attachment, {
      onInlineError: (msg) => setOpenError(msg),
    });
  }

  if (isImage && !decodeFailed) {
    return (
      // The width cap sits on the tile, where the percentage resolves against the
      // row. On the <img> it is cyclic while the tile sizes itself, so the tile
      // took the image's natural width and the frame ran far past the picture.
      <div className="flex min-w-0 max-w-[min(320px,100%)] flex-col gap-1">
        <button
          type="button"
          onClick={() => imageUrl && setLightboxOpen(true)}
          disabled={!imageUrl}
          className="block max-w-full overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating focus-outline"
          title={`${attachment.filename} (${formatBytes(attachment.size)})`}
        >
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={attachment.filename}
              onError={onImageError}
              className="block max-h-64 max-w-full cursor-zoom-in object-contain"
            />
          ) : (
            <div className="flex h-32 w-48 items-center justify-center text-xs text-text-muted">
              {loadError ?? t("messages.loading")}
            </div>
          )}
        </button>
        {label ? <AttachmentLabelBadge label={label} /> : null}
        {imageUrl ? (
          <Lightbox
            open={lightboxOpen}
            onOpenChange={setLightboxOpen}
            src={imageUrl}
            loadExportBytes={async () => (await fetchAttachmentBytes(attachment.id)).bytes}
            attachmentId={attachment.id}
            alt={attachment.filename}
            // Preview stays; download is a member export. Omitting
            // `onDownload` hides the Lightbox's download action (Copy remains).
            onDownload={canExport ? () => saveAttachmentToDisk(attachment) : undefined}
          />
        ) : null}
      </div>
    );
  }

  if ((mediaKind === "audio" || mediaKind === "video") && !mediaDecodeFailed) {
    return (
      <AttachmentMediaTile
        attachment={attachment}
        kind={mediaKind}
        label={label}
        canExport={canExport}
        onMediaError={() => setMediaDecodeFailed(true)}
      />
    );
  }

  if (!canExport) {
    // Non-member preview: a non-image attachment has no inline
    // render, so its "preview" is the file reference itself — a static,
    // non-interactive chip. Clicking would download-and-open (an export), so
    // the whole tile is inert and the explicit Download button is omitted.
    return (
      <div className="flex min-w-0 max-w-[min(320px,100%)] flex-col gap-1">
        <div
          className="flex items-center gap-2 overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating px-2 py-1.5 text-xs text-text-secondary"
          title={`${attachment.filename} (${formatBytes(attachment.size)})`}
        >
          <DocumentIcon className="size-4 shrink-0 text-text-muted" />
          <span className="min-w-0 truncate">{attachment.filename}</span>
          <span className="shrink-0 text-(length:--text-badge) text-text-muted">
            {formatBytes(attachment.size)}
          </span>
        </div>
        {label ? <AttachmentLabelBadge label={label} /> : null}
      </div>
    );
  }

  return (
    // The cap sits on the tile, not the chip: on the chip the percentage is cyclic
    // while the tile sizes itself, so the tile kept the full filename's width and
    // the chip sat at its left, off the row's right edge on an own message.
    <div className="flex min-w-0 max-w-[min(320px,100%)] flex-col gap-1">
      <div className="flex items-stretch overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating focus-outline-within">
        <button
          type="button"
          disabled={!previewable && !getPlatform().files.openAttachmentExternal}
          onClick={previewable ? () => onOpenAttachment?.(attachment) : downloadAndOpen}
          className="group flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-xs text-text-secondary hover:text-text-primary focus:outline-none"
          title={openError ?? `${attachment.filename} (${formatBytes(attachment.size)})`}
        >
          <AttachmentTaskGlyph task="open" attachmentId={attachment.id} className="size-4">
            <DocumentIcon className="size-4 shrink-0 text-text-muted group-hover:text-text-primary" />
          </AttachmentTaskGlyph>
          <span className="min-w-0 truncate">{attachment.filename}</span>
          <span className="shrink-0 text-(length:--text-badge) text-text-muted group-hover:text-text-primary">
            {formatBytes(attachment.size)}
          </span>
        </button>
        {previewable && onExpandAttachment && !compact ? (
          <button
            type="button"
            onClick={() => onExpandAttachment(attachment)}
            className="flex shrink-0 items-center justify-center px-1 text-text-muted hover:text-text-primary focus-outline"
            title={t("messages.openInMainPane")}
            aria-label={t("messages.openFileInMainPane", { file: attachment.filename })}
          >
            <ExpandIcon className="size-3.5" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void saveAttachmentToDisk(attachment)}
          className="flex shrink-0 items-center justify-center pr-2 pl-1 text-text-muted hover:text-text-primary focus-outline"
          title={t("messages.download")}
          aria-label={t("messages.downloadFile", { file: attachment.filename })}
        >
          <AttachmentDownloadGlyph attachmentId={attachment.id} />
        </button>
      </div>
      {label ? <AttachmentLabelBadge label={label} /> : null}
    </div>
  );
}

/** The `Image #N` / `File #N` reference caption under a received attachment
 *  tile (#task:1324). It's a reference identifier, not a status/action badge —
 *  so it's rendered as light, document-caption-style text centered under the
 *  tile, NOT an accent pill (which would over-read as a chip and steal the
 *  saturated-hue budget). Non-interactive here (unlike the composer's insert
 *  button): on a sent message the label is already fixed. */
export function AttachmentLabelBadge({ label }: { label: string }): JSX.Element {
  return (
    <span className="block w-full text-center font-mono text-(length:--text-badge) text-text-muted">
      {label}
    </span>
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
