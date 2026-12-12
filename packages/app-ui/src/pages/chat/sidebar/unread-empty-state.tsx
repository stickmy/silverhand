import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/lib/i18n";

/**
 * Shown in the Chats sidebar when "Unread only" is active and no unmuted
 * unread conversations remain (either alone or below the kept selected row).
 */
export function UnreadEmptyState({
  hasSelectedRow = false,
  onShowAll,
}: {
  /** True when the currently open conversation remains pinned above the empty state. */
  hasSelectedRow?: boolean;
  onShowAll: () => void;
}): JSX.Element {
  return (
    <EmptyState
      size="compact"
      title={hasSelectedRow ? t("chat.noOtherUnreadChats") : t("chat.noUnreadChats")}
      action={{ label: t("chat.showAllChats"), onClick: onShowAll }}
      className="min-h-36 flex-1"
    />
  );
}
