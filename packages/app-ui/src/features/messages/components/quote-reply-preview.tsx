import { useMemo } from "react";
import type { MessageAuthorDto, QuotedMessagePreviewDto } from "@silverhand/shared";
import { CloseIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { presentAuthor } from "../model/author-presentation";
import { formatQuotedPreviewText } from "../quote-reply-to-composer";
import { AuthorAvatarView } from "./author-avatar-view";
import { useAuthorAvatarObjectUrls } from "../hooks/author-avatar-hooks";

const EMPTY_AUTHORS: readonly (MessageAuthorDto | null)[] = [];

/** Compact quote-reply strip rendered above a message body/bubble.
 *  Avatar + Author + length-limited excerpt, with no vertical bar. */
export function MessageQuotePreview({
  quote,
  alignRight,
  agentAvatarUrls,
  humanAvatarUrls,
  onLocateMessage,
}: {
  quote: QuotedMessagePreviewDto;
  alignRight: boolean;
  agentAvatarUrls?: ReadonlyMap<string, string | null>;
  humanAvatarUrls?: ReadonlyMap<string, string | null>;
  onLocateMessage?: (messageId: string) => void;
}): JSX.Element {
  const unavailable = quote.unavailable === true;
  const presentation = !unavailable && quote.author ? presentAuthor(quote.author) : null;
  const text = formatQuotedPreviewText(quote);
  const clickable = !unavailable && onLocateMessage !== undefined;

  const content = (
    <>
      {presentation ? (
        <AuthorAvatarView
          avatar={presentation.avatar}
          size={16}
          label={presentation.label}
          agentAvatarUrls={agentAvatarUrls}
          humanAvatarUrls={humanAvatarUrls}
          className="shrink-0"
        />
      ) : null}
      {presentation ? (
        <span className="shrink-0 font-medium text-text-secondary">{presentation.label}</span>
      ) : null}
      {text ? (
        <span
          className={cn(
            "min-w-0 truncate",
            unavailable ? "italic text-text-muted" : "text-text-muted",
          )}
        >
          {text}
        </span>
      ) : null}
    </>
  );

  const sharedClassName = cn(
    "inline-flex max-w-[min(100%,360px)] items-center gap-1.5 rounded-(--chip-radius) bg-(--chip-bg) px-2.5 py-1 text-xs leading-4",
    alignRight && "ml-auto",
    clickable && "cursor-pointer transition-colors hover:bg-(--chip-bg-hover) focus-outline",
  );

  if (clickable) {
    return (
      <button
        type="button"
        data-quote-preview
        onClick={() => onLocateMessage(quote.id)}
        className={sharedClassName}
      >
        {content}
      </button>
    );
  }

  return (
    <div data-quote-preview className={sharedClassName}>
      {content}
    </div>
  );
}

/** Dismissible quote-reply strip mounted above the composer editor. */
export function ComposerQuoteBar({
  quote,
  onCancel,
}: {
  quote: QuotedMessagePreviewDto;
  onCancel: () => void;
}): JSX.Element {
  const authors = useMemo(() => (quote.author ? [quote.author] : EMPTY_AUTHORS), [quote.author]);
  const { agentAvatarUrls, humanAvatarUrls } = useAuthorAvatarObjectUrls(authors);
  const presentation = quote.author ? presentAuthor(quote.author) : null;
  const text = formatQuotedPreviewText(quote);

  return (
    <div className="px-2 pt-2">
      <div
        data-composer-quote-bar
        className="flex min-w-0 items-center justify-between gap-2 rounded-(--chip-radius) bg-(--chip-bg) px-2.5 py-1.5 text-xs"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {presentation ? (
            <AuthorAvatarView
              avatar={presentation.avatar}
              size={16}
              label={presentation.label}
              agentAvatarUrls={agentAvatarUrls}
              humanAvatarUrls={humanAvatarUrls}
              className="shrink-0"
            />
          ) : null}
          {presentation ? (
            <span className="shrink-0 font-medium text-text-secondary">{presentation.label}</span>
          ) : null}
          {text ? <span className="min-w-0 truncate text-text-muted">{text}</span> : null}
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("messages.cancelQuoteReply")}
          title={t("messages.cancelQuoteReply")}
          className="flex size-5 shrink-0 items-center justify-center rounded-(--chip-radius) text-text-muted transition-colors hover:bg-(--chip-bg-hover) hover:text-text-primary focus-outline"
        >
          <CloseIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
