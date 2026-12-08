import { modalScope } from "@/lib/modal-scope";
import type {
  NativeNavigationCommand,
  NativeNavigationEvent,
  NativeNavigationSnapshot,
  NavigationCapability,
  NavigationTab,
} from "@silverhand/client";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  ref: undefined as { current: any } | undefined,
  compact: true,
  native: undefined as NavigationCapability | undefined,
  rafCallbacks: [] as Array<() => void>,
}));

vi.mock("react", () => ({
  useEffect: (fn: () => void | (() => void)) => h.effects.push(fn),
  useCallback: (fn: unknown) => fn,
  useRef: (initial: unknown) => (h.ref ??= { current: initial }),
}));
vi.mock("./layout", () => ({ useCompactLayout: () => h.compact }));
vi.mock("@/platform", () => ({
  getOptionalPlatform: () => (h.native ? { navigation: h.native } : undefined),
}));

import { useNativeNavigation } from "./native";
import { NativeNavigationMirror } from "./native-mirror";
import { showsTabBar } from "./presentation";
import { NavigationStore } from "./store";

afterEach(() => {
  h.effects = [];
  h.ref = undefined;
  h.native = undefined;
  h.rafCallbacks = [];
  vi.unstubAllGlobals();
});

function createMockNativeModel() {
  let session = "";
  let revision = 0;
  let activeTab: NavigationTab = "chat";
  const stacks: Record<NavigationTab, Array<{ id: string; url: string }>> = {
    chat: [],
    activity: [],
    tasks: [],
    me: [],
  };
  let nextPageNum = 1;
  let listener: (event: NativeNavigationEvent) => void = () => {};
  const commands: NativeNavigationCommand[] = [];
  const commits: Array<{ session: string; revision: number; pageId: string }> = [];

  const snapshot = (): NativeNavigationSnapshot => {
    const stack = stacks[activeTab];
    return {
      session,
      revision,
      tab: activeTab,
      activePageId: stack[stack.length - 1]?.id ?? "",
      stack: stack.map((entry) => ({ ...entry })),
      keptPageIds: (["chat", "activity", "tasks", "me"] as const).flatMap((t) =>
        stacks[t].map((entry) => entry.id),
      ),
      canBack: stack.length > 1,
      tabBarHeight: 80,
    };
  };

  const native: NavigationCapability = {
    ownsPageStack: true,
    command: vi.fn(async (cmd: NativeNavigationCommand) => {
      commands.push(cmd);
      if (cmd.kind === "bootstrap") {
        session = cmd.session;
        activeTab = cmd.tab;
        for (const t of ["chat", "activity", "tasks", "me"] as const) {
          stacks[t] = [
            t === cmd.tab
              ? { id: cmd.initialPageId, url: cmd.initialUrl }
              : { id: `root-${t}`, url: `/${t}` },
          ];
        }
        revision += 1;
        return snapshot();
      }
      if (cmd.session !== session) {
        return snapshot();
      }
      if (cmd.kind === "push") {
        if (stacks[activeTab].at(-1)?.url !== cmd.url) {
          stacks[activeTab].push({ id: `p-${nextPageNum++}`, url: cmd.url });
          revision += 1;
        }
      } else if (cmd.kind === "replace") {
        const stack = stacks[activeTab];
        if (stack.length > 1 && stack[stack.length - 2]?.url === cmd.url) {
          stack.pop();
          revision += 1;
        } else if (stack.length > 0 && stack[stack.length - 1]!.url !== cmd.url) {
          stack[stack.length - 1]!.url = cmd.url;
          revision += 1;
        }
      } else if (cmd.kind === "pop") {
        const stack = stacks[activeTab];
        if (stack.length > 1) {
          stack.splice(Math.max(1, stack.length - (cmd.count ?? 1)));
          revision += 1;
        } else if (cmd.fallbackUrl && stack[0]?.url !== cmd.fallbackUrl) {
          stack[0]!.url = cmd.fallbackUrl;
          revision += 1;
        }
      } else if (cmd.kind === "selectTab") {
        if (activeTab !== cmd.tab) {
          activeTab = cmd.tab;
          revision += 1;
        } else if (stacks[activeTab].length > 1) {
          stacks[activeTab] = [stacks[activeTab][0]!];
          revision += 1;
        }
      } else if (cmd.kind === "openSection") {
        activeTab = cmd.tab;
        if (stacks[activeTab].at(-1)?.url !== cmd.url) {
          stacks[activeTab].push({ id: `p-${nextPageNum++}`, url: cmd.url });
        }
        revision += 1;
      } else if (cmd.kind === "external") {
        if (cmd.tab) activeTab = cmd.tab;
        if (stacks[activeTab].at(-1)?.url !== cmd.url) {
          stacks[activeTab].push({ id: `p-${nextPageNum++}`, url: cmd.url });
        }
        revision += 1;
      }
      return snapshot();
    }),
    didCommitPage: vi.fn(async (input) => {
      commits.push(input);
    }),
    badges: vi.fn(async () => {}),
    avatar: vi.fn(async () => {}),
    reset: vi.fn(async (expected: string) => {
      if (expected === session) {
        session = "";
        revision = 0;
      }
    }),
    subscribe: vi.fn(async (fn) => {
      listener = fn;
      return vi.fn();
    }),
  };

  return {
    native,
    commands,
    commits,
    nativePopTo: (targetPageId: string) => {
      const stack = stacks[activeTab];
      const idx = stack.findIndex((entry) => entry.id === targetPageId);
      if (idx >= 0 && idx < stack.length - 1) {
        stacks[activeTab] = stack.slice(0, idx + 1);
        revision += 1;
        listener({ kind: "snapshot", snapshot: snapshot() });
      }
    },
    nativeSelectTab: (tab: NavigationTab) => {
      activeTab = tab;
      revision += 1;
      listener({ kind: "snapshot", snapshot: snapshot() });
    },
    emitBackBlocked: () => {
      listener({
        kind: "backBlocked",
        session,
        pageId: stacks[activeTab].at(-1)?.id ?? "",
      });
    },
  };
}

