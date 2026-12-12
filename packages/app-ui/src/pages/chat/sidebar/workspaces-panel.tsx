import { AnimatePresence } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentDto } from "@silverhand/shared";
import {
  FolderIcon,
  FolderOpenIcon,
  LeaveIcon,
  MoreVerticalIcon,
  PlusIcon,
  SettingsIcon,
} from "@/icons";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { WorkspaceIcon } from "@/components/workspace-icon";

import {
  SidebarSectionHeader,
  SidebarBranchLayout,
  MutedMarker,
  useSidebarSectionExpanded,
} from "../../../components/layout/sidebar-shared";
import { WorkspaceChannels } from "./workspace-channels";
import { WorkspaceContextMenu } from "./workspace-context-menu";
import {
  branchHoldsSelectedRow,
  isWorkspaceAwake,
  type SelectedConversation,
} from "@/features/workspaces/home-grouping";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { canLeaveWorkspace } from "@/features/workspaces/workspace-permissions";
import { LeaveWorkspaceConfirmDialog } from "@/features/workspaces/leave-workspace-confirm-dialog";
import { canLeaveWorkspaceRow, canMuteWorkspace, workspaceHeaderOf } from "../model/tree-sections";
import { t } from "@/lib/i18n";

export interface WorkspaceItem {
  id: string;
  name: string;
  /** The agent that owns this container, or `null` for a people-owned workspace.
   *  The rail's only spelling of the distinction (#task:2078): classify through
   *  `isAgentSpace`, read the id itself only to resolve the owner's avatar. */
  owner_agent_id: string | null;
  active?: boolean;
  /** Unread mention notifications scoped to this workspace. Falsy / 0
   *  hides the badge. */
  unread?: number;
  /** True when the viewer has muted this workspace — drives the persistent
   *  `MutedMarker`. Read from the attention roll-up's `muted_workspace_ids`, the
   *  same carrier as `unread`, so the row can never disagree with itself about
   *  one workspace (#task:1870 / #task:1877). Never true for an agent space
   *  (structurally un-mutable). */
  muted?: boolean;
  /** True for soft-archived workspaces. Since #task:1889 an archived workspace is
   *  NOT in this tree at all — the top-level `Archived` page (#task:1890) is the
   *  single archive index. */
  archived?: boolean;
  /** Creation time — stable fallback/tiebreak for the viewer sort modes
   *  (#task:1146). */
  created_at: number;
}

/** Per-row context shared by every entry point so a row is the SAME component
 *  regardless of where it is rendered (one entity, one shape). */
interface RailRowContext {
  selected: SelectedConversation;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  onCreateChannel: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
}

function rowIconFor(workspace: WorkspaceItem, ctx: RailRowContext): JSX.Element {
  return (
    <WorkspaceIcon
      ownerAgentId={workspace.owner_agent_id}
      agentsById={ctx.agentsById}
      ownerAgentAvatarUrls={ctx.ownerAgentAvatarUrls}
    />
  );
}

function WorkspaceRow({
  icon,
  title,
  expanded,
  onToggle,
  muted,
  children,
}: {
  icon: ReactNode;
  title: string;
  expanded: boolean;
  onToggle: () => void;
  muted?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <SidebarSectionHeader
      label={title}
      collapseIcon={
        icon
          ? undefined
          : (open) => {
              const Icon = open ? FolderOpenIcon : FolderIcon;
              return <Icon aria-hidden className="size-3.5 shrink-0 text-text-muted" />;
            }
      }
      collapsible
      expanded={expanded}
      onToggle={onToggle}
      leading={icon ?? undefined}
      trailing={muted ? <MutedMarker /> : undefined}
      action={children}
    />
  );
}

export function WorkspaceBranch({
  workspace,
  ctx,
  unreadOnly = false,
}: {
  workspace: WorkspaceItem;
  ctx: RailRowContext;
  unreadOnly?: boolean;
}): JSX.Element | null {
  const [expanded, setExpanded] = useSidebarSectionExpanded(`ws.${workspace.id}`, false);

  const holdsSelection = branchHoldsSelectedRow(workspace.id, ctx.selected);

  const wakeGate = isWorkspaceAwake(workspace);

  if (unreadOnly) {
    if (!holdsSelection && !wakeGate) {
      return null;
    }
    return (
      <WorkspaceChannels
        key={workspace.id}
        workspaceId={workspace.id}
        selectedChannelId={ctx.selected.channelId}
        onSelectChannel={ctx.onSelectChannel}
        unreadOnly
        unreadBranchHeader={
          <WorkspaceHeaderRow workspace={workspace} ctx={ctx} expanded onToggle={() => {}} />
        }
      />
    );
  }

  return (
    <SidebarBranchLayout
      header={
        <WorkspaceHeaderRow
          workspace={workspace}
          ctx={ctx}
          expanded={expanded}
          onToggle={() => setExpanded()}
        />
      }
    >
      <AnimatePresence initial={false}>
        {expanded || holdsSelection || wakeGate ? (
          <WorkspaceChannels
            key={workspace.id}
            workspaceId={workspace.id}
            selectedChannelId={ctx.selected.channelId}
            onSelectChannel={ctx.onSelectChannel}
            collapsed={!expanded}
            pokeUnread={wakeGate}
          />
        ) : null}
      </AnimatePresence>
    </SidebarBranchLayout>
  );
}

