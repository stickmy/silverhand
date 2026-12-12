import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { SidebarReveal, SidebarRevealRow } from "@/components/layout/sidebar-reveal";
import { useMemo, useRef, type ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import {
  lineConversation,
  SidebarConversationRow,
  type SidebarConversation,
} from "./sidebar-conversation";
import { ChannelRowMenuItems } from "./channel-row-menu-items";
import { SidebarBranchLayout, SidebarEmptyRow } from "@/components/layout/sidebar-shared";
import { SortModeMenu } from "@/components/layout/sort-mode-menu";
import {
  SortableGroup,
  animateLayoutChanges,
  useSortableRowChrome,
} from "@/components/layout/list-drag-sort";
import { useListDragSort } from "@/features/workspaces/use-list-drag-sort";
import {
  useArchiveChannel,
  useChannelSortState,
  useChannelsForWorkspace,
  useJoinChannel,
  useSetSortMode,
  useStarChannel,
} from "@/features/workspaces/hooks";
import { deriveChannelMembership } from "@/features/channels/membership";
import { useMessageUnreadCounts } from "@/features/channels/message-unread";
import { useWorkspaceAttentionModes } from "@/features/attention/hooks";
import { sortModeOf } from "@/lib/viewer-sort";
import {
  channelLineOf,
  channelNodesOf,
  revealedLines,
  type ChannelNode,
  type TreeLine,
} from "../model/tree-sections";
import { filterUnreadRows } from "../model/use-sidebar-unread-filter";
import { t } from "@/lib/i18n";

const NO_AVATARS = { agentAvatarUrls: new Map(), humanAvatarUrls: new Map() };

export function ChannelSortMenu({ workspaceId }: { workspaceId: string }): JSX.Element {
  const { data: viewerSort } = useChannelSortState(workspaceId, true);
  const setSortMode = useSetSortMode();
  const listKey = `channels:${workspaceId}`;
  return (
    <SortModeMenu
      mode={sortModeOf(viewerSort)}
      onChange={(m) => setSortMode.mutate({ list_key: listKey, mode: m })}
    />
  );
}

interface WorkspaceChannelsProps {
  workspaceId: string;
  /** The conversation the tree is currently FILLing, or null. One id for the
   *  whole tree (the spec's single-highlight rule), so at most one row in one
   *  workspace can match. */
  selectedChannelId: string | null;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  /** COLLAPSED partial render: show only a subset — no drag, no sort, no empty-state
   *  action (see the file header). Always keeps the open channel's row; a starred
   *  selection is excluded and shows in STARRED, so it may render nothing. Both a
   *  collapsed SECTION and a collapsed BRANCH pass this. */
  collapsed?: boolean;
  /** Poke this branch's `loud` unread rows out on top of the kept selection
   *  (#task:1939). Read ONLY while `collapsed`. MUST be the branch's WAKE GATE (the
   *  lit workspace badge), never `!expanded`: a branch collapses-and-mounts to keep
   *  the selection with a DARK badge, and gating the poke on "collapsed" would reveal
   *  a stale `loud` sibling with no wake signal (`collapsedRevealRows` docblock). */
  pokeUnread?: boolean;
  /** A leading node (a workspace caption) shown ABOVE the revealed rows in the
   *  collapsed render — but ONLY when the reveal set is non-empty (#task:1939, @Cindy
   *  MUST FIX). It is co-fated with the rows on purpose: the collapsed GROUP mounts a
   *  branch on its WAKE GATE (`workspace.unread > 0`, an aggregate), which can be lit
   *  while this branch's row-level reveal is empty — its only loud row is STARRED
   *  (moved out), or the row queries are loading / failed. Rendering the caption
   *  beside the branch (before this component) would then leave a lone title with no
   *  channels under it — a visible signal with nothing to point at, breaking
   *  "starred-only only spins, shows no signal" and "loading/failure fabricates
   *  nothing". Passing it HERE binds it to the same `revealed.length > 0` gate the
   *  rows use, so no-rows ⟹ no-caption by construction. Only the collapsed GROUP
   *  passes it (to attribute a non-current branch's rows); the branch level does not. */
  revealCaption?: ReactNode;
  /** Unread-only filter mode: show only unmuted (`loud`) unread rows plus the
   *  active selection, wrapped with `unreadBranchHeader` only when non-empty. */
  unreadOnly?: boolean;
  /** Workspace header bound to the non-empty filtered row set in `unreadOnly`
   *  mode, so a workspace whose only loud unread channel was starred never
   *  leaves an empty header shell. */
  unreadBranchHeader?: ReactNode;
}

export function WorkspaceChannels({
  workspaceId,
  selectedChannelId,
  onSelectChannel,
  collapsed = false,
  pokeUnread = false,
  revealCaption,
  unreadOnly = false,
  unreadBranchHeader,
}: WorkspaceChannelsProps): JSX.Element | null {
  const mountedCollapsed = useRef(collapsed);
  const { data: items = [], isLoading } = useChannelsForWorkspace(workspaceId, true);
  const { data: viewerSort } = useChannelSortState(workspaceId, true);

  const { data: attentionModes } = useWorkspaceAttentionModes(workspaceId);
  const { data: unreadData } = useMessageUnreadCounts(workspaceId, true);
  const starChannel = useStarChannel(workspaceId);
  const archiveChannel = useArchiveChannel(workspaceId);
  const joinChannel = useJoinChannel(workspaceId);

  const attentionByChannel = useMemo(
    () => new Map((attentionModes?.channels ?? []).map((c) => [c.conversation_id, c])),
    [attentionModes],
  );

  const workspaceMuted = attentionModes?.muted;
  const unreadByChannel = unreadData?.by_conversation ?? {};

  const homeTopLevel = useMemo(() => channelNodesOf(items, viewerSort), [items, viewerSort]);
  const { orderedGroups, onReorder } = useListDragSort<"channels", ChannelNode>({
    listKey: `channels:${workspaceId}`,
    groups: { channels: homeTopLevel },
    viewerSort,
    getId: (c) => c.id,
    getCreatedAt: (c) => c.created_at,
  });
  const ordered = orderedGroups.channels;

  const conversationOf = (c: ChannelNode, line: TreeLine): SidebarConversation => {
    const isArchived = c.archived_at !== null;
    return {
      ...lineConversation(line, NO_AVATARS),
      open: () => onSelectChannel(c.id, workspaceId),
      menu: (
        <ChannelRowMenuItems
          channelId={c.id}
          title={c.title}
          rosterPolicy={c.roster_policy}
          membership={deriveChannelMembership(c)}
          isArchived={isArchived}
          starred={false}
          attention={attentionByChannel.get(c.id)}
          workspaceMuted={workspaceMuted}
          onStar={() => starChannel.mutate({ channelId: c.id, starred: true })}
          onArchive={() =>
            archiveChannel.mutate({ channelId: c.id, archived: !isArchived, workspaceId })
          }
          archivePending={archiveChannel.isPending}
          onJoin={() => joinChannel.mutate(c.id)}
          joinPending={joinChannel.isPending && joinChannel.variables === c.id}
        />
      ),
    };
  };
  const rows = ordered.map((node) => {
    const line = channelLineOf(
      node,
      workspaceId,
      attentionByChannel.get(node.id),
      unreadByChannel[node.id] ?? 0,
    );
    return { line, conversation: conversationOf(node, line) };
  });
  const rowOf = (conversation: SidebarConversation, sortable: boolean): JSX.Element => (
    <SidebarConversationRow
      conversation={conversation}
      selected={conversation.id === selectedChannelId}
      draggable={sortable}
    />
  );

  if (unreadOnly) {
    const filtered = filterUnreadRows(rows, {
      unreadOnly: true,
      badgeOf: ({ line }) => line.badge,
      isSelected: ({ line }) => line.id === selectedChannelId,
    });
    if (filtered.length === 0) {
      return null;
    }
    return (
      <SidebarBranchLayout header={unreadBranchHeader}>
        {filtered.map(({ line, conversation }) => (
          <li key={line.id}>{rowOf(conversation, false)}</li>
        ))}
      </SidebarBranchLayout>
    );
  }

  if (collapsed) {
    const revealed = revealedLines(rows, pokeUnread, ({ line }) => line.id === selectedChannelId);
    return (
      <>
        {revealed.length > 0 ? revealCaption : null}
        <SidebarReveal initial={mountedCollapsed.current}>
          {revealed.map(({ line, conversation }) => (
            <SidebarRevealRow key={line.id}>{rowOf(conversation, false)}</SidebarRevealRow>
          ))}
        </SidebarReveal>
      </>
    );
  }

  if (isLoading && items.length === 0) {
    return (
      <li>
        <SidebarRowsSkeleton label={t("chat.loadingChannels")} nested />
      </li>
    );
  }

  if (rows.length === 0) {
    return <SidebarEmptyRow>{t("chat.noChannels")}</SidebarEmptyRow>;
  }

  return (
    <SortableGroup
      ids={rows.map(({ line }) => line.id)}
      onReorder={(next) => onReorder("channels", next)}
    >
      {rows.map(({ line, conversation }) => (
        <SortableChannelItem key={line.id} id={line.id}>
          {rowOf(conversation, true)}
        </SortableChannelItem>
      ))}
    </SortableGroup>
  );
}

function SortableChannelItem({ id, children }: { id: string; children: ReactNode }): JSX.Element {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({
    id,
    animateLayoutChanges,
  });
  const chrome = useSortableRowChrome({ transform, transition, isDragging });
  return (
    <li ref={setNodeRef} {...chrome} className="touch-manipulation" {...attributes} {...listeners}>
      {children}
    </li>
  );
}
