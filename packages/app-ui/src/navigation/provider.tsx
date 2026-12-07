import { getOptionalPlatform } from "@/platform";
import { useNativeNavigation } from "./native";
import { NativeNavigationMirror } from "./native-mirror";
import { ViewMemoryProvider } from "./view-memory";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Router, createPath, type Location, type To } from "react-router-dom";
import { connectAddress } from "./address";
import type { NavigationLaunch } from "./launch";
import { NavigationStore, type NavigationBacking } from "./store";
import { readLayoutClass } from "./layout";
import type { MainTab } from "./history";

/** Panes push onto the page stack only in compact layout, where each pane fills
 *  the screen and Back pops it. In regular layout a side panel opens beside the
 *  channel, so replacing in place preserves the active `pageId` / native slot
 *  and avoids tearing down and recreating the channel's native overlays. */
export function shouldReplaceNavigation(
  options: { replace?: boolean; pane?: boolean } | undefined,
  compact: boolean,
): boolean {
  return Boolean(options?.replace) && !(Boolean(options?.pane) && compact);
}

function isCompactViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return readLayoutClass() === "compact";
}

export type Driver = {
  session: string;
  go: (url: string, options?: { replace?: boolean; pane?: boolean }) => void;
  /** Whether Back left the page; a leave guard can hold it. */
  back: () => boolean;
  selectTab: (tab: MainTab) => void;
  openSection: (tab: MainTab, root?: string) => void;
  tab: MainTab;
  canBack: boolean;
  /** The page on screen, the one Back returns to, the active Tab's stack, and
   * every page kept mounted across Tabs. See `PageStack`. */
  page: string;
  backPage: string | null;
  stack?: readonly string[];
  keptPages: readonly string[];
  registerLeaveGuard: (guard: () => boolean) => () => void;
};
export const NavigationContext = createContext<Driver | null>(null);

/** The driver and location in effect, read when an action runs. Its identity
 * never changes, so a consumer that only acts on navigation (a message row's
 * avatar, a mention) does not render again on every navigation. */
export type NavigationReader = () => { driver: Driver; location: Location };
export const NavigationReaderContext = createContext<NavigationReader | null>(null);

export function useNavigationReaderValue(driver: Driver, location: Location): NavigationReader {
  const current = useRef({ driver, location });
  current.current = { driver, location };
  return useCallback(() => current.current, []);
}

export function useNavigationReader(): NavigationReader {
  const reader = useContext(NavigationReaderContext);
  if (!reader) throw new Error("NavigationProvider required");
  return reader;
}

export function NavigationProvider({
  children,
  launch,
  dark = false,
}: {
  children: ReactNode;
  launch: NavigationLaunch;
  /** The theme is dark; native chrome follows it. */
  dark?: boolean;
}) {
  const [store] = useState<NavigationBacking>(() => {
    const native = getOptionalPlatform()?.navigation;
    return native?.ownsPageStack
      ? new NativeNavigationMirror(launch.initialUrl, native)
      : new NavigationStore(launch.initialUrl);
  });
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [guards] = useState(() => new Set<() => boolean>());
  const [guardListeners] = useState(() => new Set<() => void>());
  const allowed = useCallback(() => [...guards].every((guard) => guard()), [guards]);
  const subscribeGuards = useCallback(
    (listener: () => void) => {
      guardListeners.add(listener);
      return () => {
        guardListeners.delete(listener);
      };
    },
    [guardListeners],
  );
  useEffect(() => {
    launch.consume();
    store.activate();
    const disconnect = connectAddress(
      store,
      {
        read: () => window.location.hash.slice(1),
        replace: (url) => window.history.replaceState(null, "", `#${url}`),
        subscribe: (listener) => {
          window.addEventListener("hashchange", listener);
          return () => window.removeEventListener("hashchange", listener);
        },
      },
      allowed,
    );
    return () => {
      disconnect();
      store.dispose();
      window.history.replaceState(null, "", "#/chat");
    };
  }, [store, allowed, launch]);

  const run = useNativeNavigation(store, allowed, dark, subscribeGuards, snapshot);
  const registerLeaveGuard = useCallback(
    (guard: () => boolean) => {
      guards.add(guard);
      guardListeners.forEach((listener) => listener());
      return () => {
        guards.delete(guard);
        guardListeners.forEach((listener) => listener());
      };
    },
    [guards, guardListeners],
  );
  const value = useMemo<Driver>(
    () => ({
      session: store.session,
      go: (url, options) => {
        run(() =>
          store.go(url, { replace: shouldReplaceNavigation(options, isCompactViewport()) }),
        );
      },
      back: () => run(store.back),
      selectTab: (tab) => {
        run(() => store.selectTab(tab));
      },
      openSection: (tab, root) => {
        run(() => store.openSection(tab, root));
      },
      tab: snapshot.tab,
      canBack: snapshot.canBack,
      page: snapshot.page,
      backPage: snapshot.back?.page ?? null,
      stack: snapshot.stack,
      keptPages: snapshot.keptPages,
      registerLeaveGuard,
    }),
    [store, run, registerLeaveGuard, snapshot],
  );

  const navigator = useMemo(
    () => ({
      createHref: (to: To) => (typeof to === "string" ? to : createPath(to)),
      go: (delta: number) => {
        run(() => store.traverse(delta));
      },
      push: (to: To) => value.go(typeof to === "string" ? to : createPath(to)),
      replace: (to: To) =>
        value.go(typeof to === "string" ? to : createPath(to), { replace: true }),
    }),
    [value, run, store],
  );
  const reader = useNavigationReaderValue(value, snapshot.location);
  return (
    <NavigationContext.Provider value={value}>
      <NavigationReaderContext.Provider value={reader}>
        <Router location={snapshot.location} navigationType={snapshot.action} navigator={navigator}>
          <ViewMemoryProvider>{children}</ViewMemoryProvider>
        </Router>
      </NavigationReaderContext.Provider>
    </NavigationContext.Provider>
  );
}

export function useNavigationDriver(): Driver {
  const context = useContext(NavigationContext);
  if (!context) throw new Error("NavigationProvider required");
  return context;
}
