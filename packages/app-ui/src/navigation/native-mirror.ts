import { Action, parsePath, type Location } from "@remix-run/router";
import type {
  NativeNavigationCommand,
  NativeNavigationSnapshot,
  NavigationCapability,
} from "@silverhand/client";
import { mainTab, parentUrl, type MainTab } from "./history";
import { showsTabBar } from "./presentation";
import type { NavigationBacking, NavigationSnapshot } from "./store";

export interface NativeChromeState {
  compact: boolean;
  leaveGuarded: boolean;
  blocked: boolean;
  modalVersion: number;
  dark: boolean;
}

function locationFromUrl(url: string, key: string): Location {
  const parsed = parsePath(url);
  return {
    pathname: parsed.pathname ?? "/chat",
    search: parsed.search ?? "",
    hash: parsed.hash ?? "",
    state: null,
    key,
  };
}

function urlOf(location: Location): string {
  return location.pathname + location.search;
}

function showsTabBarForUrl(url: string): boolean {
  const parsed = parsePath(url);
  return showsTabBar(parsed.pathname ?? "/chat", parsed.search ?? "");
}

function applyTabBarHeightCss(height: number): void {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.style.setProperty("--native-tab-bar-height", `${height}px`);
}

/**
 * Option C navigation mirror for platforms where native `UINavigationController`
 * owns the per-Tab page stacks (`platform.navigation.ownsPageStack === true`).
 *
 * Holds zero local `MemoryHistory`: every navigation intent dispatches an
 * explicit `NativeNavigationCommand` and React renders strictly from native's
 * authoritative `NativeNavigationSnapshot` (ordered by monotonic `revision`).
 */
export class NativeNavigationMirror implements NavigationBacking {
  readonly session = crypto.randomUUID();

  get active(): boolean {
    return !this.disposed;
  }

  private readonly initialUrl: string;
  private readonly initialPageId = crypto.randomUUID();
  private readonly navigation: NavigationCapability;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private bootstrapped = false;
  private pendingCommands: NativeNavigationCommand[] = [];
  private snapshot: NavigationSnapshot;

  constructor(url: string, navigation: NavigationCapability) {
    this.initialUrl = url;
    this.navigation = navigation;
    const initialTab = mainTab(url) ?? "chat";
    this.snapshot = {
      tab: initialTab,
      location: locationFromUrl(url, this.initialPageId),
      action: Action.Pop,
      revision: 0,
      page: this.initialPageId,
      stack: [this.initialPageId],
      keptPages: [this.initialPageId],
      back: undefined,
      canBack: parentUrl(url) !== null,
      canGoBack: false,
      canGoForward: false,
      transitioning: false,
    };
  }

  getSnapshot = (): NavigationSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  bootstrap(chrome: NativeChromeState): void {
    if (this.disposed) {
      return;
    }
    const alreadyBootstrapped = this.bootstrapped;
    this.bootstrapped = true;
    if (!alreadyBootstrapped) {
      this.send({
        kind: "bootstrap",
        session: this.session,
        initialUrl: this.initialUrl,
        initialPageId: this.initialPageId,
        tab: this.snapshot.tab,
        showsTabBar: showsTabBarForUrl(this.initialUrl),
        ...chrome,
      });
      if (this.pendingCommands.length > 0) {
        const queued = this.pendingCommands;
        this.pendingCommands = [];
        for (const command of queued) {
          this.send(command);
        }
      }
      return;
    }
    this.updateState(chrome);
  }

  updateState(chrome: NativeChromeState): void {
    if (this.disposed || !this.bootstrapped) {
      return;
    }
    const currentUrl = urlOf(this.snapshot.location);
    this.send({
      kind: "updateState",
      session: this.session,
      ...chrome,
      showsTabBar: showsTabBarForUrl(currentUrl),
    });
  }

