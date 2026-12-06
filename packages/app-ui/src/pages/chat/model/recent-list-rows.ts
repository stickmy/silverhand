import type {
  ChannelAttentionModeRowDto,
  DirectPairCounterpart,
  DirectPairListItem,
} from "@silverhand/shared";
import type { RowBadge } from "@/features/attention/attention-mode";
import type { ChannelListItem } from "@/features/workspaces/hooks";
import { channelNodeBadge, directRowBadge } from "@/features/attention/row-badges";
import type { ConversationLatest } from "@/features/conversations/latest/use-conversation-latest";
import {
  orderRecentRows,
  recentPreviewText,
  recentTimeLabel,
} from "@/features/conversations/latest/recent-rows";
import {
  presentCounterpart,
  type CounterpartPresentation,
} from "@/features/direct-pairs/counterpart-presentation";
import { directLinePairVisibleInSidebar } from "@/features/direct-pairs/direct-line-rows";
import { presentAuthor } from "@/features/messages/model/author-presentation";
import { t } from "@/lib/i18n";
import type { WorkspaceItem } from "../sidebar/workspaces-panel";

interface RecentRowBase {
  id: string;
  createdAt: number;
  latest: ConversationLatest | null;
  title: string;
  badge: RowBadge | null;
  /** Starred rows lead the list out of time order. */
  pinned: boolean;
  preview: string;
  /** Who wrote the preview line, when the row does not already say it. */
  senderLabel: string | null;
  timeLabel: string;
  /** The preview is a thread reply, and opening the row opens that thread. */
  thread: { rootId: string; messageId: string } | null;
}

export type RecentRow =
  | (RecentRowBase & {
      kind: "channel";
      workspaceId: string;
      workspaceName: string;
      visibility: "public" | "private" | undefined;
      rosterPolicy: "open" | "fixed";
      attention: ChannelAttentionModeRowDto | undefined;
      workspaceMuted: boolean | undefined;
      muted: boolean;
    })
  | (RecentRowBase & {
      kind: "direct";
      counterpart: CounterpartPresentation;
      endpoint: DirectPairCounterpart;
    });

/**
 * The Recent list: every conversation the viewer is in, newest message first,
 * pinned (starred) rows on top, narrowed to one project when filtered. Rows come
 * from the same lists as the tree, so leaving a conversation removes its row
 * the way it does there; the latest summary only supplies the preview line and
 * the order.
 */
export function recentRowsOf(input: {
  /** Live projects, index-aligned with `channelLists` and `unreadLists`. */
  workspaces: readonly WorkspaceItem[];
  channelLists: readonly (readonly ChannelListItem[] | undefined)[];
  unreadLists: readonly (Readonly<Record<string, number>> | undefined)[];
  attentionByChannel: ReadonlyMap<string, ChannelAttentionModeRowDto>;
  mutedByWorkspace: ReadonlyMap<string, boolean>;
  pairs: readonly DirectPairListItem[];
  latest: ReadonlyMap<string, ConversationLatest> | undefined;
  pinned: ReadonlySet<string>;
  filter: string | null;
  viewerId: string | null;
  now: number;
}): RecentRow[] {
  const rows: RecentRow[] = [];

  input.workspaces.forEach((workspace, index) => {
    if (input.filter !== null && workspace.id !== input.filter) {
      return;
    }

    const unread = input.unreadLists[index] ?? {};
    for (const channel of input.channelLists[index] ?? []) {
      if (channel.is_member !== true || channel.archived_at !== null) {
        continue;
      }

      const attention = input.attentionByChannel.get(channel.id);
      const latest = input.latest?.get(channel.id) ?? null;
      const workspaceMuted = input.mutedByWorkspace.get(workspace.id);
      rows.push({
        kind: "channel",
        id: channel.id,
        createdAt: channel.created_at,
        latest,
        title: channel.title,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        visibility: channel.roster_policy === "open" ? channel.visibility : undefined,
        rosterPolicy: channel.roster_policy,
        attention,
        workspaceMuted,
        badge: channelNodeBadge(channel, attention, unread[channel.id] ?? 0),
        muted: attention?.mode === "mute" || workspaceMuted === true,
        pinned: input.pinned.has(channel.id),
        ...previewOf(latest, "channel", input.viewerId, input.now),
      });
    }
  });

  if (input.filter === null) {
    for (const pair of input.pairs) {
      if (!directLinePairVisibleInSidebar(pair)) {
        continue;
      }

      const counterpart = presentCounterpart(pair.counterpart);
      const latest = input.latest?.get(pair.conversation_id) ?? null;
      rows.push({
        kind: "direct",
        id: pair.conversation_id,
        createdAt: pair.created_at,
        latest,
        title: counterpart.label,
        counterpart,
        endpoint: pair.counterpart,
        badge: directRowBadge(pair.unread_count),
        pinned: input.pinned.has(pair.conversation_id),
        ...previewOf(latest, "direct", input.viewerId, input.now),
      });
    }
  }

  return orderRecentRows(rows, input.pinned);
}

function previewOf(
  latest: ConversationLatest | null,
  kind: RecentRow["kind"],
  viewerId: string | null,
  now: number,
): Pick<RecentRowBase, "preview" | "senderLabel" | "timeLabel" | "thread"> {
  if (!latest) {
    return { preview: "", senderLabel: null, timeLabel: "", thread: null };
  }

  const sender = presentAuthor(latest.sender);
  // A DM's counterpart is implied by the row; only the viewer's own lines and
  // channel messages name who wrote them.
  const senderLabel =
    sender.navigableId !== null && sender.navigableId === viewerId
      ? t("chat.you")
      : kind === "channel"
        ? sender.label
        : null;

  return {
    preview: recentPreviewText(latest),
    senderLabel,
    timeLabel: recentTimeLabel(latest.created_at, now),
    thread: latest.thread_root_id
      ? { rootId: latest.thread_root_id, messageId: latest.message_id }
      : null,
  };
}
