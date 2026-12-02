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
      await vi.advanceTimersByTimeAsync(250);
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
});
