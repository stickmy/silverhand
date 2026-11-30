import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  decodeTransportEpoch,
  decodeTransportSeq,
  type ServerFrame,
  type WorkspaceAttentionModesDto,
} from "@silverhand/shared";
import { applyAttentionFrame, attentionModesKey } from "./hooks";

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
