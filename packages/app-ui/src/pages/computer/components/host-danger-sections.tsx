import { CpuIcon, DeleteIcon, SpinnerIcon } from "@/icons";
import { useMemo, useState, type JSX } from "react";
import type { DeleteComputerSheetState, ModalSheetEvent } from "@silverhand/client";
import type { HostAgentResource, HostDto, RuntimeKind } from "@silverhand/shared";
import { RuntimeKindSchema } from "@silverhand/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { Button } from "@/components/ui/button";
import { useCompactLayout } from "@/navigation/layout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useNativeSheetBridge } from "@/components/ui/native-sheet-bridge";
import { getOptionalPlatform } from "@/platform";
import {
  useHostResourcesQuery,
  useDeleteComputerMutation,
} from "../../../features/computers/hooks/hooks";
import {
  resolveDeleteComputerPhase,
  resolveDeleteFailure,
  type DeleteComputerFailure,
} from "../model/delete-computer-phase";
import { computerCopy } from "../../../features/computers/model/computer-copy";
import { t, useLocale } from "@/lib/i18n";

/* ─── Delete (computer-level removal) ───────────────────────────── */

/**
 * #task:1354 / #task:1380 — the single computer-level removal verb. Deliberately
 * lives OUTSIDE the Connection section (shiki: "delete 不应该在 connection 中,在别
 * 的地方") as a quiet danger action at the page footer, not a loud red box —
 * the error tone + the confirm dialog carry the warning, so the trigger stays
 * an outline button (the saturated fill is reserved for the actual commit
 * inside the dialog).
 *
 * TWO STEPS, not a discovery loop (shiki 2026-07-25): opening the dialog reads
 * `GET /hosts/:id/resources` — the ordinary "what is rooted on this computer"
 * query — shows the impact, and takes ONE confirm that sends
 * `cascade_dependents: true`. The structural branch is decided by
 * `resolveDeleteComputerPhase` (pure, unit-tested) off that read, BEFORE anything
 * destructive is offered; this component only renders what it returns:
 *   - **loading** — the standard confirm screen with Delete disabled. The impact
 *     must be on screen before the button can be pressed.
 *   - **confirm** — the impact is known: keeps the standard delete copy and adds
 *     the agent block below it (shiki's 2026-07-07 gate), then takes one
 *     confirm. An EMPTY impact is a legitimate read (an empty computer), so it
 *     renders the same screen with no block — and still sends the same flag,
 *     because consent is over the computer, not over the rows that happened to be
 *     listed (Cindy: gating the flag on "preview was non-empty" would smuggle a
 *     1-bit staleness check back into the protocol).
 *   - **unavailable** — the read failed. Fail closed: no Delete at all, retry or
 *     cancel. "Couldn't check" must never render as "nothing on it".
 * The impact names agents only (#task:1809): shared workspaces are not rooted on
 * a computer and survive it, so there is no unowned-workspace screen to reach.
 * Execution failures add to the current screen rather than replacing it, except
 * `pending` (an agent is still materializing — a transient wait-and-retry that
 * the preview deliberately does not predict).
 */
