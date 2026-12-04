import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  platform: {} as Record<string, unknown>,
  slots: null as unknown[] | null,
  cursor: 0,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (init: unknown) => {
    if (!h.slots) {
      return [typeof init === "function" ? init() : init, vi.fn()];
    }
    const index = h.cursor++;
    if (!(index in h.slots)) {
      h.slots[index] = typeof init === "function" ? init() : init;
    }
    return [h.slots[index], vi.fn()];
  },
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (fn: () => void | (() => void)) => h.effects.push(fn),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
vi.mock("./layout", () => ({ useCompactLayout: () => true }));
vi.mock("@/platform", () => ({
  getPlatform: () => h.platform,
  getOptionalPlatform: () => h.platform,
}));
import { NavigationLaunch } from "./launch";
import { NavigationProvider } from "./provider";

afterEach(() => {
  h.platform = {};
  h.slots = null;
  h.cursor = 0;
  vi.unstubAllGlobals();
});
function mountWindow(hash: string) {
  const location = { hash };
  vi.stubGlobal("window", {
    location,
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        location.hash = url;
      },
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  return location;
}
function render(launch: NavigationLaunch) {
  h.effects = [];
  const tree = NavigationProvider({ children: null, launch });
  const effects = [...h.effects];
  return {
    driver: tree.props.value,
    location: tree.props.children.props.children.props.location,
    setup: () => {
      const cleanups = effects.map((effect) => effect());
      return () => {
        for (const cleanup of cleanups) {
          if (typeof cleanup === "function") {
            cleanup();
          }
        }
      };
    },
  };
}
it("new authentication cannot read the previous domain's hash before its cleanup", () => {
  const address = mountWindow("#/chat/d/private-old?settings=private-old");
  const launch = new NavigationLaunch(address.hash.slice(1));
  const old = render(launch);
  const cleanupOld = old.setup()!;
  // The App-owned launch survives keyed domain replacement.
  const replacement = render(launch);
  cleanupOld();
  const cleanupNew = replacement.setup()!;
  expect(replacement.location.pathname).toBe("/chat");
  expect(address.hash).toBe("#/chat");
  cleanupNew();
});
it("logout then login starts at root even if the address changed while signed out", () => {
  const address = mountWindow("#/chat/d/old");
  const launch = new NavigationLaunch("/chat/d/old");
  render(launch).setup()!();
  address.hash = "#/chat/d/old?thread=old";
  const next = render(launch);
  const cleanup = next.setup()!;
  expect(next.location.pathname).toBe("/chat");
  expect(address.hash).toBe("#/chat");
  cleanup();
});
it("initial deep link survives StrictMode effect cleanup and replay", () => {
  const url = "/chat/d/initial?settings=initial&settingsPage=members";
  const address = mountWindow(`#${url}`);
  const first = render(new NavigationLaunch(url));
  const cleanup = first.setup()!;
  cleanup();
  expect(address.hash).toBe("#/chat");
  const cleanupReplay = first.setup()!;
  expect(address.hash).toBe(`#${url}`);
  expect(first.location.pathname + first.location.search).toBe(url);
  cleanupReplay();
});

it("profile setup and abandoned renders do not consume the first launch target", () => {
  const launch = new NavigationLaunch("/chat/d/first");
  mountWindow("#/chat/d/first");
  render(launch);
  const committed = render(launch);
  expect(committed.location.pathname).toBe("/chat/d/first");
  committed.setup()();
  expect(launch.initialUrl).toBe("/chat");
});

it("re-bootstraps native navigation after StrictMode effect cleanup and replay", async () => {
  mountWindow("#/chat");
  vi.stubGlobal("document", {
    documentElement: {
      style: {
        setProperty: vi.fn(),
        removeProperty: vi.fn(),
      },
    },
  });
  const events: string[] = [];
  let revision = 0;
  let rootPageId = "";
  const commands: Array<{ kind: string; session: string; url?: string; showsTabBar?: boolean }> =
    [];
  h.platform = {
    navigation: {
      ownsPageStack: true,
      command: vi.fn(
        async (payload: {
          kind: string;
          session: string;
          initialUrl?: string;
          initialPageId?: string;
          url?: string;
          showsTabBar?: boolean;
        }) => {
          events.push(payload.kind);
          commands.push(payload);
          if (payload.kind === "bootstrap") {
            rootPageId = payload.initialPageId ?? "root";
            revision = 1;
            return {
              session: payload.session,
              revision,
              tab: "chat",
              activePageId: rootPageId,
              stack: [{ id: rootPageId, url: payload.initialUrl ?? "/chat" }],
              keptPageIds: [rootPageId],
              canBack: false,
              tabBarHeight: 80,
            };
          }
          if (payload.kind === "push") {
            revision += 1;
            return {
              session: payload.session,
              revision,
              tab: "chat",
              activePageId: "detail-1",
              stack: [
                { id: rootPageId, url: "/chat" },
                { id: "detail-1", url: payload.url ?? "/chat/d/conv-1" },
              ],
              keptPageIds: [rootPageId, "detail-1"],
              canBack: true,
              tabBarHeight: 0,
            };
          }
          return {
            session: payload.session,
            revision,
            tab: "chat",
            activePageId: rootPageId,
            stack: [{ id: rootPageId, url: "/chat" }],
            keptPageIds: [rootPageId],
            canBack: false,
            tabBarHeight: 80,
          };
        },
      ),
      didCommitPage: vi.fn(async () => {}),
      badges: vi.fn(async () => {}),
      avatar: vi.fn(async () => {}),
      reset: vi.fn(async () => {
        events.push("reset");
        revision = 0;
      }),
      subscribe: vi.fn(async () => vi.fn()),
    },
  };

  h.slots = [];
  h.cursor = 0;
  const launch = new NavigationLaunch("/chat");
  const mounted = render(launch);
  const firstCleanup = mounted.setup();
  await vi.waitFor(() => {
    expect(events[0]).toBe("bootstrap");
  });

  // StrictMode unmounts effects (`store.dispose()` + `native.reset(session)`) and replays them in order.
  firstCleanup();
  expect(events.at(-1)).toBe("reset");

  const replayCleanup = mounted.setup();
  await vi.waitFor(() => {
    expect(events.filter((e) => e === "bootstrap")).toHaveLength(2);
  });

  // `driver.go` sends an explicit `push` command and updates from native's returned snapshot.
  mounted.driver.go("/chat/d/conv-1");
  await vi.waitFor(() => {
    expect(commands.at(-1)).toMatchObject({
      kind: "push",
      url: "/chat/d/conv-1",
      showsTabBar: false,
    });
  });

  h.cursor = 0;
  const afterPush = render(launch);
  expect(afterPush.location.pathname).toBe("/chat/d/conv-1");
  expect(afterPush.driver.stack).toHaveLength(2);

  replayCleanup();
  expect(events.at(-1)).toBe("reset");
});
