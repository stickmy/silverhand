import type { AttachmentSnapshot, MessageDto, QuotedMessagePreviewDto } from "@silverhand/shared";
import { t } from "@/lib/i18n";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";

const QUOTE_REPLY_EVENT = "silverhand:quote-reply-to-composer";
const QUOTE_EXCERPT_MAX_CHARS = 160;

interface QuoteReplyDetail {
  draftKey: string;
  preview: QuotedMessagePreviewDto;
}

function summarizeAttachments(
  attachments: readonly AttachmentSnapshot[] | null | undefined,
): QuotedMessagePreviewDto["attachments"] {
  if (!attachments || attachments.length === 0) {
    return null;
  }
  const first = attachments[0]!;
  const firstKind = first.content_type.startsWith("image/")
    ? "image"
    : first.content_type.startsWith("video/")
      ? "video"
      : first.content_type.startsWith("audio/")
        ? "audio"
        : "file";
  return {
    count: attachments.length,
    first_kind: firstKind,
    first_filename: first.filename,
  };
}

function collapseExcerpt(content: string): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (compact.length <= QUOTE_EXCERPT_MAX_CHARS) {
    return compact;
  }
  return `${compact.slice(0, QUOTE_EXCERPT_MAX_CHARS - 1)}…`;
}

/** Build a client-side preview matching the server's `QuotedMessagePreviewDto` shape. */
export function buildQuotedMessagePreview(message: MessageDto): QuotedMessagePreviewDto {
  return {
    id: message.id,
    author: message.author,
    excerpt: collapseExcerpt(message.content),
    attachments: summarizeAttachments(message.attachments),
  };
}

/** Single-line summary string for a quoted message preview (shared by web & native). */
export function formatQuotedPreviewText(quote: QuotedMessagePreviewDto): string {
  if (quote.unavailable) {
    return t("messages.quotedMessageUnavailable");
  }
  const text = plainTextFromMarkdown(quote.excerpt).trim();
  if (text.length > 0) {
    return text;
  }
  if (quote.attachments) {
    const label =
      quote.attachments.first_kind === "image" ? t("messages.image") : t("messages.file");
    return quote.attachments.count > 1
      ? `[${label}] ${quote.attachments.first_filename} (+${quote.attachments.count - 1})`
      : `[${label}] ${quote.attachments.first_filename}`;
  }
  return "";
}

/** Set the quote-reply target on the composer identified by `draftKey`. */
export function requestQuoteReplyInComposer(
  draftKey: string,
  preview: QuotedMessagePreviewDto,
): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<QuoteReplyDetail>(QUOTE_REPLY_EVENT, { detail: { draftKey, preview } }),
  );
}

/** Subscribe the composer at `draftKey` to inbound quote-reply requests. */
export function onQuoteReplyInComposer(
  draftKey: string,
  handler: (preview: QuotedMessagePreviewDto) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<QuoteReplyDetail>).detail;
    if (detail && detail.draftKey === draftKey) {
      handler(detail.preview);
    }
  };
  window.addEventListener(QUOTE_REPLY_EVENT, listener);
  return () => window.removeEventListener(QUOTE_REPLY_EVENT, listener);
}
