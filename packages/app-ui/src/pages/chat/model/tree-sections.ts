import type {
  AgentDto,
  ChannelAttentionModeRowDto,
  ConversationVisibility,
  DirectPairFavoriteRowDto,
  DirectPairListItem,
  FavoriteRowDto,
  ListFavoritesDto,
  ViewerSortStateDto,
} from "@silverhand/shared";
import type { RowBadge } from "@/features/attention/attention-mode";
import { deriveChannelMembership, type MembershipState } from "@/features/channels/membership";
import {
  channelNodeBadge,
  directRowBadge,
  favoriteRowBadge,
} from "@/features/attention/row-badges";
import {
  presentCounterpart,
  type CounterpartPresentation,
} from "@/features/direct-pairs/counterpart-presentation";
import { mergeDirectLineRows, type DirectLineRow } from "@/features/direct-pairs/direct-line-rows";
import {
  collapsedRevealRows,
  excludeStarredChannels,
  isWorkspaceAwake,
} from "@/features/workspaces/home-grouping";
import { agentSpaceRecognitionName } from "@/features/workspaces/workspace-name";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { sortEntryLookup, sortGroup, sortModeOf } from "@/lib/viewer-sort";
import { starredConversationIds } from "@/features/workspaces/favorites";
import { t } from "@/lib/i18n";
import type { WorkspaceItem } from "../sidebar/workspaces-panel";
import type { SidebarBranch } from "./sidebar-branches";

/** One STARRED row: a starred channel or a starred direct pair, one sort group. */
export type StarredRow =
  | { kind: "channel"; key: string; createdAt: number; item: FavoriteRowDto }
  | { kind: "direct"; key: string; createdAt: number; pair: DirectPairFavoriteRowDto };

/** A channel in its project's list, with the viewer's star joined in. */
export interface ChannelNode {
  id: string;
  title: string;
  roster_policy: "open" | "fixed";
  visibility: ConversationVisibility;
  starred_at: number | null;
  archived_at: number | null;
  created_at: number;
  is_member?: boolean;
}

/** A tree row as every surface shows it: what it is called, what stands
 *  before the name, and what it signals. */
export interface TreeLine {
  /** The conversation it opens. */
  id: string;
  /** Its identity in its list: a STARRED row's favorite key, a draft's key,
   *  otherwise the conversation id. */
  key: string;
  /** Null for a direct pair, which has no project. */
  workspaceId: string | null;
  title: string;
  face:
    | {
        kind: "channel";
        visibility: ConversationVisibility | undefined;
        rosterPolicy: "open" | "fixed";
        /** `unknown` where the list does not carry it (STARRED): its menu reads it. */
        membership: MembershipState;
        archived: boolean | null;
      }
    | { kind: "counterpart"; counterpart: CounterpartPresentation; avatarUrl: string | null };
  badge: RowBadge | null;
  muted: boolean;
}

export function starredRowsOf(data: ListFavoritesDto | undefined): StarredRow[] {
  return [
    ...(data?.items ?? []).map((item): StarredRow => ({
      kind: "channel",
      key: item.favorite_key,
      createdAt: item.created_at,
      item,
    })),
    ...(data?.direct_pairs ?? []).map((pair): StarredRow => ({
      kind: "direct",
      key: pair.favorite_key,
      createdAt: pair.created_at,
      pair,
    })),
  ];
}

export function starredLineOf(
  row: StarredRow,
  attentionByChannel: ReadonlyMap<string, ChannelAttentionModeRowDto>,
): TreeLine {
  if (row.kind === "direct") {
    return {
      ...directLineOf(row.pair.conversation_id, row.pair.counterpart, row.pair.unread_count),
      key: row.key,
    };
  }

  const { item } = row;
  const attention = attentionByChannel.get(item.entity_id);
  return {
    id: item.entity_id,
    key: row.key,
    workspaceId: item.workspace_id,
    title: item.title,
    face: {
      kind: "channel",
      visibility: item.roster_policy === "open" ? item.visibility : undefined,
      rosterPolicy: item.roster_policy,
      membership: "unknown",
      archived: null,
    },
    badge: favoriteRowBadge(item, attention),
    muted: attention?.mode === "mute",
  };
}

/** The pairs DIRECT MESSAGES lists: a starred pair moves to STARRED, like a
 *  starred channel leaves its project. */
export function unstarredPairs(
  pairs: readonly DirectPairListItem[],
  favorites: ListFavoritesDto | undefined,
): DirectPairListItem[] {
  const starred = starredConversationIds(favorites);
  return pairs.filter((pair) => !starred.has(pair.conversation_id));
}

