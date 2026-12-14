import { getPlatform } from "@/platform";
import { useEffect, useRef, type RefObject } from "react";
import { usePageLive } from "@/navigation/page-stack";
import type { AppSection } from "@/components/layout/nav-rail";
import type { RouteState } from "@/router";
import { paneKey, type Pane, type Panes } from "@/navigation/panes";

/**
 * App-wide keyboard shortcuts. Deliberately a SMALL, fixed set —
 * not a remappable registry or command palette (out of scope per shiki):
 *
 *   • ⌘1–⌘5  — jump to a nav-rail section. Renderer-owned (a plain `window`
 *     keydown), NOT a native-menu accelerator: ⌘+digit is never a typing key,
 *     so it stays global even with an input focused, and no default macOS menu
 *     item claims ⌘1–5, so the renderer reliably receives it.
 *   • ⌘W     — contextual close: peel the top-most in-app panel, and only fall
 *     through to backgrounding the app (macOS Hide) when there is nothing left
 *     to peel. ⌘W is a native-menu accelerator (main is the single interception
 *     owner — a menu accelerator fires before any renderer keydown), so the
 *     renderer never listens for ⌘W directly. Instead main sends a per-keypress
 *     request and the renderer answers with the authoritative outcome below;
 *     main hides the app ONLY on `background-app`, fail-closed otherwise.
 *     See the responder hook + the main-side menu wiring.
 *   • ⌘[ / ⌘] (Alt+← / Alt+→) — step backward / forward through the desktop
 *     navigation history (plus mouse back/forward side buttons).
 *   • Tab / ⇧Tab, ⌃Tab / ⌃⇧Tab, ⌘⇧] / ⌘⇧[ — next / previous conversation tab,
 *     while the strip is on screen. Bare Tab yields to text fields and open
 *     dialogs / menus, where it still moves focus.
 */

// ── ⌘1–5 nav-rail sections ──────────────────────────────────────────────────

/** The five primary nav-rail sections, in rail order. `settings` is a bottom
 *  utility button and `me` is a compact-only tab, so neither binds a digit. */
export type NavShortcutSection = Exclude<AppSection, "settings" | "me">;

/** The nav-section subset of `useNav()` this feature drives. Structural so the
 *  hook doesn't couple to the full (large) nav API shape. */
export interface NavSectionApi {
  toChat: () => void;
  toActivity: () => void;
  toTasks: () => void;
  toMembers: (agentId?: string) => void;
  toComputers: () => void;
}

/** ⌘<digit> → section, keyed on `event.code` (physical digit row) so the
 *  binding is layout-stable. Order matches the nav rail top-to-bottom. */
export const NAV_SECTION_SHORTCUTS: ReadonlyArray<{
  digit: number;
  code: string;
  section: NavShortcutSection;
}> = [
  { digit: 1, code: "Digit1", section: "chat" },
  { digit: 2, code: "Digit2", section: "activity" },
  { digit: 3, code: "Digit3", section: "tasks" },
  { digit: 4, code: "Digit4", section: "members" },
  { digit: 5, code: "Digit5", section: "computers" },
];

/** Route a section to its nav call. Pure (no event / DOM) so the mapping is
 *  unit-testable without a keyboard harness. */
export function dispatchNavSection(nav: NavSectionApi, section: NavShortcutSection): void {
  switch (section) {
    case "chat":
      nav.toChat();
      return;
    case "activity":
      nav.toActivity();
      return;
    case "tasks":
      nav.toTasks();
      return;
    case "members":
      nav.toMembers();
      return;
    case "computers":
      nav.toComputers();
      return;
  }
}

/**
 * Global ⌘1–5 → nav-rail section switch. Ignores any combo mixing in
 * ctrl/alt/shift so it never hijacks another chord (mirrors the Cmd+\ handler).
 * `nav` is read through a ref so the always-current callbacks fire without the
 * listener re-subscribing every render.
 */
export function useNavSectionShortcuts(nav: NavSectionApi): void {
  const navRef = useRef(nav);
  navRef.current = nav;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      const match = NAV_SECTION_SHORTCUTS.find((s) => s.code === event.code);
      if (!match) return;
      event.preventDefault();
      dispatchNavSection(navRef.current, match.section);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}

// ── ⌘[ / ⌘] navigation history ───────────────────────────────────────────────

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    "";
  return (
    /mac|iphone|ipad|ipod/i.test(platform) || /macintosh|mac os x/i.test(navigator.userAgent ?? "")
  );
}

