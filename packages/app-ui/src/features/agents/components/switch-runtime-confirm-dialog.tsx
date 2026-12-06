import type { JSX, RefObject } from "react";
import type { RuntimeKind } from "@silverhand/shared";
import { runtimeCliLabel } from "@silverhand/shared";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { t } from "@/lib/i18n";

/**
 * Confirmation required because switching resets session continuity for
 * every conversation on this agent and stops live runtime processes.
 * Tuning-only Save bypasses this dialog.
 */
export function SwitchRuntimeConfirmDialog({
  open,
  onOpenChange,
  targetRuntime,
  pending,
  errorMessage,
  returnFocusRef,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  targetRuntime: RuntimeKind;
  pending: boolean;
  errorMessage: string | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void | Promise<unknown>;
}): JSX.Element | null {
  const label = runtimeCliLabel(targetRuntime);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agents.switchToTitle", { runtime: label })}
      bullets={[
        t("agents.runtimeSessionsForAll"),
        t("agents.responsesInProgressStop"),
        t("agents.switchRestart", { runtime: label }),
        t("agents.messagesAndMemoryAre"),
      ]}
      bulletsTone="warning"
      confirmLabel={t("agents.switchRuntime")}
      pendingLabel={t("agents.switching")}
      variant="primary"
      pending={pending}
      error={errorMessage}
      returnFocusRef={returnFocusRef}
      onConfirm={onConfirm}
    />
  );
}