function WorkspaceHeaderRow({
  workspace,
  ctx,
  expanded,
  onToggle,
}: {
  workspace: WorkspaceItem;
  ctx: RailRowContext;
  expanded: boolean;
  onToggle: () => void;
}): JSX.Element {
  const header = workspaceHeaderOf(workspace, ctx.agentsById, expanded);
  const title = header.title;
  const icon = isAgentSpace(workspace) ? rowIconFor(workspace, ctx) : null;

  const hoverOnly = cn(
    "opacity-0 transition-opacity group-hover/wsbranch:opacity-100",
    "focus-visible:opacity-100 [&:has(:focus-visible)]:opacity-100",
    "[&:has([data-state=open])]:opacity-100",
  );

  const row = (
    <WorkspaceRow
      icon={icon}
      title={title}
      expanded={expanded}
      onToggle={onToggle}
      muted={header.muted}
    >
      <span className="flex shrink-0 items-center gap-1 pl-1">
        {header.active ? <span className="size-1.5 rounded-full bg-success" /> : null}
        <span className={cn("flex items-center", hoverOnly)}>
          <WorkspaceActions
            title={title}
            onCreate={() => ctx.onCreateChannel(workspace.id)}
            onSettings={
              isAgentSpace(workspace) ? undefined : () => ctx.onOpenWorkspaceSettings(workspace.id)
            }
            leaveWorkspace={
              canLeaveWorkspaceRow(workspace) ? { id: workspace.id, name: workspace.name } : null
            }
          />
        </span>
      </span>
    </WorkspaceRow>
  );

  return (
    <WorkspaceContextMenu
      trigger={<div className="group/wsbranch">{row}</div>}
      workspaceId={workspace.id}
      onCreateChannel={() => ctx.onCreateChannel(workspace.id)}
      onOpenSettings={
        isAgentSpace(workspace) ? undefined : () => ctx.onOpenWorkspaceSettings(workspace.id)
      }
      showSort
      muteWorkspaceId={canMuteWorkspace(workspace) ? workspace.id : null}
      leaveWorkspace={
        canLeaveWorkspaceRow(workspace) ? { id: workspace.id, name: workspace.name } : null
      }
    />
  );
}

function WorkspaceActions({
  title,
  onCreate,
  onSettings,
  leaveWorkspace,
}: {
  title: string;
  onCreate: () => void;
  onSettings?: () => void;
  leaveWorkspace: { id: string; name: string } | null;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const keyboardOpen = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const cancelClose = (): void => {
    clearTimeout(closeTimer.current);
  };
  const show = (): void => {
    cancelClose();
    setOpen(true);
  };
  const hide = (): void => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={t("chat.actionsFor", { name: title })}
            onMouseEnter={show}
            onMouseLeave={hide}
            onClick={(event) => {
              event.preventDefault();
              keyboardOpen.current = event.detail === 0;
              show();
              if (keyboardOpen.current)
                contentRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
            }}
          >
            <MoreVerticalIcon className="size-3.5" />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            ref={contentRef}
            align="end"
            sideOffset={4}
            onMouseEnter={cancelClose}
            onMouseLeave={hide}
            onOpenAutoFocus={(event) => {
              if (!keyboardOpen.current) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              if (!keyboardOpen.current) event.preventDefault();
            }}
            data-popover-frame="menu"
            className="z-(--z-dialog) min-w-40 bg-bg-floating p-1 shadow-popover"
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
              onClick={() => {
                setOpen(false);
                onCreate();
              }}
            >
              <PlusIcon className="size-3.5" />
              {t("chat.createChannel")}
            </button>
            {onSettings ? (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
                onClick={() => {
                  setOpen(false);
                  onSettings();
                }}
              >
                <SettingsIcon className="size-3.5" />
                {t("chat.settings")}
              </button>
            ) : null}
            {leaveWorkspace ? (
              <LeaveWorkspaceActionItem
                workspaceId={leaveWorkspace.id}
                onSelect={() => {
                  setOpen(false);
                  setConfirmingLeave(true);
                }}
              />
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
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

/** Hidden for the owner, whose exit is Delete, and while the role is loading. */
function LeaveWorkspaceActionItem({
  workspaceId,
  onSelect,
}: {
  workspaceId: string;
  onSelect: () => void;
}): JSX.Element | null {
  const { data } = useWorkspaceMemberLists(workspaceId);
  if (!canLeaveWorkspace(data?.viewerRole ?? null)) {
    return null;
  }

  return (
    <>
      <div className="my-1 h-px bg-border-subtle/60" />
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
        onClick={onSelect}
      >
        <LeaveIcon className="size-3.5" />
        {t("chat.leaveProject")}
      </button>
    </>
  );
}
