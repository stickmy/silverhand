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

  it("re-hydrates a full snapshot when setLayout observes native lost the acknowledged revision while idle", async () => {
    const patches: MessageStreamSync[] = [];
    let nativeRevision = 0;
    const bridge: MessageStreamCapability = {
      layout: vi.fn(async () => ({ revision: nativeRevision })),
      remove: vi.fn(async () => {}),
      subscribe: vi.fn(async () => () => {}),
      sync: async (patch) => {
        patches.push(patch);
        nativeRevision = patch.revision;
        return { revision: patch.revision };
      },
    };

    const engine = createStreamSync("p1::conv-1", bridge);
    try {
      engine.update({ chrome, rows: [row("m1"), row("m2")] });
      await Promise.resolve();
      expect(patches).toHaveLength(1);
      expect(nativeRevision).toBe(1);

      // Matching native revision on layout change sends no redundant snapshot.
      engine.setLayout({ key: "p1::conv-1", frame: null, visible: false, underlay: false });
      await Promise.resolve();
      expect(patches).toHaveLength(1);

      // Simulate native recreating an empty MessageStreamView (revision reset to 0) while idle.
      nativeRevision = 0;
      engine.setLayout({ key: "p1::conv-1", frame: null, visible: true, underlay: false });
      await Promise.resolve();
      await Promise.resolve();

      expect(patches).toHaveLength(2);
      expect(patches[1]).toMatchObject({
        key: "p1::conv-1",
        base: 0,
        revision: 1,
        chrome,
        order: ["m1", "m2"],
        upserts: [row("m1"), row("m2")],
      });
    } finally {
      engine.dispose();
    }
  });
});
