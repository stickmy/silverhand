/** Native iOS shell navigation stack, wide Titlebar, compact PageBar, and
 *  Web popover overlay cutout geometry. */

/** Native-owned single-stack navigation contract (Option C on iOS).
 *  Native `UINavigationController` owns the per-Tab page stacks, transitions,
 *  and monotonic `revision`; the shared UI sends explicit commands and mirrors
 *  the authoritative snapshot native returns or broadcasts. */
export type NavigationTab = "chat" | "activity" | "tasks" | "me";

export interface NativeNavigationEntry {
  id: string;
  url: string;
}

export interface NativeNavigationSnapshot {
  session: string;
  revision: number;
  tab: NavigationTab;
  activePageId: string;
  /** Active Tab's full stack (root .. top), authoritative from native. */
  stack: readonly NativeNavigationEntry[];
  /** All page IDs alive across all Tabs (for Web PageStack kept-page lifecycle). */
  keptPageIds: readonly string[];
  /** Whether the active Tab has a parent page to pop to (`stack.length > 1`). */
  canBack: boolean;
  /** Bottom tab bar height in the compact horizontal layout, or `0` otherwise. */
  tabBarHeight: number;
  /** True while native UIKit is animating a push/pop transition; cleared once
   *  the transition finishes so Web actions such as programmatic input focus
   *  wait until final geometry has settled. */
  transitioning?: boolean;
}

export type NativeNavigationCommand =
  | {
      kind: "bootstrap";
      session: string;
      initialUrl: string;
      initialPageId: string;
      tab: NavigationTab;
      showsTabBar: boolean;
      compact: boolean;
      leaveGuarded: boolean;
      blocked: boolean;
      modalVersion: number;
      dark: boolean;
    }
  | {
      kind: "push";
      session: string;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "replace";
      session: string;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "pop";
      session: string;
      count?: number;
      fallbackUrl?: string;
      fallbackShowsTabBar?: boolean;
    }
  | {
      kind: "selectTab";
      session: string;
      tab: NavigationTab;
      rootUrl: string;
      rootShowsTabBar: boolean;
    }
  | {
      kind: "openSection";
      session: string;
      tab: NavigationTab;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "external";
      session: string;
      tab?: NavigationTab;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "updateState";
      session: string;
      compact: boolean;
      leaveGuarded: boolean;
      blocked: boolean;
      modalVersion: number;
      dark: boolean;
      showsTabBar: boolean;
    };

export type NativeNavigationEvent =
  | {
      kind: "snapshot";
      snapshot: NativeNavigationSnapshot;
    }
  | {
      kind: "backBlocked";
      session: string;
      pageId: string;
    };
/**
 * Native bars render what the shared UI declares and report taps back as
 * events; every state, rule and string comes from the declaration.
 */
/** The window titlebar's controls; the shared UI owns their state. */
export interface TitlebarState {
  /** The browse sidebar toggle; null hides it. */
  sidebar: { shown: boolean; label: string } | null;
  /** A status label beside the toggle, such as an archived workspace's. */
  status: string | null;
  searchPlaceholder: string;
  /** The search shortcut's name in the keyboard shortcut list. */
  searchShortcut: string;
  /** The window frame behind the panes is dark, so the bars and status bar
   *  over it take the dark appearance. */
  dark: boolean;
  /** The page's own header buttons, where the bar carries them in place of
   *  the page (beside a vertical tab bar). */
  actions: PageBarItem[];
}
export type TitlebarSearchKey = "up" | "down" | "tab" | "backtab" | "enter" | "escape";
export type TitlebarEvent =
  | { kind: "toggleSidebar" }
  | { kind: "searchFocus" }
  /** Search was asked for where no native field shows; the page opens its own. */
  | { kind: "searchOpen" }
  | { kind: "searchQuery"; query: string }
  | { kind: "searchKey"; key: TitlebarSearchKey }
  | { kind: "action"; id: string };
/** A native window titlebar with a search field. Results stay in the shared UI. */
export interface TitlebarCapability {
  /** Shows the titlebar with this state; null removes it. */
  sync(state: TitlebarState | null): Promise<void>;
  /** Leaves the search field, clearing it when a search has completed. */
  endSearch(input: { clear: boolean }): Promise<void>;
  subscribe(handler: (event: TitlebarEvent) => void): Promise<() => void>;
}
/** A control the native page bar draws. `icon` is a semantic icon identifier resolved natively. */
export interface PageBarItem {
  id: string;
  label: string;
  /** Spoken in place of `label`, when they differ. */
  accessibilityLabel?: string;
  icon: string;
  selected?: boolean;
  /** Shows the unread dot. */
  dot?: boolean;
  /** The action destroys something; a menu marks it so. */
  destructive?: boolean;
  /** The page's main action, which a bar keeps out of its overflow menu. */
  primary?: boolean;
}
export interface PageBarTab extends PageBarItem {
  /** The menu item that closes the tab; null when it cannot close. */
  closeLabel: string | null;
}
/** The compact layout's page header, as the shared UI declares it. Fields
 * are semantic; the native bar decides how they look. iOS decodes each field
 * by name (`SilverhandClientPlugin.swift`), so one it does not read is
 * dropped without error. */
