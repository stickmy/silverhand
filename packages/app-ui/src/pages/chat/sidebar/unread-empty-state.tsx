import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

/**
 * Shown in the Chats sidebar when "Unread only" is active and no unmuted
 * unread conversations remain (either alone or below the kept selected row).
 */
export function UnreadEmptyState({
  compact = false,
  onShowAll,
}: {
  /** Compact spacing when rendered below a kept selected conversation row. */
  compact?: boolean;
  onShowAll: () => void;
}): JSX.Element {
  return (
    <div
      data-unread-empty-state
      className={cn(
        "flex flex-col items-center justify-center gap-2 px-3 text-center",
        compact ? "py-4" : "flex-1 py-10",
      )}
    >
      <p className="text-xs text-text-muted">{t("chat.noUnreadChats")}</p>
      <Button type="button" variant="ghost" size="sm" onClick={onShowAll}>
        {t("chat.showAllChats")}
      </Button>
    </div>
  );
}
