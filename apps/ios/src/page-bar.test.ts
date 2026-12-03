import { describe, expect, it, vi } from "vitest";
import type { PageBarState } from "@silverhand/client";

const cachedPictures = new Map<string, string>();

vi.mock("./glyph", () => ({
  getCachedImagePng: vi.fn((url: string) => cachedPictures.get(url)),
  rasterizeImage: vi.fn(async (url: string) => {
    const encoded = `picture:${url}`;
    cachedPictures.set(url, encoded);
    return encoded;
  }),
}));

import { createIOSPageBar } from "./page-bar";
import type { NativeBridge } from "./bridge";

const state = (title: string): PageBarState => ({
  title,
  titleAction: "Opens settings",
  titleIcon: { glyph: "hash" },
  back: "Back",
  actions: [[{ id: "find", label: "Search", icon: "search" }]],
  tabs: [{ id: "chat", label: "Chat", icon: "chats", closeLabel: null }],
  addTabs: null,
});

describe("iOS page bar", () => {
  it("dispatches semantic glyph icons synchronously on cold start without microtask lag", async () => {
    cachedPictures.clear();
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    // Cold-start sync MUST invoke `bridge.pageBar` synchronously before any `await`.
    const pending = bar.sync(state("general"), "p1");
    expect(pageBar).toHaveBeenCalledTimes(1);
    const immediate = (
      pageBar.mock.calls[0] as unknown as [{ pageKey?: string; state: PageBarState }]
    )[0];
    expect(immediate.pageKey).toBe("p1");
    expect(immediate.state.title).toBe("general");
    expect(immediate.state.titleIcon).toEqual({ glyph: "hash" });
    expect(immediate.state.actions[0]?.[0]?.icon).toBe("search");
    expect(immediate.state.tabs?.[0]?.icon).toBe("chats");
    await pending;

    await bar.sync(null);
    expect(pageBar).toHaveBeenLastCalledWith({ state: null });
  });

  it("sends frame-0 placeholder immediately for uncached picture avatars and upgrades once decoded", async () => {
    cachedPictures.clear();
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    const pending = bar.sync({ ...state("Alice"), titleIcon: { image: "blob:alice" } }, "p-dm");
    // Frame 0 fires synchronously before `await rasterizeImage` resolves.
    expect(pageBar).toHaveBeenCalledTimes(1);
    const frame0 = (
      pageBar.mock.calls[0] as unknown as [{ pageKey?: string; state: PageBarState }]
    )[0];
    expect(frame0.state.title).toBe("Alice");
    expect(frame0.state.titleIcon).toEqual({ glyph: "user" });

    await pending;
    expect(pageBar).toHaveBeenCalledTimes(2);
    const settled = (
      pageBar.mock.lastCall as unknown as [{ pageKey?: string; state: PageBarState }]
    )[0];
    expect(settled.state.titleIcon).toEqual({ image: "picture:blob:alice" });

    // Second entry into the same DM uses the warm picture synchronously in 1 call.
    pageBar.mockClear();
    const warm = bar.sync({ ...state("Alice"), titleIcon: { image: "blob:alice" } }, "p-dm-2");
    expect(pageBar).toHaveBeenCalledTimes(1);
    expect(
      (pageBar.mock.calls[0] as unknown as [{ state: PageBarState }])[0].state.titleIcon,
    ).toEqual({ image: "picture:blob:alice" });
    await warm;
    expect(pageBar).toHaveBeenCalledTimes(1);
  });

  it("tracks concurrent syncs independently per pageKey without cancelling sibling slots", async () => {
    cachedPictures.clear();
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    await Promise.all([
      bar.sync({ ...state("Root"), titleIcon: { glyph: "chats" } }, "page-root"),
      bar.sync({ ...state("Channel"), titleIcon: { glyph: "hash" } }, "page-channel"),
    ]);

    expect(pageBar).toHaveBeenCalledTimes(2);
    const payloads = pageBar.mock.calls.map(
      (call) => (call as unknown as [{ pageKey?: string; state: PageBarState }])[0],
    );
    expect(payloads.map((p) => ({ pageKey: p.pageKey, title: p.state.title }))).toEqual([
      { pageKey: "page-root", title: "Root" },
      { pageKey: "page-channel", title: "Channel" },
    ]);
  });
});
