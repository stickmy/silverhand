import { describe, expect, it, vi } from "vitest";
import type { PageBarCapability, PageBarState } from "@silverhand/client";
import { FALLBACK_ORDER, PageBarHub, type PageBarDeclaration } from "./page-bar";
import { t } from "@/lib/i18n";

vi.mock("@/platform", () => ({ getPlatform: () => ({}) }));

const declaration = (title: string): PageBarDeclaration => ({
  title,
  titleAction: null,
  actions: [],
  tabs: null,
  addTabs: null,
});

function setup() {
  const sent: (PageBarState | null)[] = [];
  const calls: Array<{ pageKey?: string; state: PageBarState | null }> = [];
  const bar: PageBarCapability = {
    sync: vi.fn(async (state: PageBarState | null, pageKey?: string) => {
      sent.push(state);
      calls.push({ pageKey, state });
    }),
    subscribe: vi.fn(async () => () => {}),
  };
  const hub = new PageBarHub(bar, () => {});
  return { hub, sent, calls };
}

describe("PageBarHub", () => {
  it("sends one state for a page handing the bar to the next within a commit", () => {
    const { hub, sent } = setup();
    const first = hub.order();
    hub.claim(first, { bar: declaration("A"), handlers: () => ({}) });
    hub.flush();

    const second = hub.order();
    hub.claim(first, null);
    hub.claim(second, { bar: declaration("B"), handlers: () => ({}) });
    hub.flush();

    expect(sent.map((state) => state?.title ?? null)).toEqual(["A", "B"]);
  });

  it("draws the bar again after it was cleared outside a flush", () => {
    const { hub, sent } = setup();
    hub.claim(hub.order(), { bar: declaration("Chats"), handlers: () => ({}) });
    hub.flush();
    hub.clear();
    hub.flush();
    expect(sent.map((state) => state?.title ?? null)).toEqual(["Chats", null, "Chats"]);
  });

  it("shows the fallback only while no page claims the bar", () => {
    const { hub, sent } = setup();
    hub.claim(FALLBACK_ORDER, { bar: declaration("Members"), handlers: () => ({}) });
    hub.flush();
    const page = hub.order();
    hub.claim(page, { bar: declaration("Agent"), handlers: () => ({}) });
    hub.flush();
    hub.claim(page, null);
    hub.flush();

    expect(sent.map((state) => state?.title ?? null)).toEqual(["Members", "Agent", "Members"]);
  });

  it("removes the bar for a page that claims none", () => {
    const { hub, sent } = setup();
    hub.claim(FALLBACK_ORDER, { bar: declaration("Chats"), handlers: () => ({}) });
    hub.flush();
    hub.claim(hub.order(), { bar: null, handlers: () => ({}) });
    hub.flush();

    expect(sent.map((state) => state?.title ?? null)).toEqual(["Chats", null]);
  });

  it("adds Back from navigation and resends when it changes", () => {
    const { hub, sent } = setup();
    hub.claim(hub.order(), { bar: declaration("A"), handlers: () => ({}) });
    hub.flush();
    hub.navigate({ canBack: true, page: "a", back: () => {} });
    hub.flush();
    hub.flush();

    expect(sent.map((state) => state?.back ?? null)).toEqual([null, t("common.back")]);
  });

  it("shows a large title only at a Tab root", () => {
    const { hub, sent } = setup();
    hub.claim(hub.order(), {
      bar: { ...declaration("Search"), largeTitle: true },
      handlers: () => ({}),
    });
    hub.flush();
    hub.navigate({ canBack: true, page: "search", back: () => {} });
    hub.flush();

    expect(sent.map((state) => state?.largeTitle ?? null)).toEqual([true, null]);
  });

  it("routes events to the standing claim and Back to navigation", () => {
    const { hub } = setup();
    const under = vi.fn();
    const top = vi.fn();
    const back = vi.fn();
    hub.navigate({ canBack: true, page: "b", back });
    hub.claim(hub.order(), { bar: declaration("A"), handlers: () => ({ action: under }) });
    hub.claim(hub.order(), { bar: declaration("B"), handlers: () => ({ action: top }) });

    hub.dispatch({ kind: "action", id: "find" });
    hub.dispatch({ kind: "back" });

    expect(top).toHaveBeenCalledWith({ kind: "action", id: "find" });
    expect(under).not.toHaveBeenCalled();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("syncs each page in a native stack independently and routes pageKey events", () => {
    const { hub, calls } = setup();
    const onRootAction = vi.fn();
    const onChannelAction = vi.fn();

    hub.claim(hub.order(), {
      pageKey: "p-root",
      bar: { ...declaration("Chats"), largeTitle: true },
      handlers: () => ({ action: onRootAction }),
    });
    hub.claim(hub.order(), {
      pageKey: "p-channel",
      bar: { ...declaration("General"), largeTitle: true },
      handlers: () => ({ action: onChannelAction }),
    });
    hub.navigate({
      canBack: true,
      page: "p-channel",
      stack: ["p-root", "p-channel"],
      keptPages: ["p-root", "p-channel"],
      back: () => {},
    });
    hub.flush();

    expect(
      calls.map((c) => ({
        pageKey: c.pageKey,
        title: c.state?.title,
        back: c.state?.back,
        largeTitle: c.state?.largeTitle,
      })),
    ).toEqual([
      {
        pageKey: "p-root",
        title: "Chats",
        back: null,
        largeTitle: true,
      },
      {
        pageKey: "p-channel",
        title: "General",
        back: t("common.back"),
        largeTitle: undefined,
      },
    ]);

    hub.dispatch({ kind: "action", id: "compose", pageKey: "p-root" });
    expect(onRootAction).toHaveBeenCalledWith({ kind: "action", id: "compose", pageKey: "p-root" });
    expect(onChannelAction).not.toHaveBeenCalled();

    // Popping `p-channel` off the stack clears its native slot bar (`sync(null, "p-channel")`).
    calls.length = 0;
    hub.claim(2, null);
    hub.navigate({
      canBack: false,
      page: "p-root",
      stack: ["p-root"],
      keptPages: ["p-root"],
      back: () => {},
    });
    hub.flush();
    expect(calls).toEqual([{ pageKey: "p-channel", state: null }]);

    // Leaving stack mode (e.g. unfolding Duo) clears the compact bar cleanly.
    calls.length = 0;
    hub.claim(1, null);
    hub.navigate({
      canBack: true,
      page: "p-channel",
      stack: [],
      keptPages: ["p-root", "p-channel"],
      back: () => {},
    });
    hub.flush();
    expect(calls).toEqual([{ pageKey: undefined, state: null }]);
  });

  it("isolates page-scoped fallback claims across cross-section stacked pages", () => {
    const { hub, calls } = setup();

    // Kept Settings root relies solely on its page-scoped fallback ("Settings").
    hub.claim(hub.order(), {
      pageKey: "p-settings",
      fallback: true,
      bar: declaration("Settings"),
      handlers: () => ({}),
    });
    // A pushed Members page registers its own page-scoped fallback ("Members")
    // plus an explicit bar claim ("Agent").
    hub.claim(hub.order(), {
      pageKey: "p-members",
      fallback: true,
      bar: declaration("Members"),
      handlers: () => ({}),
    });
    hub.claim(hub.order(), {
      pageKey: "p-members",
      bar: declaration("Agent"),
      handlers: () => ({}),
    });

    hub.navigate({
      canBack: true,
      page: "p-members",
      stack: ["p-settings", "p-members"],
      keptPages: ["p-settings", "p-members"],
      back: () => {},
    });
    hub.flush();

    expect(calls.map((c) => ({ pageKey: c.pageKey, title: c.state?.title }))).toEqual([
      { pageKey: "p-settings", title: "Settings" },
      { pageKey: "p-members", title: "Agent" },
    ]);
  });
});