  applySnapshot(next: NativeNavigationSnapshot): void {
    if (this.disposed || next.session !== this.session) {
      return;
    }
    applyTabBarHeightCss(next.tabBarHeight);
    if (next.revision < this.snapshot.revision) {
      return;
    }
    const activeEntry = next.stack[next.stack.length - 1];
    const activeUrl = activeEntry?.url ?? this.initialUrl;
    const activePageId = next.activePageId || activeEntry?.id || this.snapshot.page;
    const previousUrl = urlOf(this.snapshot.location);
    const nextTransitioning = Boolean(next.transitioning);
    if (
      next.revision === this.snapshot.revision &&
      next.tab === this.snapshot.tab &&
      activePageId === this.snapshot.page &&
      activeUrl === previousUrl &&
      nextTransitioning === Boolean(this.snapshot.transitioning)
    ) {
      return;
    }

    let action: Action = Action.Pop;
    if (next.tab !== this.snapshot.tab) {
      action = Action.Pop;
    } else if (next.stack.length > this.snapshot.stack.length) {
      action = Action.Push;
    } else if (next.stack.length < this.snapshot.stack.length) {
      action = Action.Pop;
    } else if (activePageId === this.snapshot.page && activeUrl !== previousUrl) {
      action = Action.Replace;
    }

    const parentEntry = next.stack.length >= 2 ? next.stack[next.stack.length - 2] : undefined;
    const location =
      activeUrl === previousUrl && activePageId === this.snapshot.page
        ? this.snapshot.location
        : locationFromUrl(activeUrl, activePageId);

    this.snapshot = {
      tab: next.tab,
      location,
      action,
      revision: next.revision,
      page: activePageId,
      stack: next.stack.map((entry) => entry.id),
      keptPages: next.keptPageIds,
      back: parentEntry
        ? { key: parentEntry.id, url: parentEntry.url, page: parentEntry.id }
        : undefined,
      canBack: next.canBack || parentUrl(activeUrl) !== null,
      canGoBack: false,
      canGoForward: false,
      transitioning: nextTransitioning,
    };
    this.listeners.forEach((listener) => listener());
  }

  go = (url: string, options?: { replace?: boolean }): void => {
    if (this.disposed) {
      return;
    }
    if (
      this.bootstrapped &&
      this.pendingCommands.length === 0 &&
      url === urlOf(this.snapshot.location)
    ) {
      return;
    }
    this.enqueue({
      kind: options?.replace ? "replace" : "push",
      session: this.session,
      url,
      showsTabBar: showsTabBarForUrl(url),
    });
  };

  back = (): boolean => {
    if (this.disposed) {
      return false;
    }
    const currentUrl = urlOf(this.snapshot.location);
    const fallback = parentUrl(currentUrl);
    if (!this.snapshot.canBack && !fallback) {
      return false;
    }
    this.enqueue({
      kind: "pop",
      session: this.session,
      count: 1,
      fallbackUrl: fallback ?? undefined,
      fallbackShowsTabBar: fallback ? showsTabBarForUrl(fallback) : true,
    });
    return true;
  };

  goBack = (): boolean => false;
  goForward = (): boolean => false;

  traverse = (delta: number): void => {
    if (this.disposed || delta >= 0) {
      return;
    }
    const currentUrl = urlOf(this.snapshot.location);
    const fallback = parentUrl(currentUrl);
    this.enqueue({
      kind: "pop",
      session: this.session,
      count: Math.max(1, Math.abs(delta)),
      fallbackUrl: fallback ?? undefined,
      fallbackShowsTabBar: fallback ? showsTabBarForUrl(fallback) : true,
    });
  };

  selectTab = (tab: MainTab): void => {
    if (this.disposed) {
      return;
    }
    const rootUrl = `/${tab}`;
    this.enqueue({
      kind: "selectTab",
      session: this.session,
      tab,
      rootUrl,
      rootShowsTabBar: showsTabBarForUrl(rootUrl),
    });
  };

  openSection = (tab: MainTab, root = `/${tab}`): void => {
    if (this.disposed) {
      return;
    }
    this.enqueue({
      kind: "openSection",
      session: this.session,
      tab,
      url: root,
      showsTabBar: showsTabBarForUrl(root),
    });
  };

  external = (url: string): void => {
    if (this.disposed) {
      return;
    }
    this.enqueue({
      kind: "external",
      session: this.session,
      tab: mainTab(url) ?? undefined,
      url,
      showsTabBar: showsTabBarForUrl(url),
    });
  };

  activate = (): void => {
    this.disposed = false;
  };

  dispose = (): void => {
    this.disposed = true;
    this.bootstrapped = false;
    this.pendingCommands = [];
    this.snapshot = { ...this.snapshot, revision: 0 };
    this.listeners.clear();
  };

  private enqueue(command: NativeNavigationCommand): void {
    if (!this.bootstrapped) {
      this.pendingCommands.push(command);
      return;
    }
    this.send(command);
  }

  private send(command: NativeNavigationCommand): void {
    void this.navigation
      .command(command)
      .then((snapshot) => {
        if (snapshot) {
          this.applySnapshot(snapshot);
        }
      })
      .catch(() => {});
  }
}