function setupNative(initialUrl = "/chat") {
  const host = createMockNativeModel();
  h.native = host.native;
  vi.stubGlobal("document", {
    documentElement: { style: { setProperty: vi.fn(), removeProperty: vi.fn() } },
  });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    h.rafCallbacks.push(cb);
    return h.rafCallbacks.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());

  h.compact = true;
  const mirror = new NativeNavigationMirror(initialUrl, host.native);
  let allowed = true;
  const guardCalls = vi.fn(() => allowed);
  const run = useNativeNavigation(mirror, guardCalls, false, undefined, mirror.getSnapshot());
  const cleanups = h.effects.map((effect) => effect());
  const flushFrames = () => {
    while (h.rafCallbacks.length > 0) {
      const batch = h.rafCallbacks.splice(0);
      for (const cb of batch) cb();
    }
  };
  const cleanup = () => {
    for (const fn of cleanups) {
      if (typeof fn === "function") fn();
    }
  };
  return {
    mirror,
    host,
    run,
    guardCalls,
    flushFrames,
    cleanup,
    deny: () => {
      allowed = false;
    },
    allow: () => {
      allowed = true;
    },
  };
}

it("hides global navigation in details, retains workspace and filtered task roots", () => {
  expect(showsTabBar("/chat/w/workspace")).toBe(true);
  expect(showsTabBar("/me")).toBe(true);
  expect(showsTabBar("/tasks", "?status=open")).toBe(true);
  for (const path of ["/chat/d/c", "/members", "/settings"]) expect(showsTabBar(path)).toBe(false);
  expect(showsTabBar("/tasks", "?pane=task.t")).toBe(false);
});

it("enforces leave guards locally for Web/Desktop NavigationStore", () => {
  const store = new NavigationStore("/chat");
  let allowed = true;
  const run = useNativeNavigation(store, () => allowed, false);
  expect(run(() => store.go("/chat/d/c"))).toBe(true);
  expect(store.getSnapshot().location.pathname).toBe("/chat/d/c");
  allowed = false;
  expect(run(store.back)).toBe(false);
  expect(store.getSnapshot().location.pathname).toBe("/chat/d/c");
});

it("dispatches explicit commands to native and mirrors authoritative snapshots", async () => {
  const { mirror, host, run, deny, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));
  expect(host.commands[0]).toMatchObject({
    kind: "bootstrap",
    session: mirror.session,
    initialUrl: "/chat",
    tab: "chat",
    showsTabBar: true,
    compact: true,
    leaveGuarded: false,
    blocked: false,
    dark: false,
  });

  expect(run(() => mirror.go("/chat/d/c"))).toBe(true);
  await vi.waitFor(() => expect(mirror.getSnapshot().location.pathname).toBe("/chat/d/c"));
  expect(mirror.getSnapshot().stack).toHaveLength(2);
  expect(mirror.getSnapshot().canBack).toBe(true);
  expect(host.commands.at(-1)).toEqual({
    kind: "push",
    session: mirror.session,
    url: "/chat/d/c",
    showsTabBar: false,
  });

  deny();
  expect(run(mirror.back)).toBe(false);
  expect(mirror.getSnapshot().location.pathname).toBe("/chat/d/c");

  cleanup();
});

