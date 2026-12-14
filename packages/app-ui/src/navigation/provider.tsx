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
import { useCompactLayout } from "./layout";
import type { MainTab } from "./history";

/**
 * Decides whether a `go(url, options)` transition replaces the current history
 * entry in place.
 *
 * - Non-pane routes honor `options.replace` directly.
 * - Pane routes (`pane: true`) push onto history on Desktop/Web (so Back steps
 *   through opened panes) and on compact iOS (where each pane fills the screen
 *   on the native `UINavigationController` stack).
 * - Only on native-stack hosts in regular layout (iPad / unfolded Duo), where
 *   side panes open beside the channel, do pane routes replace in place so the
 *   active `pageId` / native slot and channel overlays stay intact.
 */
export function shouldReplaceNavigation(
  options: { replace?: boolean; pane?: boolean } | undefined,
  context: { compact: boolean; ownsNativePageStack: boolean },
): boolean {
  if (!options?.replace) {
    return false;
  }
  if (!options.pane) {
    return true;
  }
  return context.ownsNativePageStack && !context.compact;
}

export type Driver = {
  session: string;
  go: (url: string, options?: { replace?: boolean; pane?: boolean }) => void;
  /** Whether Back left the page; a leave guard can hold it. */
  back: () => boolean;
  /** Cross-tab linear visit history (desktop Back / Forward buttons & shortcuts). */
  goBack: () => boolean;
  goForward: () => boolean;
  selectTab: (tab: MainTab) => void;
  openSection: (tab: MainTab, root?: string) => void;
  tab: MainTab;
  canBack: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** The page on screen, the one Back returns to, the active Tab's stack, and
   * every page kept mounted across Tabs. See `PageStack`. */
  page: string;
  backPage: string | null;
  stack?: readonly string[];
  keptPages: readonly string[];
  transitioning?: boolean;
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
  const [{ store, ownsNativePageStack }] = useState<{
    store: NavigationBacking;
    ownsNativePageStack: boolean;
  }>(() => {
    const native = getOptionalPlatform()?.navigation;
    const owns = Boolean(native?.ownsPageStack);
    return {
      ownsNativePageStack: owns,
      store:
        owns && native
          ? new NativeNavigationMirror(launch.initialUrl, native)
          : new NavigationStore(launch.initialUrl),
    };
  });
  const compact = useCompactLayout();
  const compactRef = useRef(compact);
  compactRef.current = compact;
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
          store.go(url, {
            replace: shouldReplaceNavigation(options, {
              compact: compactRef.current,
              ownsNativePageStack,
            }),
          }),
        );
      },
      back: () => run(store.back),
      goBack: () => run(store.goBack),
      goForward: () => run(store.goForward),
      selectTab: (tab) => {
        run(() => store.selectTab(tab));
      },
      openSection: (tab, root) => {
        run(() => store.openSection(tab, root));
      },
      tab: snapshot.tab,
      canBack: snapshot.canBack,
      canGoBack: snapshot.canGoBack,
      canGoForward: snapshot.canGoForward,
      page: snapshot.page,
      backPage: snapshot.back?.page ?? null,
      stack: snapshot.stack,
      keptPages: snapshot.keptPages,
      transitioning: Boolean(snapshot.transitioning),
      registerLeaveGuard,
    }),
    [store, ownsNativePageStack, run, registerLeaveGuard, snapshot],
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
