import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  AgentAvailabilityChangedEventSchema,
  type ConversationAgentDto,
  type ConversationAgentRuntimeDto,
  type ServerFrame,
} from "@silverhand/shared";
import { isCurrentViewerScope, onWsFrame, subscribeViewerScope } from "@/lib/ws-client";
import { reconcileChannelRuntimeOnSnapshotRequired } from "@/features/channels/agent-status-cache";
import { agentsKey } from "@/features/channels/message-cache-core";

function channelIdFromRuntimeQueryKey(queryKey: readonly unknown[]): string | null {
  if (
    queryKey.length === 3 &&
    queryKey[0] === "channels" &&
    typeof queryKey[1] === "string" &&
    queryKey[1] !== "none" &&
    queryKey[2] === "agent-runtime"
  ) {
    return queryKey[1];
  }
  return null;
}

/**
 * Invalidate cached `["channels", cid, "agent-runtime"]` queries when a host
 * connects, disconnects, or is revoked — driven by the existing viewer-scoped
 * `agent_availability_changed` push event (and `snapshot_required` replay gap
 * recovery). Active readers refetch immediately so `host_attached` flips live;
 * inactive warm caches are marked stale for next mount with no background fetch.
 */
export function ingestChannelRuntimeAvailabilityFrame(
  qc: QueryClient,
  frame: ServerFrame,
  isViewerScope: (scope: string) => boolean = isCurrentViewerScope,
): void {
  if (frame.type === "snapshot_required") {
    if (!isViewerScope(frame.scope)) return;
    for (const query of qc.getQueryCache().getAll()) {
      const channelId = channelIdFromRuntimeQueryKey(query.queryKey);
      if (channelId) {
        void reconcileChannelRuntimeOnSnapshotRequired(qc, channelId);
      }
    }
    return;
  }

  if (frame.type !== "event" || !isViewerScope(frame.scope)) {
    return;
  }
  if (frame.kind !== AGENT_AVAILABILITY_CHANGED_EVENT) {
    return;
  }

  const parsed = AgentAvailabilityChangedEventSchema.safeParse(frame.payload);
  if (!parsed.success) return;
  const agentId = parsed.data.agent_id;

  for (const query of qc.getQueryCache().getAll()) {
    const channelId = channelIdFromRuntimeQueryKey(query.queryKey);
    if (!channelId) continue;

    const runtimeRows = query.state.data as ConversationAgentRuntimeDto[] | undefined;
    const rosterRows = qc.getQueryData<ConversationAgentDto[]>(agentsKey(channelId));
    const matchesRuntime =
      runtimeRows === undefined || runtimeRows.some((row) => row.agent_id === agentId);
    const matchesRoster = rosterRows?.some((row) => row.agent_id === agentId) ?? false;

    if (matchesRuntime || matchesRoster) {
      void reconcileChannelRuntimeOnSnapshotRequired(qc, channelId);
    }
  }
}

/** App-level mount: keeps channel runtime `host_attached` flags live without
 *  adding `onWsFrame` listeners to pure read hooks (`useChannelAgentRuntime`). */
export function useChannelRuntimeAvailabilitySync(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const sub = subscribeViewerScope();
    const unsub = onWsFrame((frame: ServerFrame) =>
      ingestChannelRuntimeAvailabilityFrame(qc, frame),
    );
    return () => {
      sub.unsubscribe();
      unsub();
    };
  }, [qc]);
}
