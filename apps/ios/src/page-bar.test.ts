import { describe, expect, it, vi } from "vitest";
import type { PageBarState } from "@silverhand/client";

vi.mock("./glyph", () => ({
  rasterizeMarkup: vi.fn(async (markup: string) => `png:${/data-id="(\w+)"/.exec(markup)?.[1]}`),
  rasterizeImage: vi.fn(async (url: string) => `picture:${url}`),
}));
import { createIOSPageBar } from "./page-bar";
import type { NativeBridge } from "./bridge";

const state = (title: string): PageBarState => ({
  title,
  titleAction: "Opens settings",
  titleIcon: { glyph: '<svg data-id="hash"></svg>' },
  back: "Back",
  actions: [[{ id: "find", label: "Search", icon: '<svg data-id="find"></svg>' }]],
  tabs: [{ id: "chat", label: "Chat", icon: '<svg data-id="chat"></svg>', closeLabel: null }],
  addTabs: null,
});

describe("iOS page bar", () => {
  it("sends glyphs as PNG, keeps the latest state, and removes the bar", async () => {
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    await Promise.all([bar.sync(state("first")), bar.sync(state("second"))]);
    expect(pageBar).toHaveBeenCalledTimes(1);
    const sent = (pageBar.mock.calls[0] as unknown as [{ state: PageBarState }])[0].state;
    expect(sent.title).toBe("second");
    expect(sent.actions[0]?.[0]?.icon).toBe("png:find");
    expect(sent.tabs?.[0]?.icon).toBe("png:chat");
    expect(sent.titleIcon).toEqual({ glyph: "png:hash" });

    await bar.sync({ ...state("dm"), titleIcon: { image: "blob:face" } });
    expect(
      (pageBar.mock.lastCall as unknown as [{ state: PageBarState }])[0].state.titleIcon,
    ).toEqual({ image: "picture:blob:face" });

    await bar.sync(null);
    expect(pageBar).toHaveBeenLastCalledWith({ state: null });
  });

  it("dispatches warm cached glyphs synchronously in the same turn without microtask lag", async () => {
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    // Warm the cache on first render.
    await bar.sync(state("warm-seed"));
    pageBar.mockClear();

    // Subsequent sync using cached glyphs must invoke `bridge.pageBar` before any `await`.
    const pending = bar.sync(state("Chats"));
    expect(pageBar).toHaveBeenCalledTimes(1);
    const immediate = (pageBar.mock.calls[0] as unknown as [{ state: PageBarState }])[0].state;
    expect(immediate.title).toBe("Chats");
    expect(immediate.actions[0]?.[0]?.icon).toBe("png:find");
    await pending;
  });

  it("tracks concurrent syncs independently per pageKey without cancelling sibling slots", async () => {
    const pageBar = vi.fn(async () => {});
    const bar = createIOSPageBar({ pageBar } as unknown as NativeBridge);

    await Promise.all([
      bar.sync(
        {
          ...state("Root"),
          titleIcon: { glyph: '<svg data-id="rootIcon"></svg>' },
        },
        "page-root",
      ),
      bar.sync(
        {
          ...state("Channel"),
          titleIcon: { glyph: '<svg data-id="chanIcon"></svg>' },
        },
        "page-channel",
      ),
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