/**
 * Step backward (-1) or forward (1) through desktop navigation history:
 * ⌘[ / ⌘] on macOS and Alt+← / Alt+→ on non-Apple keyboards. Keyed on `code`
 * so bindings stay layout-stable and disjoint from ⌘⇧[ / ⌘⇧] tab cycling.
 * Never binds Option+← / Option+→ on Apple platforms where it belongs to
 * word-by-word text cursor / IME navigation.
 */
export function historyNavigationStep(
  event: {
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  },
  isApple: boolean = isApplePlatform(),
): -1 | 0 | 1 {
  if (event.ctrlKey || event.shiftKey) return 0;
  if (event.metaKey && !event.altKey) {
    if (event.code === "BracketLeft") return -1;
    if (event.code === "BracketRight") return 1;
  }
  if (!isApple && event.altKey && !event.metaKey) {
    if (event.code === "ArrowLeft") return -1;
    if (event.code === "ArrowRight") return 1;
  }
  return 0;
}

export interface HistoryNavApi {
  goBack: () => boolean;
  goForward: () => boolean;
}

/**
 * Global ⌘[ / ⌘] (Alt+← / Alt+→) and mouse back/forward side-button navigation
 * across the cross-tab visit history.
 */
export function useHistoryNavigationShortcuts(nav: HistoryNavApi): void {
  const navRef = useRef(nav);
  navRef.current = nav;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return;
      const step = historyNavigationStep(event);
      if (step === 0) return;
      event.preventDefault();
      if (step === -1) navRef.current.goBack();
      else navRef.current.goForward();
    };
    const handleMouseUp = (event: MouseEvent): void => {
      if (event.button === 3) {
        event.preventDefault();
        navRef.current.goBack();
      } else if (event.button === 4) {
        event.preventDefault();
        navRef.current.goForward();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, []);
}

// ── Conversation tab cycling ─────────────────────────────────────────────────

/**
 * Step through the conversation tab strip: bare Tab / ⇧Tab, plus ⌃Tab / ⌃⇧Tab
 * (browsers, editors) and ⌘⇧] / ⌘⇧[ (macOS tab convention). Returns the step,
 * or 0 when the key is not a tab-cycling chord. Keyed on `code` for the
 * brackets so the binding survives keyboard layouts. Pure for tests.
 */