export function directLineRowLine(row: DirectLineRow): TreeLine {
  const id = row.kind === "pair" ? row.conversationId : row.key;
  return { ...directLineOf(id, row.counterpart, row.unread), key: row.key };
}

function directLineOf(
  id: string,
  counterpart: DirectPairListItem["counterpart"],
  unread: number,
): TreeLine {
  const presentation = presentCounterpart(counterpart);
  return {
    id,
    key: id,
    workspaceId: null,
    title: presentation.label,
    face: {
      kind: "counterpart",
      counterpart: presentation,
      avatarUrl: counterpart.status === "active" ? counterpart.avatar_url : null,
    },
    badge: directRowBadge(unread),
    muted: false,
  };
}

/** A project's channels as its list shows them: the viewer's star joined from
 *  the sort state, and starred channels left to STARRED. */
export function channelNodesOf(
  items: readonly Omit<ChannelNode, "starred_at">[],
  viewerSort: ViewerSortStateDto | undefined,
): ChannelNode[] {
  const starredAt = new Map<string, number>();
  for (const entry of viewerSort?.entries ?? []) {
    if (entry.starred_at !== null) {
      starredAt.set(entry.entity_id, entry.starred_at);
    }
  }

  return excludeStarredChannels(
    items.map((item) => ({
      id: item.id,
      title: item.title,
      roster_policy: item.roster_policy,
      visibility: item.visibility,
      is_member: item.is_member,
      starred_at: starredAt.get(item.id) ?? null,
      archived_at: item.archived_at,
      created_at: item.created_at,
    })),
  );
}

export function channelLineOf(
  node: ChannelNode,
  workspaceId: string,
  attention: ChannelAttentionModeRowDto | undefined,
  unreadCount: number,
): TreeLine {
  return {
    id: node.id,
    key: node.id,
    workspaceId,
    title: node.title,
    face: {
      kind: "channel",
      visibility: node.roster_policy === "open" ? node.visibility : undefined,
      rosterPolicy: node.roster_policy,
      membership: deriveChannelMembership(node),
      archived: node.archived_at !== null,
    },
    badge: channelNodeBadge(node, attention, unreadCount),
    muted: attention?.mode === "mute",
  };
}

/** What a collapsed section still shows: the open row, and the rows asking
 *  for attention when the section is awake. */
export function revealedLines<T extends { line: TreeLine }>(
  rows: readonly T[],
  pokeUnread: boolean,
  isSelected: (row: T) => boolean,
): T[] {
  return collapsedRevealRows(rows, {
    pokeUnread,
    isSelected,
    isLoud: ({ line }) => line.badge?.tier === "loud",
  });
}

export interface WorkspaceHeader {
  title: string;
  unread: number;
  /** An agent works here: shown on a collapsed header with nothing unread. */
  active: boolean;
  muted: boolean;
}

export function workspaceHeaderOf(
  workspace: WorkspaceItem,
  agentsById: ReadonlyMap<string, AgentDto> | undefined,
  expanded: boolean,
): WorkspaceHeader {
  const ownerAgent = workspace.owner_agent_id
    ? agentsById?.get(workspace.owner_agent_id)
    : undefined;
  const unread = workspace.unread ?? 0;

  return {
    title: isAgentSpace(workspace)
      ? agentSpaceRecognitionName(workspace.name, ownerAgent)
      : workspace.name,
    unread,
    active: !expanded && unread === 0 && workspace.active === true,
    muted: workspace.muted === true,
  };
}

export function canMuteWorkspace(workspace: WorkspaceItem): boolean {
  return !isAgentSpace(workspace) && !workspace.archived;
}

export function canLeaveWorkspaceRow(workspace: WorkspaceItem): boolean {
  return !isAgentSpace(workspace) && !workspace.archived;
}

/** A project's channel list as one read: the rows, the viewer's sort state,
 *  and what decorates them. */
export interface WorkspaceChannelsInput {
  items: readonly Omit<ChannelNode, "starred_at">[] | undefined;
  viewerSort: ViewerSortStateDto | undefined;
  attentionByChannel: ReadonlyMap<string, ChannelAttentionModeRowDto>;
  unreadByChannel: Readonly<Record<string, number>>;
}

export interface TreeSection {
  /** The branch id, the same one the desktop tree orders by. */
  id: string;
  /** The key its collapsed state is remembered under. */
  persistId: string;
  kind: "starred" | "direct-messages" | "workspace";
  workspace: WorkspaceItem | null;
  title: string;
  expanded: boolean;
  header: WorkspaceHeader | null;
  /** The rows shown: all of them when expanded, the revealed ones otherwise. */
  lines: TreeLine[];
  /** Shown in place of rows on an expanded, empty section. */
  placeholder: "loading" | "empty" | null;
}

