import type { JSX, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/lib/i18n";

/** Empty state of a permissions panel, backed by the shared stacked EmptyState. */
export function PanelEmpty({
  icon: _icon,
  children,
}: {
  icon?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return <EmptyState fill title={children} />;
}

/** Load failure of a permissions panel, with a retry. */
export function PanelError({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-error">
      {t("workspaces.failedToLoadMembers")}
      <Button variant="ghost" size="sm" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