export function tabCycleStep(event: {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): -1 | 0 | 1 {
  if (event.altKey) return 0;
  if (event.key === "Tab" && !event.metaKey) {
    return event.shiftKey ? -1 : 1;
  }
  if (event.metaKey && event.shiftKey && !event.ctrlKey) {
    if (event.code === "BracketRight") return 1;
    if (event.code === "BracketLeft") return -1;
  }
  return 0;
}

/** Where bare Tab must keep moving focus: form fields and any open dialog, menu
 *  or picker, whose own focus order is the control. The message composer is not
 *  one: focus rests there in a conversation, and its mention pick consumes Tab
 *  first (`defaultPrevented`). */
const BARE_TAB_EXEMPT =
  'input, textarea:not([data-composer-input]), select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

function bareTabExempt(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(BARE_TAB_EXEMPT) !== null;
}

/** `rootRef` is the pane hosting the strip: a section kept mounted behind another
 *  (display: none) has no boxes and must not take the key. */
export function useTabCycleShortcut(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  onStep: (step: -1 | 1) => void,
  /** Only the pane holding focus cycles; the primary pane also takes the chord
   *  while focus is nowhere in particular. */
  isPrimary: boolean,
): void {
  const live = usePageLive();
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  useEffect(() => {
    if (!enabled || !live) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      // A handler that already used the key (the composer's mention pick) wins.
      if (event.isComposing || event.defaultPrevented) return;
      const step = tabCycleStep(event);
      if (step === 0) return;
      if (event.key === "Tab" && !event.ctrlKey && bareTabExempt(event.target)) return;
      const root = rootRef.current;
      if (!root || root.getClientRects().length === 0) return;
      const active = document.activeElement;
      const inThisPane = active instanceof Node && root.contains(active);
      const focusOutside = !active || active === document.body;
      if (!inThisPane && !(isPrimary && focusOutside)) return;
      event.preventDefault();
      stepRef.current(step);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [rootRef, enabled, live, isPrimary]);
}

// ── ⌘W contextual close ──────────────────────────────────────────────────────

/**
 * The renderer's authoritative answer to a single ⌘W keypress. Wire contract
 * with the main process (mirror this union in `preload/api.d.ts`):
 *   • `closed-panel`   — the renderer peeled one in-app panel. Main does
 *                        nothing (the close already happened here).
 *   • `background-app` — nothing left to peel; main hides the app (macOS Hide)
 *                        it captured when the keypress fired. The window is
 *                        never destroyed — the session survives and ⌘Tab / the
 *                        dock bring it straight back.
 */
export type ContextualCloseOutcome = "closed-panel" | "background-app";

/** Which surface to peel this press, or none. */
type CloseTarget = { pane: Pane } | "activity-channel" | null;

/** The authoritative slice of state the ⌘W ladder reads at keypress time. */
export interface ContextualCloseState {
  /** The open panes in display order. */
  panes: Panes;
  /** Task detail is showing as a pane (`?task`), not the modal; the modal is a
   *  Radix Dialog that owns its own dismissal. */
  taskPaneOpen: boolean;
  /** A channel drilled into from the Activity list (`/activity/.../c/:id`) — a
   *  closeable detail that ⌘W (once every pane is closed) pops back to the
   *  full-screen Activity list. The Chat section's main channel is NOT a peel
   *  target, so callers set this only for the Activity section. */
  activityChannelOpen: boolean;
}

export interface ContextualCloseResolution {
  outcome: ContextualCloseOutcome;
  target: CloseTarget;
}

/**
 * The ⌘W ladder — one pane closed per press, the last one first. Pure so the
 * order is unit-testable without IPC/DOM. Below the panes, an Activity channel
 * detail pops back to the Activity list; with nothing left, ⌘W backgrounds the
 * app. The route's own conversation is never a target.
 */
export function resolveContextualClose(state: ContextualCloseState): ContextualCloseResolution {
  const pane = state.panes.findLast((p) => p.kind !== "task" || state.taskPaneOpen);
  if (pane) {
    return { outcome: "closed-panel", target: { pane } };
  }
  if (state.activityChannelOpen) {
    return { outcome: "closed-panel", target: "activity-channel" };
  }
  return { outcome: "background-app", target: null };
}

/** The close half of `useNav()` this feature drives. Structural, as above. */
export interface ContextualCloseNav {
  closePane: (key: string) => void;
  /** Clear `?task`, guarded while the task is being edited. */
  closeTask: () => void;
  /** Pop an Activity channel detail back to the full-screen Activity list. */
  toActivity: () => void;
}

type ContextualCloseRoute = Pick<RouteState, "section" | "channelId" | "panes">;

/**
 * Answer main's per-keypress ⌘W request with the authoritative outcome, peeling
 * the top-most panel in-place when the ladder says so. Route + nav are read
 * through a ref so every request resolves against the LATEST state (never a
 * stale closure) — this is the "authoritative per keypress" half of the
 * single-owner contract. No-ops safely until the main-side bridge exists
 * (`onContextualClose` absent), so the renderer can land ahead of main wiring.
 */
export function useContextualCloseResponder(
  route: ContextualCloseRoute,
  nav: ContextualCloseNav,
  /** Whether `?task` is currently showing as the side PANE (not the modal). The
   *  pane-vs-modal split reads task-pane state that isn't in `route`, so the caller
   *  resolves it and passes the result — only the pane is a ⌘W peel target. */
  taskPaneOpen: boolean,
): void {
  const stateRef = useRef({ route, nav, taskPaneOpen });
  stateRef.current = { route, nav, taskPaneOpen };
  useEffect(() => {
    const api = getPlatform().shell;
    if (!api?.onContextualClose || !api.respondContextualClose) return;
    return api.onContextualClose((reqId) => {
      const { route, nav, taskPaneOpen } = stateRef.current;
      const { outcome, target } = resolveContextualClose({
        panes: route.panes,
        taskPaneOpen,
        // Only the Activity section's drilled-in channel is a peel target; the
        // Chat section's main channel is not (⌘W backgrounds the app there).
        activityChannelOpen: route.section === "activity" && route.channelId != null,
      });
      if (target === "activity-channel") {
        // Base-view drill-in: navigate back to the list, NOT a pane close —
        // this is the one rung that changes the path.
        nav.toActivity();
      } else if (target?.pane.kind === "task") {
        nav.closeTask();
      } else if (target) {
        nav.closePane(paneKey(target.pane));
      }
      api.respondContextualClose(reqId, outcome);
    });
  }, []);
}
