import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  AgentAvailabilityChangedEventSchema,
  AGENT_PRESENCE_CHANGED_EVENT,
  AgentPresenceChangedEventSchema,
  type ServerFrame,
} from "@silverhand/shared";
import { isCurrentViewerScope, onWsFrame, subscribeViewerScope } from "@/lib/ws-client";
import { agentAvailabilityKey, agentPresenceKey } from "../hooks/hooks";

export type AgentPresenceSyncAction =
  | { kind: "invalidate-all" }
  | { kind: "invalidate-availability"; agentId: string }
  | { kind: "invalidate-presence"; agentId: string };

function isAgentAvailabilityOrPresenceQueryKey(queryKey: readonly unknown[]): boolean {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "agents" &&
    typeof queryKey[1] === "string" &&
    queryKey[1] !== "none" &&
    (queryKey[2] === "availability" || queryKey[2] === "presence")
  );
}

/**
 * Pure decision for viewer-scoped agent availability & presence push frames.
 *
 * The two axes remain strictly orthogonal (#task:2049):
 *  - `agent_availability_changed` invalidates ONLY `['agents', id, 'availability']`.
 *  - `agent_presence_changed` invalidates ONLY `['agents', id, 'presence']`.
 *  - `snapshot_required` (on the current viewer scope) invalidates every cached
 *    availability and presence entry — a replay gap may have dropped either frame.
 */
export function decideAgentPresenceSyncAction(
  frame: ServerFrame,
  isViewerScope: (scope: string) => boolean = isCurrentViewerScope,
): AgentPresenceSyncAction | null {
  if (frame.type === "snapshot_required") {
    return isViewerScope(frame.scope) ? { kind: "invalidate-all" } : null;
  }

  if (frame.type !== "event" || !isViewerScope(frame.scope)) {
    return null;
  }

  if (frame.kind === AGENT_AVAILABILITY_CHANGED_EVENT) {
    const parsed = AgentAvailabilityChangedEventSchema.safeParse(frame.payload);
    if (!parsed.success) return null;
    return { kind: "invalidate-availability", agentId: parsed.data.agent_id };
  }

  if (frame.kind === AGENT_PRESENCE_CHANGED_EVENT) {
    const parsed = AgentPresenceChangedEventSchema.safeParse(frame.payload);
    if (!parsed.success) return null;
    return { kind: "invalidate-presence", agentId: parsed.data.agent_id };
  }

  return null;
}

/**
 * Apply a viewer-scoped availability/presence invalidation to the query cache.
 *
 * Active observers refetch immediately; inactive warm entries are marked
 * `isInvalidated: true` without firing background fetches. That closes the
 * warm-cache reuse bug (#task:3335): switching DM A → DM B → DM A reuses a
 * mounted `QueryObserver` (`shouldFetchOptionally` ignores `refetchOnMount:
 * 'always'` when `staleTime: Infinity`), so marking off-screen entries stale on
 * push guarantees the return to DM A refetches immediately instead of painting
 * an outdated status until another surface mounts.
 */
export function ingestAgentPresenceSyncFrame(
  qc: QueryClient,
  frame: ServerFrame,
  isViewerScope: (scope: string) => boolean = isCurrentViewerScope,
): void {
  const action = decideAgentPresenceSyncAction(frame, isViewerScope);
  if (!action) return;

  if (action.kind === "invalidate-all") {
    void qc.invalidateQueries({
      predicate: (query) => isAgentAvailabilityOrPresenceQueryKey(query.queryKey),
    });
    return;
  }

  if (action.kind === "invalidate-availability") {
    void qc.invalidateQueries({ queryKey: agentAvailabilityKey(action.agentId) });
    return;
  }

  void qc.invalidateQueries({ queryKey: agentPresenceKey(action.agentId) });
}

/**
 * Mount once in the app shell (`useAppShellGlobalSync`). Keeps every cached
 * agent's availability and presence entry live across view/DM switches without
 * attaching per-component WS listeners inside `useAgentAvailability` or
 * `useAgentPresence`.
 */
export function useAgentPresenceSync(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const sub = subscribeViewerScope();
    const unsub = onWsFrame((frame) => {
      ingestAgentPresenceSyncFrame(qc, frame);
    });
    return () => {
      sub.unsubscribe();
      unsub();
    };
  }, [qc]);
}
