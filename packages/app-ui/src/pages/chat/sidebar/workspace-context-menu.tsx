import { useState, type ReactElement, type JSX } from "react";
import { AppContextMenu, AppContextMenuEntries } from "@/components/menus/app-context-menu";
import {
  useChannelSortState,
  useSetSortMode,
  useWorkspaceMemberLists,
} from "@/features/workspaces/hooks";
import { canLeaveWorkspace } from "@/features/workspaces/workspace-permissions";
import { LeaveWorkspaceConfirmDialog } from "@/features/workspaces/leave-workspace-confirm-dialog";
import {
  useSetWorkspaceAttentionPreference,
  useWorkspaceAttentionPreference,
} from "@/features/attention/hooks";
import { resolveWorkspaceMuteToggle } from "@/features/attention/attention-mode";
import { sortModeOf } from "@/lib/viewer-sort";
import { projectMenuSections } from "../model/project-menu";

/**
 * The project row's right-click menu, backed by the same `projectMenuSections`
 * definition as iOS long-press so both surfaces stay aligned on item order and
 * capability gating. Queries run lazily inside `WorkspaceContextMenuContent`
 * only while the Radix menu is mounted open.
 *
 * NO STAR (shiki, 2026-08-08): containers have no star, so this menu has no such
 * item to gate. Star belongs to conversations and means exactly one thing —
 * MOVE the row into the global STARRED list. Container order is `f(mode, rank)`.
 * Why the container reading was retired: docs/app-layout.md §4.5 (#task:1900).
 */
export function WorkspaceContextMenu({
  trigger,
  workspaceId,
  onCreateChannel,
  onOpenSettings,
  showSort = false,
  muteWorkspaceId,
  leaveWorkspace,
}: {
  trigger: ReactElement;
  workspaceId: string;
  onCreateChannel?: () => void;
  onOpenSettings?: () => void;
  /** True on Tree workspace rows where per-workspace channel sorting applies. */
  showSort?: boolean;
  /** The workspace whose mute suppressor this row can flip, or `null` when the
   *  row has none (agent spaces and archived workspaces are un-mutable). */
  muteWorkspaceId?: string | null;
  /** The workspace this row can self-leave, or `null` when Leave has no place
   *  here. Owner-rejection resolves lazily inside the open menu content. */
  leaveWorkspace?: { id: string; name: string } | null;
}): JSX.Element {
  const [confirmingLeave, setConfirmingLeave] = useState(false);

  const hasAnyAction =
    Boolean(onCreateChannel) ||
    Boolean(onOpenSettings) ||
    showSort ||
    Boolean(muteWorkspaceId) ||
    Boolean(leaveWorkspace);

  if (!hasAnyAction) return trigger;

  return (
    <>
      <AppContextMenu trigger={trigger}>
        <WorkspaceContextMenuContent
          workspaceId={workspaceId}
          onCreateChannel={onCreateChannel}
          onOpenSettings={onOpenSettings}
          showSort={showSort}
          muteWorkspaceId={muteWorkspaceId ?? null}
          leaveWorkspaceId={leaveWorkspace?.id ?? null}
          onRequestLeave={() => setConfirmingLeave(true)}
        />
      </AppContextMenu>
      {leaveWorkspace ? (
        <LeaveWorkspaceConfirmDialog
          open={confirmingLeave}
          onOpenChange={setConfirmingLeave}
          workspaceId={leaveWorkspace.id}
          workspaceName={leaveWorkspace.name}
        />
      ) : null}
    </>
  );
}

function WorkspaceContextMenuContent({
  workspaceId,
  onCreateChannel,
  onOpenSettings,
  showSort,
  muteWorkspaceId,
  leaveWorkspaceId,
  onRequestLeave,
}: {
  workspaceId: string;
  onCreateChannel?: () => void;
  onOpenSettings?: () => void;
  showSort: boolean;
  muteWorkspaceId: string | null;
  leaveWorkspaceId: string | null;
  onRequestLeave: () => void;
}): JSX.Element {
  const { data: viewerSort } = useChannelSortState(workspaceId, showSort);
  const setSortMode = useSetSortMode();
  const mutePreference = useWorkspaceAttentionPreference(muteWorkspaceId);
  const setMute = useSetWorkspaceAttentionPreference(muteWorkspaceId ?? workspaceId);
  const members = useWorkspaceMemberLists(leaveWorkspaceId);

  const mute = muteWorkspaceId ? resolveWorkspaceMuteToggle(mutePreference.data?.muted) : null;
  const sections = projectMenuSections({
    onCreateChannel,
    mute: mute ? { ...mute, run: (next) => setMute.mutate(next) } : undefined,
    sort: showSort
      ? {
          mode: sortModeOf(viewerSort),
          onChange: (mode) => setSortMode.mutate({ list_key: `channels:${workspaceId}`, mode }),
        }
      : undefined,
    onOpenSettings,
    onLeave:
      leaveWorkspaceId && canLeaveWorkspace(members.data?.viewerRole ?? null)
        ? onRequestLeave
        : undefined,
  });

  return <AppContextMenuEntries sections={sections} />;
}
