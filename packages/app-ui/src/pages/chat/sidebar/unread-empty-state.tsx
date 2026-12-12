import { t } from "@/lib/i18n";

/**
 * Shown in the Chats sidebar when "Unread only" is active and no unmuted
 * unread conversations remain:
 * - `compact`: quiet left-aligned footer row under the kept selected conversation
 *   so the sidebar stays aligned and never drops a giant centered block into space.
 * - full: centered empty state when zero rows are shown at all.
 */
export function UnreadEmptyState({
  compact = false,
  onShowAll,
}: {
  /** Compact inline row when rendered below a kept selected conversation row. */
  compact?: boolean;
  onShowAll: () => void;
}): JSX.Element {
  if (compact) {
    return (
      <div
        data-unread-empty-state
        className="flex items-center justify-between gap-2 px-2.5 pt-1 text-xs text-text-muted"
      >
        <span className="truncate">{t("chat.noOtherUnreadChats")}</span>
        <button
          type="button"
          onClick={onShowAll}
          className="shrink-0 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary focus-outline"
        >
          {t("chat.showAllChats")}
        </button>
      </div>
    );
  }

  return (
    <div
      data-unread-empty-state
      className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-10 text-center"
    >
      <p className="text-xs text-text-muted">{t("chat.noUnreadChats")}</p>
      <button
        type="button"
        onClick={onShowAll}
        className="inline-flex h-6 items-center rounded-(--control-radius) border border-border px-2.5 text-xs font-medium text-text-secondary transition-colors hover:border-(--border-control-hover) hover:bg-text-primary/[0.04] hover:text-text-primary focus-outline"
      >
        {t("chat.showAllChats")}
      </button>
    </div>
  );
}