export function DeleteComputerSection({ host }: { host: HostDto }): JSX.Element {
  const del = useDeleteComputerMutation(host.id);
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<DeleteComputerFailure | null>(null);
  // Fresh read per open (see `useHostResourcesQuery`): the confirm must show
  // current ownership, not a list cached from a previous visit — which is why
  // `isFetching` is part of the gate, not just `isPending`.
  const resources = useHostResourcesQuery(host.id, { enabled: open });
  const phase = resolveDeleteComputerPhase({
    isPending: resources.isPending,
    isFetching: resources.isFetching,
    isError: resources.isError,
    data: resources.data,
  });

  const openConfirm = (): void => {
    setFailure(null);
    setOpen(true);
  };

  const handleDelete = async (): Promise<void> => {
    setFailure(null);
    try {
      await del.mutateAsync({ cascadeDependents: true });
      // Success: the deleted row drops out of the host list, which clears the
      // selection app-side. Close the dialog; this view will unmount/remount.
      setOpen(false);
    } catch (err) {
      setFailure(resolveDeleteFailure(err));
    }
  };

  const label = host.display_label?.trim() || host.name;

  const modalSheet = getOptionalPlatform()?.modalSheet;
  const locale = useLocale();
  const deleteSheetState = useMemo<DeleteComputerSheetState | null>(() => {
    void locale;
    if (!modalSheet || !open) {
      return null;
    }
    const copy = computerCopy();
    if (failure === "pending") {
      return {
        kind: "delete-computer",
        title: copy.deletePendingTitle,
        body: copy.deletePendingBody,
        cancelLabel: copy.cancel,
        mode: "pending",
        confirmLabel: copy.deleteRetry,
        confirmPendingLabel: copy.deleteRetry,
        confirmDestructive: false,
        confirmDisabled: del.isPending,
        busy: del.isPending,
      };
    }
    if (phase.kind === "unavailable") {
      return {
        kind: "delete-computer",
        title: copy.deleteConfirmTitle,
        body: copy.deleteImpactUnavailable,
        cancelLabel: copy.cancel,
        mode: "unavailable",
        confirmLabel: copy.deleteRetry,
        confirmPendingLabel: copy.deleteRetry,
        confirmDestructive: false,
        confirmDisabled: resources.isFetching,
        busy: resources.isFetching,
      };
    }
    return {
      kind: "delete-computer",
      title: copy.deleteConfirmTitle,
      body: copy.deleteConfirmBody,
      cancelLabel: copy.cancel,
      mode: phase.kind,
      confirmLabel: copy.deleteConfirm,
      confirmPendingLabel: copy.deleting,
      confirmDestructive: true,
      confirmDisabled: phase.kind !== "confirm" || del.isPending,
      busy: del.isPending,
      impact:
        phase.kind === "confirm" && phase.agents.length > 0
          ? {
              title: copy.deleteCascadeImpactTitle,
              agents: phase.agents.map((agent) => ({
                id: agent.id,
                name: agent.display_name,
                initial: Array.from(agent.display_name.trim())[0]?.toUpperCase() ?? "?",
              })),
            }
          : undefined,
      error: failure === "generic" ? copy.deleteFailed : undefined,
    };
  }, [modalSheet, open, locale, failure, phase, del.isPending, resources.isFetching]);

  const handleDeleteNativeEvent = (event: ModalSheetEvent): void => {
    if (event.sheet !== "delete-computer") {
      return;
    }
    if (event.kind === "confirmDeleteComputer") {
      if (phase.kind === "unavailable" && failure !== "pending") {
        void resources.refetch();
      } else {
        void handleDelete();
      }
    } else if (event.kind === "dismiss") {
      if (!del.isPending) {
        setOpen(false);
        setFailure(null);
      }
    }
  };

  const nativeDeleteSheet = useNativeSheetBridge(
    modalSheet,
    open,
    deleteSheetState,
    handleDeleteNativeEvent,
  );

  return (
    <>
      <Button variant="destructive-outline" className="gap-2 w-full" onClick={openConfirm}>
        <DeleteIcon className="size-3.5" />
        {computerCopy().deleteComputer}
      </Button>

      {nativeDeleteSheet ? null : (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            // Reset transient state whenever the dialog fully closes so a
            // re-open always starts from a fresh read + clean confirm.
            setOpen(next);
            if (!next) setFailure(null);
          }}
        >
          <DialogContent className="max-w-md">
            {failure === "pending" ? (
              <>
                <DialogHeader>
                  <DialogTitle>{computerCopy().deletePendingTitle}</DialogTitle>
                  <DialogDescription>{computerCopy().deletePendingBody}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button variant="cancel" onClick={() => setOpen(false)} disabled={del.isPending}>
                    {computerCopy().cancel}
                  </Button>
                  <Button
                    variant="primary"
                    className="gap-2"
                    onClick={() => void handleDelete()}
                    disabled={del.isPending}
                  >
                    {del.isPending ? <SpinnerIcon className="size-3.5 animate-spin" /> : null}
                    {computerCopy().deleteRetry}
                  </Button>
                </DialogFooter>
              </>
            ) : phase.kind === "unavailable" ? (
              <>
                <DialogHeader>
                  <DialogTitle>{computerCopy().deleteConfirmTitle}</DialogTitle>
                  <DialogDescription>{computerCopy().deleteImpactUnavailable}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button variant="cancel" onClick={() => setOpen(false)}>
                    {computerCopy().cancel}
                  </Button>
                  <Button
                    variant="primary"
                    className="gap-2"
                    onClick={() => void resources.refetch()}
                    disabled={resources.isFetching}
                  >
                    {resources.isFetching ? (
                      <SpinnerIcon className="size-3.5 animate-spin" />
                    ) : null}
                    {computerCopy().deleteRetry}
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader>
                  <DialogTitle>{computerCopy().deleteConfirmTitle}</DialogTitle>
                  {/* shiki interaction gate (2026-07-07): the impact does NOT
                    replace the standard delete copy — it keeps it and adds the
                    blocks below, so the user reads the same base consequence
                    plus exactly what else goes. */}
                  <DialogDescription>{computerCopy().deleteConfirmBody}</DialogDescription>
                </DialogHeader>
                {phase.kind === "confirm" && phase.agents.length > 0 ? (
                  <CascadeImpact agents={phase.agents} />
                ) : null}
                {failure === "generic" ? (
                  <p className="text-xs text-error">{computerCopy().deleteFailed}</p>
                ) : null}
                <DialogFooter>
                  <Button variant="cancel" onClick={() => setOpen(false)} disabled={del.isPending}>
                    {computerCopy().cancel}
                  </Button>
                  <Button
                    variant="destructive"
                    className="gap-2"
                    onClick={() => void handleDelete()}
                    // Armed only once the impact is on screen: the `loading` phase
                    // renders this same confirm, so this guard is what stops a
                    // confirm of an impact the user has not seen.
                    disabled={phase.kind !== "confirm" || del.isPending}
                    aria-label={`${computerCopy().deleteComputer}: ${label}`}
                  >
                    {del.isPending || phase.kind === "loading" ? (
                      <SpinnerIcon className="size-3.5 animate-spin" />
                    ) : (
                      <DeleteIcon className="size-3.5" />
                    )}
                    {del.isPending ? computerCopy().deleting : computerCopy().deleteConfirm}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/**
 * #task:1380 — cascade impact block. shiki interaction gate (2026-07-07):
 * shown UNDER the standard delete confirm (never replacing it) as a pale-amber
 * callout that names the consequence ("Agents will be removed") and lists the
 * exact agents that go with the computer.
 *
 * The `--warning-surface` fill is a per-theme soft caution tint (a clean pale
 * goose-yellow on the light themes, a translucent amber veil on slack-dark) —
 * distinct from `--warning-soft`, which is the brown-gold `--warning` at low
 * alpha and muddies into a dirty tan when used as a large fill (shiki
 * 2026-07-07). Radius follows `--control-radius` (poster = 0 poster corners,
 * warm = rounded), matching the other in-dialog blocks.
 *
 * The list comes from `/resources` — DB ownership, so it stays populated and
 * accurate even when the computer is offline, which is the primary case for this
 * flow (never source it from the daemon host-status view, which is empty offline
 * — Alice #task:1380).
 * Each row reuses `AgentAvatar` (runtime tint) so the identities read in the
 * same visual vocab as "Agents on this machine" above.
 */
export function CascadeImpact({ agents }: { agents: HostAgentResource[] }): JSX.Element {
  return (
    <div className="rounded-(--control-radius) bg-(--warning-surface) px-3 py-2.5">
      <p className="text-(length:--text-meta) font-semibold uppercase tracking-wider text-warning">
        {computerCopy().deleteCascadeImpactTitle}
      </p>
      <ul className="mt-2 flex flex-col gap-1.5" aria-label={t("computers.agentsToBeRemoved")}>
        {agents.map((agent) => {
          const knownRuntime = RuntimeKindSchema.safeParse(agent.runtime);
          return (
            <li key={agent.id} className="flex items-center gap-2">
              {knownRuntime.success ? (
                <AgentAvatar
                  runtime={knownRuntime.data as RuntimeKind}
                  size={AVATAR_PX.sm}
                  alt={agent.display_name}
                />
              ) : (
                <span
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-none bg-bg-elevated text-text-muted"
                  aria-hidden
                >
                  <CpuIcon className="size-3" />
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-sm text-text-primary">
                {agent.display_name}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
