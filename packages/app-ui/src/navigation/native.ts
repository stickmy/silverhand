import { modalScope } from "@/lib/modal-scope";
import { useCallback, useEffect, useRef } from "react";
import { getOptionalPlatform } from "@/platform";
import { useCompactLayout } from "./layout";
import { NativeNavigationMirror, type NativeChromeState } from "./native-mirror";
import type { NavigationBacking, NavigationSnapshot } from "./store";

/**
 * Bridges React navigation with native iOS's Option C navigation controller.
 *
 * When `store` is a `NativeNavigationMirror` (`platform.navigation.ownsPageStack`),
 * native owns the per-Tab page stacks and broadcasts authoritative snapshots;
 * this hook synchronizes chrome/guard state, forwards native-pushed snapshots
 * and `backBlocked` notices, and confirms painted revisions causally via
 * `didCommitPage` after two animation frames (zero wall-clock timers).
 *
 * On Web/Desktop (`NavigationStore`), this hook simply enforces leave guards
 * around local history mutations with zero bridge overhead.
 */
export function useNativeNavigation(
  store: NavigationBacking,
  allowed: () => boolean,
  dark: boolean,
  subscribeGuards?: (listener: () => void) => () => void,
  snapshot?: NavigationSnapshot,
) {
  const native = getOptionalPlatform()?.navigation;
  const mirror = store instanceof NativeNavigationMirror ? store : null;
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

  const readChromeState = useCallback((): NativeChromeState => {
    const { allowed: isAllowed, compact: isCompact, dark: isDark } = latestRef.current;
    return {
      compact: isCompact,
      leaveGuarded: !isAllowed(),
      blocked: modalScope.blocked,
      modalVersion: modalScope.version,
      dark: isDark,
    };
  }, []);

  const run = useCallback(
    (commit: () => boolean | void) => {
      if (!store.active || !latestRef.current.allowed()) {
        return false;
      }
      if (mirror) {
        const result = commit();
        return result !== false;
      }
      const before = store.getSnapshot();
      const result = commit();
      if (typeof result === "boolean") {
        return result;
      }
      return store.getSnapshot() !== before;
    },
    [store, mirror],
  );

  useEffect(() => {
    if (!native || !mirror) {
      return;
    }
    let alive = true;
    const syncChrome = () => {
      if (alive) {
        mirror.updateState(readChromeState());
      }
    };

    mirror.bootstrap(readChromeState());

    const offModal = modalScope.subscribe(syncChrome);
    const offGuards = subscribeGuards?.(syncChrome);
    const listening = native.subscribe((event) => {
      if (!alive) {
        return;
      }
      if (event.kind === "snapshot") {
        if (event.snapshot.session !== mirror.session) {
          return;
        }
        mirror.applySnapshot(event.snapshot);
        return;
      }
      if (event.kind === "backBlocked" && event.session === mirror.session) {
        latestRef.current.allowed();
      }
    });

    return () => {
      alive = false;
      offGuards?.();
      offModal();
      void listening.then((remove) => {
        remove();
      });
      void native.reset(mirror.session);
      document.documentElement.style.removeProperty("--native-tab-bar-height");
    };
  }, [mirror, native, readChromeState, subscribeGuards]);

  useEffect(() => {
    if (!native || !mirror) {
      return;
    }
    mirror.updateState(readChromeState());
  }, [mirror, native, readChromeState, compact, dark]);

  const revision = snapshot?.revision ?? store.getSnapshot().revision;
  const pageId = snapshot?.page ?? store.getSnapshot().page;

  useEffect(() => {
    if (!native || !mirror || revision <= 0) {
      return;
    }
    let cancelled = false;
    let secondFrame = 0;
    const confirmCommit = () => {
      if (cancelled) {
        return;
      }
      void native
        .didCommitPage({
          session: mirror.session,
          revision,
          pageId,
        })
        .catch(() => {});
    };

    if (typeof requestAnimationFrame !== "function") {
      confirmCommit();
      return () => {
        cancelled = true;
      };
    }

    const firstFrame = requestAnimationFrame(() => {
      if (cancelled) {
        return;
      }
      secondFrame = requestAnimationFrame(confirmCommit);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(firstFrame);
      if (secondFrame) {
        cancelAnimationFrame(secondFrame);
      }
    };
  }, [mirror, native, revision, pageId]);

  return run;
}
