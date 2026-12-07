import { describe, expect, it, vi } from "vitest";
import { serializeOverlayCutouts, streamCoverScope } from "./stream-cover-scope";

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

  it("serializes overlay cutout geometry deterministically for dedupe", () => {
    expect(serializeOverlayCutouts([])).toBe("");
    expect(
      serializeOverlayCutouts([
        { left: 200, top: 38, width: 640, height: 420, radius: 12 },
        { left: 240, top: 120, width: 180, height: 220, radius: 8 },
      ]),
    ).toBe("200,38,640,420,12|240,120,180,220,8");
  });
});
