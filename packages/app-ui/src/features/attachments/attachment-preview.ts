import { effectiveAttachmentMime } from "@silverhand/shared";

export type AttachmentPreviewKind = "markdown" | "html";

/**
 * The previewer kind for an attachment, or `null` when it has no in-app
 * previewer. Never throws — an empty or malformed content type degrades to the
 * filename suffix, and an unknown suffix degrades to `null`.
 */
export function attachmentPreviewKind(
  contentType: string,
  filename: string,
): AttachmentPreviewKind | null {
  const mime = effectiveAttachmentMime(contentType, filename);
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/html") return "html";
  return null;
}
