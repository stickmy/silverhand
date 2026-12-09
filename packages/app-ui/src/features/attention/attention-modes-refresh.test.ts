import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  decodeTransportEpoch,
  decodeTransportSeq,
  type AttentionBadgeRollupDto,
  type ServerFrame,
  type WorkspaceAttentionModesDto,
} from "@silverhand/shared";
import { applyAttentionFrame, attentionBadgesKey, attentionModesKey } from "./hooks";

const WS = "ws_1";

function event(kind: string, payload: unknown): ServerFrame {
  return {
    type: "event",
    scope: "viewer:u1",
    kind,
    payload,
    epoch: decodeTransportEpoch("e1"),
    seq: decodeTransportSeq(1),
  } as ServerFrame;
}

function setup(directed: number): { qc: QueryClient; seen: string[] } {
  const qc = new QueryClient();
  qc.setQueryData<WorkspaceAttentionModesDto>(attentionModesKey(WS), {
    workspace_id: WS,
    muted: false,
    channels: [
      {
        conversation_id: "c1",
        mode: "all",
        effective_mode: "all",
        directed_unread_count: directed,
      },
    ],
  } as WorkspaceAttentionModesDto);
  const seen: string[] = [];
  vi.spyOn(qc, "invalidateQueries").mockImplementation((filters?: unknown) => {
    seen.push(JSON.stringify((filters as { queryKey?: unknown }).queryKey));
    return Promise.resolve();
  });
  return { qc, seen };
}

const unread = (conversation: string) =>
  event("unread_updated", {
    conversation_id: conversation,
    workspace_id: WS,
    conversation_unread_count: 1,
    workspace_unread_count: 1,
    latest_unread: null,
  });

