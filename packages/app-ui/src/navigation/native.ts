import { modalScope } from "@/lib/modal-scope";
import { useCallback, useEffect, useRef } from "react";
import { getPlatform } from "@/platform";
import { useCompactLayout } from "./layout";
import { showsTabBar } from "./presentation";
import type { NavigationStore } from "./store";
import { MAIN_TABS, type MainTab } from "./history";

const syncedPageListeners = new Set<(page: string) => void>();

export function onNativeSyncedPage(listener: (page: string) => void): () => void {
  syncedPageListeners.add(listener);
  return () => {
    syncedPageListeners.delete(listener);
  };
}

/**
 * Native presentation follows history; it never holds navigation state of its
 * own. Each change sends the entry and active Tab stack on screen, and native
 * reconciles its tab bar and `UINavigationController` stack with it.
 */
export function useNativeNavigation(
  store: NavigationStore,
  allowed: () => boolean,
  dark: boolean,
  subscribeGuards?: (listener: () => void) => () => void,
  syncOnStoreChange = true,
  committedRevision?: number,
) {
  const native = getPlatform().navigation;
  const compact = useCompactLayout();
  const latestRef = useRef({
    allowed,
    compact,
    dark,
  });
  latestRef.current = {
    allowed,
    compact,
    dark,
  };

  const run = useCallback(
    (commit: () => void, nativeIntent = false) => {
      if (nativeIntent && modalScope.blocked) {
        return false;
      }
      if (!store.active || !latestRef.current.allowed()) {
        return false;
      }
      const before = store.getSnapshot();
      commit();
      return store.getSnapshot() !== before;
    },
    [store],
  );

  const sync = useCallback(
    async (isAlive?: () => boolean) => {
      if (!native) {
        return;
      }
      const { location, tab, page, stack } = store.getSnapshot();
      const { allowed: isAllowed, compact: isCompact, dark: isDark } = latestRef.current;
      const result = await native
        .sync({
          session: store.session,
          key: location.key,
          page,
          stack,
          compact: isCompact,
          leaveGuarded: !isAllowed(),
          tab,
          blocked: modalScope.blocked,
          modalVersion: modalScope.version,
          visible: isCompact && showsTabBar(location.pathname, location.search),
          dark: isDark,
        })
        .catch(() => null);
      if ((isAlive ? isAlive() : store.active) && result) {
        document.documentElement.style.setProperty(
          "--native-tab-bar-height",
          `${result.tabBarHeight}px`,
        );
        syncedPageListeners.forEach((listener) => {
          listener(page);
        });
      }
    },
    [store, native],
  );

  useEffect(() => {
    if (!native) {
      return;
    }
    let alive = true;
    const checkAlive = () => alive;
    const syncIfAlive = () => {
      if (alive) {
        void sync(checkAlive);
      }
    };
    const offModal = modalScope.subscribe(syncIfAlive);
    const offGuards = subscribeGuards?.(syncIfAlive);
    // When driven by `NavigationProvider` (`syncOnStoreChange === false`),
    // route changes sync from the commit `useEffect` below AFTER child
    // `<PageBarHost>` / `<NativeMessageStream>` effects have already flushed
    // their bar and overlay declarations for the new page.
    const off = syncOnStoreChange ? store.subscribe(syncIfAlive) : () => {};
    const listening = native.subscribe((intent) => {
      if (!alive || intent.session !== store.session) {
        return;
      }
      let accepted = false;
      if (intent.modalVersion === modalScope.version) {
        if (intent.kind === "tab" && MAIN_TABS.includes(intent.target as MainTab)) {
          accepted = run(() => store.selectTab(intent.target as MainTab), true);
        } else if (intent.kind === "popTo" && intent.target) {
          accepted = run(() => store.popTo(intent.target), true);
        }
      }
      // Native has already moved its selection or popped its stack; a refused
      // intent changes no history, so sync puts native's state back.
      if (!accepted) {
        syncIfAlive();
      }
    });
    return () => {
      alive = false;
      off();
      offGuards?.();
      offModal();
      void listening.then((remove) => {
        remove();
      });
      void native.reset(store.session);
      document.documentElement.style.removeProperty("--native-tab-bar-height");
    };
  }, [store, native, run, sync, subscribeGuards, syncOnStoreChange]);

  useEffect(() => {
    if (!native) {
      return;
    }
    let alive = true;
    void sync(() => alive);
    return () => {
      alive = false;
    };
  }, [native, sync, compact, dark, committedRevision]);

  return run;
}
