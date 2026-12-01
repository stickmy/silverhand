import { describe, expect, it, vi } from "vitest";
import { streamCoverScope } from "./stream-cover-scope";

describe("streamCoverScope", () => {
  it("tracks nested covers and notifies only on boundary transitions", () => {
    const listener = vi.fn();
    const unsub = streamCoverScope.subscribe(listener);

    expect(streamCoverScope.covered).toBe(false);
    const releaseA = streamCoverScope.acquire();
    expect(streamCoverScope.covered).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    const releaseB = streamCoverScope.acquire();
    expect(streamCoverScope.covered).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    releaseA();
    releaseA(); // idempotent
    expect(streamCoverScope.covered).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    releaseB();
    expect(streamCoverScope.covered).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });
});