describe("attention modes refresh", () => {
  it("skips a message unread update when the channel has no directed unread", () => {
    const { qc, seen } = setup(0);
    applyAttentionFrame(qc, unread("c1"), true);
    applyAttentionFrame(qc, unread("c-unknown"), true);
    expect(seen).not.toContain(JSON.stringify(["attention", "modes"]));
    expect(seen).not.toContain(JSON.stringify(attentionModesKey(WS)));
  });

  it("re-reads that workspace's batch when the channel has directed unread", () => {
    const { qc, seen } = setup(2);
    applyAttentionFrame(qc, unread("c1"), true);
    expect(seen).toContain(JSON.stringify(attentionModesKey(WS)));
  });

  it("re-reads when a batch read is in flight even if the cached count is zero", () => {
    const { qc, seen } = setup(0);
    void qc.fetchQuery({
      queryKey: attentionModesKey(WS),
      queryFn: () => new Promise<WorkspaceAttentionModesDto>(() => {}),
    });
    applyAttentionFrame(qc, unread("c1"), true);
    expect(seen).toContain(JSON.stringify(attentionModesKey(WS)));
  });

  it("re-reads every batch on a notification and on a badge unread update", () => {
    for (const frame of [event("notification", {}), event("unread_updated", { marked: 1 })]) {
      const { qc, seen } = setup(0);
      applyAttentionFrame(qc, frame, true);
      expect(seen).toContain(JSON.stringify(["attention", "modes"]));
    }
  });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function modesPayload(directed: number): WorkspaceAttentionModesDto {
  return {
    workspace_id: WS,
    muted: false,
    channels: [
      {
        conversation_id: "c1",
        mode: "all",
        effective_mode: "all",
        directed_unread_count: directed,
      },
    ],
  } as WorkspaceAttentionModesDto;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("attention cold-start invalidation convergence (#3232)", () => {
  it("restarts an in-flight cold modes read on notification so stale 0 never commits", async () => {
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity },
      },
    });
    const fetches: Deferred<WorkspaceAttentionModesDto>[] = [];
    const observer = new QueryObserver<WorkspaceAttentionModesDto>(qc, {
      queryKey: attentionModesKey(WS),
      queryFn: () => {
        const d = deferred<WorkspaceAttentionModesDto>();
        fetches.push(d);
        return d.promise;
      },
    });
    const unsub = observer.subscribe(() => {});

    try {
      expect(fetches).toHaveLength(1);
      expect(qc.getQueryData(attentionModesKey(WS))).toBeUndefined();

      applyAttentionFrame(qc, event("notification", {}), true);
      await flushMicrotasks();

      expect(fetches).toHaveLength(2);

      // The pre-event cold snapshot resolves late with 0 and must be discarded.
      fetches[0]!.resolve(modesPayload(0));
      await flushMicrotasks();
      expect(qc.getQueryData(attentionModesKey(WS))).toBeUndefined();

      // The post-notification read lands with directed_unread_count = 1.
      fetches[1]!.resolve(modesPayload(1));
      await flushMicrotasks();
      expect(
        qc.getQueryData<WorkspaceAttentionModesDto>(attentionModesKey(WS))?.channels[0]
          ?.directed_unread_count,
      ).toBe(1);
      expect(qc.getQueryState(attentionModesKey(WS))?.isInvalidated).toBe(false);

      // A subsequent normal message in the same channel still refreshes and preserves 1.
      applyAttentionFrame(qc, unread("c1"), true);
      await flushMicrotasks();
      expect(fetches).toHaveLength(3);
      fetches[2]!.resolve(modesPayload(1));
      await flushMicrotasks();
      expect(
        qc.getQueryData<WorkspaceAttentionModesDto>(attentionModesKey(WS))?.channels[0]
          ?.directed_unread_count,
      ).toBe(1);
    } finally {
      unsub();
    }
  });

  it("converges on the latest count when multiple notifications arrive during cold start", async () => {
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity },
      },
    });
    const fetches: Deferred<WorkspaceAttentionModesDto>[] = [];
    const observer = new QueryObserver<WorkspaceAttentionModesDto>(qc, {
      queryKey: attentionModesKey(WS),
      queryFn: () => {
        const d = deferred<WorkspaceAttentionModesDto>();
        fetches.push(d);
        return d.promise;
      },
    });
    const unsub = observer.subscribe(() => {});

    try {
      expect(fetches).toHaveLength(1);

      applyAttentionFrame(qc, event("notification", {}), true);
      applyAttentionFrame(qc, event("notification", {}), true);
      await flushMicrotasks();

      expect(fetches).toHaveLength(3);

      // Both superseded cold reads resolve out of order; neither may commit.
      fetches[1]!.resolve(modesPayload(1));
      fetches[0]!.resolve(modesPayload(0));
      await flushMicrotasks();
      expect(qc.getQueryData(attentionModesKey(WS))).toBeUndefined();

      fetches[2]!.resolve(modesPayload(2));
      await flushMicrotasks();
      expect(
        qc.getQueryData<WorkspaceAttentionModesDto>(attentionModesKey(WS))?.channels[0]
          ?.directed_unread_count,
      ).toBe(2);
    } finally {
      unsub();
    }
  });

  it("restarts an in-flight cold attention badges read on notification", async () => {
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity },
      },
    });
    const fetches: Deferred<AttentionBadgeRollupDto>[] = [];
    const observer = new QueryObserver<AttentionBadgeRollupDto>(qc, {
      queryKey: attentionBadgesKey(),
      queryFn: () => {
        const d = deferred<AttentionBadgeRollupDto>();
        fetches.push(d);
        return d.promise;
      },
    });
    const unsub = observer.subscribe(() => {});

    try {
      expect(fetches).toHaveLength(1);

      applyAttentionFrame(qc, event("notification", {}), true);
      await flushMicrotasks();

      expect(fetches).toHaveLength(2);

      fetches[0]!.resolve({
        by_workspace: {},
        direct_pairs: 0,
        total: 0,
        muted_workspace_ids: [],
      });
      await flushMicrotasks();
      expect(qc.getQueryData(attentionBadgesKey())).toBeUndefined();

      fetches[1]!.resolve({
        by_workspace: { [WS]: 1 },
        direct_pairs: 0,
        total: 1,
        muted_workspace_ids: [],
      });
      await flushMicrotasks();
      expect(qc.getQueryData<AttentionBadgeRollupDto>(attentionBadgesKey())?.total).toBe(1);
    } finally {
      unsub();
    }
  });
});
