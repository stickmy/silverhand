import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { useAttentionModesAcrossWorkspaces } from "@/features/attention/hooks";
import { messageUnreadByConversationQuery } from "@/features/channels/message-unread";
import { useConversationLatest } from "@/features/conversations/latest/use-conversation-latest";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import { starredConversationIds, useFavoritesList } from "@/features/workspaces/favorites";
import { useChannelsAcrossWorkspaces } from "@/features/workspaces/hooks";
import { useViewerUser } from "@/features/session/hooks";
import type { WorkspaceItem } from "../sidebar/workspaces-panel";
import { recentRowsOf, type RecentRow } from "./recent-list-rows";

/** The Recent list's reads, composed by `recentRowsOf`. */
export function useRecentRows(
  liveWorkspaces: readonly WorkspaceItem[],
  filter: string | null,
): { rows: RecentRow[]; loading: boolean } {
  const workspaceIds = useMemo(() => liveWorkspaces.map((w) => w.id), [liveWorkspaces]);

  const channelLists = useChannelsAcrossWorkspaces(workspaceIds);
  const unreadLists = useQueries({
    queries: workspaceIds.map((id) => messageUnreadByConversationQuery(id)),
  });
  const { byChannel, mutedByWorkspace } = useAttentionModesAcrossWorkspaces(workspaceIds);
  const pairsQuery = useDirectPairsList();
  const favorites = useFavoritesList();
  const latest = useConversationLatest();
  const viewer = useViewerUser();

  const pinned = useMemo(() => starredConversationIds(favorites.data), [favorites.data]);
  const viewerId = viewer.data && "id" in viewer.data ? viewer.data.id : null;

  const rows = recentRowsOf({
    workspaces: liveWorkspaces,
    channelLists: channelLists.map((list) => list.data),
    unreadLists: unreadLists.map((list) => list.data?.by_conversation),
    attentionByChannel: byChannel,
    mutedByWorkspace,
    pairs: pairsQuery.data?.direct_pairs ?? [],
    latest,
    pinned,
    filter,
    viewerId,
    now: Date.now(),
  });
  const loading =
    rows.length === 0 && (pairsQuery.isLoading || channelLists.some((list) => list.isLoading));

  return { rows, loading };
}