it("applies native-driven pops and tab switches directly from native snapshot events", async () => {
  const { mirror, host, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));
  const rootPage = mirror.getSnapshot().page;

  mirror.go("/chat/dm/conv-1");
  await vi.waitFor(() => expect(mirror.getSnapshot().stack).toHaveLength(2));
  const dmPage = mirror.getSnapshot().page;

  mirror.go("/chat/dm/conv-1?pane=agent:a1");
  await vi.waitFor(() => expect(mirror.getSnapshot().stack).toHaveLength(3));

  host.nativePopTo(dmPage);
  expect(mirror.getSnapshot().page).toBe(dmPage);
  expect(mirror.getSnapshot().stack).toEqual([rootPage, dmPage]);

  host.nativeSelectTab("tasks");
  expect(mirror.getSnapshot().tab).toBe("tasks");
  expect(mirror.getSnapshot().location.pathname).toBe("/tasks");

  cleanup();
});

it("triggers Web leave guard callback when native reports backBlocked", async () => {
  const { mirror, host, guardCalls, deny, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));
  deny();
  guardCalls.mockClear();
  host.emitBackBlocked();
  expect(guardCalls).toHaveBeenCalledOnce();
  cleanup();
});

it("reports modal blocking state via updateState without mutating stacks", async () => {
  const { mirror, host, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));
  const close = modalScope.acquire();
  expect(host.commands.at(-1)).toMatchObject({
    kind: "updateState",
    blocked: true,
  });
  close();
  expect(host.commands.at(-1)).toMatchObject({
    kind: "updateState",
    blocked: false,
  });
  cleanup();
});

it("confirms painted revisions causally via didCommitPage after two animation frames", async () => {
  const { mirror, host, flushFrames, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));

  // Re-run effects with committed revision 1.
  h.effects = [];
  useNativeNavigation(mirror, () => true, false, undefined, mirror.getSnapshot());
  const commitCleanup = h.effects[2]!();
  expect(host.commits).toHaveLength(0);

  // First rAF schedules second rAF; didCommitPage fires after paint settles.
  const firstBatch = h.rafCallbacks.splice(0);
  for (const cb of firstBatch) cb();
  expect(host.commits).toHaveLength(0);

  flushFrames();
  expect(host.commits).toEqual([
    {
      session: mirror.session,
      revision: 1,
      pageId: mirror.getSnapshot().page,
    },
  ]);

  if (typeof commitCleanup === "function") commitCleanup();
  cleanup();
});

it("resets native and clears tab bar height when session ends", async () => {
  const { mirror, host, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));
  cleanup();
  expect(host.native.reset).toHaveBeenCalledWith(mirror.session);
  expect(document.documentElement.style.removeProperty).toHaveBeenCalledWith(
    "--native-tab-bar-height",
  );
});

it("updates compact and dark chrome state without resetting the native session", async () => {
  const { mirror, host, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));

  h.effects = [];
  h.compact = false;
  useNativeNavigation(mirror, () => true, true, undefined, mirror.getSnapshot());
  h.effects[1]!();

  expect(host.native.reset).not.toHaveBeenCalled();
  expect(host.commands.at(-1)).toMatchObject({
    kind: "updateState",
    compact: false,
    dark: true,
  });
  cleanup();
});

it("publishes same-revision transitioning updates so native push settles causally", async () => {
  const { mirror, cleanup } = setupNative("/chat");
  await vi.waitFor(() => expect(mirror.getSnapshot().revision).toBe(1));

  const seen: boolean[] = [];
  const unsubscribe = mirror.subscribe(() => {
    seen.push(Boolean(mirror.getSnapshot().transitioning));
  });

  const base: NativeNavigationSnapshot = {
    session: mirror.session,
    revision: 2,
    tab: "chat",
    activePageId: "search-1",
    stack: [
      { id: mirror.getSnapshot().page, url: "/chat" },
      { id: "search-1", url: "/chat/search" },
    ],
    keptPageIds: [mirror.getSnapshot().page, "search-1"],
    canBack: true,
    tabBarHeight: 0,
    transitioning: true,
  };

  mirror.applySnapshot(base);
  expect(mirror.getSnapshot().transitioning).toBe(true);

  mirror.applySnapshot({ ...base, transitioning: false });
  expect(mirror.getSnapshot().transitioning).toBe(false);
  expect(seen).toEqual([true, false]);

  unsubscribe();
  cleanup();
});