export interface PageBarState {
  title: string;
  subtitle?: string;
  /** What tapping the title does, as its accessibility hint; null when it is not a button. */
  titleAction: string | null;
  /** The identity a tappable title wears: a glyph (semantic icon identifier, drawn
   * as a template) or a picture (an image URL, drawn as it is). */
  titleIcon?: { glyph: string } | { image: string };
  /** The page paints its own backdrop under the bar, which shows through
   * in place of the system's edge fade. */
  backdrop?: boolean;
  /** A Tab's root page shows its title large, beside the bar's buttons at
   * the bar's own height. */
  largeTitle?: boolean;
  /** Back's label; null hides it. Back runs the shared navigation. */
  back: string | null;
  /** One glass capsule per group. */
  actions: PageBarItem[][];
  /** The button a horizontal bar gathers the actions behind, all but the
   * primary ones, opening them as a menu; a vertical bar, with room for them,
   * lays them out. */
  overflow?: { label: string; icon: string };
  /** View tabs under the bar; null shows none. */
  tabs: PageBarTab[] | null;
  /** The tab strip's add menu; null shows none. */
  addTabs: { label: string; items: PageBarItem[] } | null;
}
export type PageBarEvent =
  | { kind: "back"; pageKey?: string }
  | { kind: "title"; pageKey?: string }
  | { kind: "action"; id: string; pageKey?: string }
  | { kind: "tab"; id: string; pageKey?: string }
  | { kind: "closeTab"; id: string; pageKey?: string }
  | { kind: "moveTab"; id: string; to: number; pageKey?: string }
  | { kind: "addTab"; id: string; pageKey?: string };
/** A native navigation bar for the compact page header. The page owns state and behaviour. */
export interface PageBarCapability {
  /** Shows the bar for `pageKey` (or the active page when omitted); null removes it. */
  sync(state: PageBarState | null, pageKey?: string): Promise<void>;
  subscribe(handler: (event: PageBarEvent) => void): Promise<() => void>;
}

export interface OverlayCutout {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}
export interface NavigationCapability {
  /** True when native `UINavigationController` owns the page stack (Option C). */
  ownsPageStack?: boolean;
  badges(input: {
    session: string;
    chat?: boolean;
    activity?: boolean;
    tasks?: boolean;
  }): Promise<void>;
  /** Executes a navigation or chrome-state command on the native stack authority
   *  and resolves with the updated authoritative snapshot. */
  command(input: NativeNavigationCommand): Promise<NativeNavigationSnapshot | null>;
  /** Causal signal from Web confirming `pageId` at `revision` has painted in WebKit,
   *  releasing any pending Web snapshot handoff and binding scroll edge effects. */
  didCommitPage(input: { session: string; revision: number; pageId: string }): Promise<void>;
  /** The viewer's avatar for the Me tab, as base64 image bytes; absent clears it. */
  avatar(base64?: string): Promise<void>;
  /** Cuts out Web popover/dropdown rects from active native overlays so Web
   *  popovers appear over live native content instead of hiding it. */
  setOverlayCutouts?: (cutouts: OverlayCutout[]) => Promise<void>;
  reset(session: string): Promise<void>;
  subscribe(handler: (event: NativeNavigationEvent) => void): Promise<() => void>;
}

/**
 * Synchronous `WKWebView.evaluateJavaScript` callbacks invoked by iOS
 * `SilverhandSplitDividerCoordinator` during 60fps native split-divider drags
 * (where async Capacitor bridge events would lag behind the drag thumb).
 * Declared here alongside `NavigationCapability` so the entire JS↔Swift
 * boundary stays in `@silverhand/client`.
 */
export interface NativeSplitBridgeCallbacks {
  __silverhandSetNativePaneWidth?: (key: string, widthPx: number, done: boolean) => void;
  __silverhandSetNativeSidebarReserved?: (reservedPx: number, widthPx: number) => void;
  __silverhandSetNativeSidebarDragging?: (dragging: boolean) => void;
}
