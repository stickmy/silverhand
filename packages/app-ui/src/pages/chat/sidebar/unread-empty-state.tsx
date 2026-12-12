import { EmptyState } from "@/components/ui/empty-state";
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
    <EmptyState
      size="compact"
      title={compact ? t("chat.noOtherUnreadChats") : t("chat.noUnreadChats")}
      action={{ label: t("chat.showAllChats"), onClick: onShowAll }}
      className={compact ? "pt-3 pb-2" : "flex-1"}
    />
  );
}
