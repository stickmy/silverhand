import { useEffect, useState, type JSX } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useLeaveWorkspace } from "./hooks";
import { t } from "@/lib/i18n";

/**
 * Confirm modal for self-leaving a workspace from the right-click menu. A menu
 * closes on select, so its destructive action cannot fall back to the inline
 * confirm the Settings danger zone uses — it hands off to a modal instead.
 *
 * Leave is NOT styled as danger (no red): it removes only the caller's own
 * membership and destroys no content, so it is not the irreversible act red is
 * reserved for (the owner's Delete). Access is not freely restored — rejoining
 * the workspace re-seeds no channel membership — but the copy stays terse ("all
 * its channels") per shiki rather than spelling out the rare private-channel
 * orphaning, since the content itself survives. Do NOT reintroduce a "re-invite
 * restores access" line: it is false for channels. The confirm reads as a
 * primary action, not an error.
 */
export function LeaveWorkspaceConfirmDialog({
  open,
  onOpenChange,
  workspaceId,
  workspaceName,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  workspaceId: string;
  workspaceName: string;
}): JSX.Element | null {
  const leaveWorkspace = useLeaveWorkspace();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);

  const onConfirm = async () => {
    setError(null);
    try {
      await leaveWorkspace.mutateAsync(workspaceId);
      onOpenChange(false);
    } catch {
      setError(t("workspaces.couldNotLeaveThis"));
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("workspaces.leaveTitle", { name: workspaceName })}
      description={t("workspaces.youLeaveThisProject")}
      confirmLabel={t("workspaces.leaveProject")}
      pendingLabel={t("workspaces.leaving")}
      variant="primary"
      pending={leaveWorkspace.isPending}
      error={error}
      onConfirm={onConfirm}
    />
  );
}
