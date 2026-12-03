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
vi.mock("@/platform", () => ({ getPlatform: () => h.platform }));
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

it("re-syncs native navigation after StrictMode effect cleanup and replay", async () => {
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
  const syncPayloads: Array<{ session: string; visible: boolean; stack?: readonly string[] }> = [];
  h.platform = {
    navigation: {
      ownsPageStack: true,
      sync: vi.fn(
        async (payload: { session: string; visible: boolean; stack?: readonly string[] }) => {
          events.push("sync");
          syncPayloads.push(payload);
          return { tabBarHeight: 80 };
        },
      ),
      reset: vi.fn(async () => {
        events.push("reset");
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
    expect(events).toEqual(["sync"]);
  });

  // StrictMode unmounts effects (`store.dispose()` + `native.reset(session)`) and replays them in order.
  firstCleanup();
  expect(events).toEqual(["sync", "reset"]);

  const replayCleanup = mounted.setup();
  await vi.waitFor(() => {
    expect(events).toEqual(["sync", "reset", "sync"]);
  });
  expect(syncPayloads.at(-1)?.visible).toBe(true);
  expect(syncPayloads.at(-1)?.stack).toHaveLength(1);

  // `driver.go` does NOT fire `navigation.sync` prematurely inside `store.subscribe`
  // before child `<PageBarHost>` commits; it fires on `NavigationProvider`'s commit effect.
  mounted.driver.go("/chat/d/conv-1");
  expect(events).toEqual(["sync", "reset", "sync"]);
  h.cursor = 0;
  h.effects = [];
  NavigationProvider({ children: null, launch });
  events.push("child-pageBar-effect");
  const commitEffect = h.effects.at(-1)!;
  commitEffect();
  await vi.waitFor(() => {
    expect(events).toEqual(["sync", "reset", "sync", "child-pageBar-effect", "sync"]);
  });
  expect(syncPayloads.at(-1)?.visible).toBe(false);
  expect(syncPayloads.at(-1)?.stack).toHaveLength(2);

  replayCleanup();
  expect(events).toEqual(["sync", "reset", "sync", "child-pageBar-effect", "sync", "reset"]);
});