/**
 * The whole tree in the viewer's saved branch order: STARRED, DIRECT MESSAGES
 * and each project, each section's rows ordered by its list's sort mode and,
 * while collapsed, reduced to what a collapsed section still shows. Nothing is
 * selected where this list is the page itself.
 */
export function treeSectionsOf(input: {
  branches: readonly SidebarBranch[];
  favorites: ListFavoritesDto | undefined;
  favoritesLoading: boolean;
  favoriteAttention: ReadonlyMap<string, ChannelAttentionModeRowDto>;
  pairs: readonly DirectPairListItem[] | undefined;
  pairsLoading: boolean;
  channels: ReadonlyMap<string, WorkspaceChannelsInput>;
  agentsById: ReadonlyMap<string, AgentDto> | undefined;
  expanded: (persistId: string, fallback: boolean) => boolean;
  /** Conversation open beside the sidebar on wide layouts; kept visible when its group folds. */
  selectedConversationId?: string | null;
}): TreeSection[] {
  const selectedId = input.selectedConversationId ?? null;
  const isSelected = ({ line }: { line: TreeLine }): boolean =>
    selectedId !== null && line.id === selectedId;

  return input.branches.flatMap((branch): TreeSection[] => {
    if (branch.kind === "starred") {
      const rows = starredRowsOf(input.favorites);
      const ordered = sortGroup(
        rows,
        sortModeOf(input.favorites?.viewer_sort),
        (row) => row.key,
        (row) => row.createdAt,
        sortEntryLookup(input.favorites?.viewer_sort),
      );
      const lines = ordered.map((row) => ({
        line: starredLineOf(row, input.favoriteAttention),
      }));
      return [
        fixedSection({
          id: branch.id,
          persistId: "starred",
          kind: "starred",
          title: t("chat.starred2"),
          lines,
          loading: input.favoritesLoading,
          expanded: input.expanded("starred", true),
          isSelected,
        }),
      ];
    }

    if (branch.kind === "direct-messages") {
      const rows = mergeDirectLineRows({
        pairs: unstarredPairs(input.pairs ?? [], input.favorites),
        draft: null,
        selectedConversationId: selectedId,
      });
      const lines = rows.map((row) => ({ line: directLineRowLine(row) }));
      return [
        fixedSection({
          id: branch.id,
          persistId: "direct-messages",
          kind: "direct-messages",
          title: t("chat.directMessagesTitle"),
          lines,
          loading: input.pairsLoading,
          expanded: input.expanded("direct-messages", true),
          isSelected,
        }),
      ];
    }

    if (branch.kind !== "workspace") {
      return [];
    }

    const { workspace } = branch;
    const persistId = `ws.${workspace.id}`;
    const expanded = input.expanded(persistId, false);
    const source = input.channels.get(workspace.id);
    const nodes = channelNodesOf(source?.items ?? [], source?.viewerSort);
    const ordered = sortGroup(
      nodes,
      sortModeOf(source?.viewerSort),
      (node) => node.id,
      (node) => node.created_at,
      sortEntryLookup(source?.viewerSort),
    );
    const lines = ordered.map((node) => ({
      line: channelLineOf(
        node,
        workspace.id,
        source?.attentionByChannel.get(node.id),
        source?.unreadByChannel[node.id] ?? 0,
      ),
    }));
    const shown = expanded ? lines : revealedLines(lines, isWorkspaceAwake(workspace), isSelected);
    const header = workspaceHeaderOf(workspace, input.agentsById, expanded);

    return [
      {
        id: branch.id,
        persistId,
        kind: "workspace",
        workspace,
        title: header.title,
        expanded,
        header,
        lines: shown.map(({ line }) => line),
        placeholder: placeholderOf(expanded, lines.length, source?.items === undefined),
      },
    ];
  });
}

function fixedSection(input: {
  id: string;
  persistId: string;
  kind: "starred" | "direct-messages";
  title: string;
  lines: { line: TreeLine }[];
  loading: boolean;
  expanded: boolean;
  isSelected: (row: { line: TreeLine }) => boolean;
}): TreeSection {
  const shown = input.expanded ? input.lines : revealedLines(input.lines, true, input.isSelected);

  return {
    id: input.id,
    persistId: input.persistId,
    kind: input.kind,
    workspace: null,
    title: input.title,
    expanded: input.expanded,
    header: null,
    lines: shown.map(({ line }) => line),
    placeholder: placeholderOf(input.expanded, input.lines.length, input.loading),
  };
}

function placeholderOf(
  expanded: boolean,
  count: number,
  loading: boolean,
): TreeSection["placeholder"] {
  if (!expanded || count > 0) {
    return null;
  }

  return loading ? "loading" : "empty";
}
