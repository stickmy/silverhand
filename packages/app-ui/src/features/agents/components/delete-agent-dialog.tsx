import { useEffect, useRef, type JSX } from "react";
import type { AgentDto } from "@silverhand/shared";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { friendlyDeleteAgentError } from "../model/delete-agent-error";
import { useDeleteAgent } from "../hooks/hooks";
import { t } from "@/lib/i18n";

interface DeleteAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: AgentDto;
  onDeleted: () => void;
}

export function DeleteAgentDialog({
  open,
  onOpenChange,
  agent,
  onDeleted,
}: DeleteAgentDialogProps): JSX.Element | null {
  const del = useDeleteAgent();
  const resetRef = useRef(del.reset);
  resetRef.current = del.reset;

  useEffect(() => {
    if (open) {
      resetRef.current();
    }
  }, [open]);

  const onConfirm = async () => {
    try {
      await del.mutateAsync(agent.id);
      onOpenChange(false);
      onDeleted();
    } catch {
      // useDeleteAgent surfaces the error via `del.error` below.
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agents.deleteAgentTitle", { name: agent.name })}
      description={t("agents.deleteAgentDetail")}
      confirmLabel={t("agents.delete")}
      pendingLabel={t("agents.deleting")}
      variant="destructive"
      pending={del.isPending}
      error={del.isError ? friendlyDeleteAgentError(del.error) : null}
      onConfirm={onConfirm}
    />
  );
}
