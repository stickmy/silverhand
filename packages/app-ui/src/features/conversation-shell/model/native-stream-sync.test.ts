import { describe, expect, it, vi } from "vitest";
import type {
  MessageStreamAck,
  MessageStreamCapability,
  MessageStreamChrome,
  MessageStreamSync,
  StreamRowSnapshot,
} from "@silverhand/client";
import { createStreamSync } from "./native-stream-sync";
import { sampleStreamPalette } from "./native-message-stream-projector";

const chrome: MessageStreamChrome = {
  restAt: "bottom",
  palette: sampleStreamPalette(false),
  edges: {
    hasMoreBefore: false,
    hasMoreAfter: false,
    loadingBefore: false,
    loadingAfter: false,
    isAtTail: true,
    hasNewerLiveGap: false,
    jumpToLatestLabel: "Latest",
  },
};

function row(id: string): StreamRowSnapshot {
  return { kind: "day_divider", id, label: id, v: id };
}

describe("native stream acknowledgments", () => {
  it("coalesces in-flight edits against the acknowledged rows and resends a snapshot after baseline loss", async () => {
    const patches: MessageStreamSync[] = [];
    let respond!: (ack: MessageStreamAck) => void;
    const bridge: MessageStreamCapability = {
      layout: vi.fn(),
      remove: vi.fn(),
      subscribe: vi.fn(),
      sync: (patch) => {
        patches.push(patch);
        return new Promise((resolve) => {
          respond = resolve;
        });
      },
    };
    vi.useFakeTimers();
    const engine = createStreamSync("channel", bridge);
    try {
      engine.update({ chrome, rows: [row("a")] });
      engine.update({ chrome, rows: [row("a"), row("b")] }, { kind: "bottom" });
      engine.update({ chrome, rows: [row("a"), row("c")] });
      expect(patches).toHaveLength(1);
      respond({ revision: 1 });
      await Promise.resolve();
      expect(patches[1]).toMatchObject({
        base: 1,
        upserts: [row("c")],
        scroll: { kind: "bottom" },
      });
      respond({ resync: true });
      // Baseline loss is answered at once, without the failure backoff.
      await vi.advanceTimersByTimeAsync(0);
      expect(patches[2]).toMatchObject({
        base: 0,
        chrome,
        upserts: [row("a"), row("c")],
        scroll: { kind: "bottom" },
      });
      respond({ revision: 1 });
      await Promise.resolve();
      engine.update({ chrome, rows: [row("a"), row("c")] });
      expect(patches).toHaveLength(3);
    } finally {
      engine.dispose();
      vi.useRealTimers();
    }
  });

  it("backs off when native rejects a full snapshot", async () => {
    const patches: MessageStreamSync[] = [];
    const acks: MessageStreamAck[] = [{ resync: true }, { resync: true }, { revision: 1 }];
    const bridge: MessageStreamCapability = {
      layout: vi.fn(),
      remove: vi.fn(),
      subscribe: vi.fn(),
      sync: async (patch) => {
        patches.push(patch);
        return acks.shift() ?? { revision: patch.revision };
      },
    };
    vi.useFakeTimers();
    const engine = createStreamSync("channel", bridge);
    try {
      engine.update({ chrome, rows: [row("a")] });
      await vi.advanceTimersByTimeAsync(0);
      expect(patches).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(249);
      expect(patches).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(patches).toHaveLength(2);
      // The second rejection doubles the delay.
      await vi.advanceTimersByTimeAsync(499);
      expect(patches).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(patches).toHaveLength(3);
      expect(patches.every((patch) => patch.base === 0)).toBe(true);
    } finally {
      engine.dispose();
      vi.useRealTimers();
    }
  });
});
