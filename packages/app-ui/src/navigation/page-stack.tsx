import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  UNSAFE_LocationContext as LocationContext,
  useLocation,
  useNavigationType,
  type Location,
  type NavigationType,
} from "react-router-dom";
import { modalScope } from "@/lib/modal-scope";
import { useCompactLayout } from "./layout";
import { usePageBarSwipe } from "./page-bar";
import { showsTabBar } from "./presentation";
import {
  NavigationContext,
  NavigationReaderContext,
  useNavigationDriver,
  useNavigationReaderValue,
  type Driver,
} from "./provider";
import { useLocale } from "@/lib/i18n";

const PageLive = createContext(true);
const PageSettled = createContext(true);
const PageUnder = createContext(false);
const PageInstanceKey = createContext<string | null>(null);

/** Whether this subtree is the page on screen. A kept page stays mounted, so
 * its effects keep running: `PageStack` cuts off only its navigation, leave
 * guards and input (`inert`). An effect with an outside consequence — a read
 * mark, a bar claim, a window or document listener — must stop while this is
 * false. */
export function usePageLive(): boolean {
  return useContext(PageLive);
}

/** Whether this page is live on screen and not currently moving in a push,
 * back, or edge-swipe transform. Useful for actions that read final screen
 * geometry (such as programmatic input focus on iOS WKWebView). */
export function usePageSettled(): boolean {
  return useContext(PageSettled);
}

/** True only while this kept page is directly beneath a top page being dragged
 * off by an interactive edge swipe on compact layouts. */
export function usePageUnder(): boolean {
  return useContext(PageUnder);
}

/** Stable mount-lifetime identity of the enclosing `PageStack` frame, or `null`
 * outside `PageStack`. */
export function usePageInstanceKey(): string | null {
  return useContext(PageInstanceKey);
}

/** Scopes a pane-level native overlay key (`streamKey` / `draftKey`) to its
 * enclosing `PageStack` frame so duplicate conversations on a navigation stack
 * (or across kept Tab stacks) own independent native UIKit views. */
export function scopePageOverlayKey(pageInstanceKey: string | null, paneKey: string): string {
  if (!pageInstanceKey || !paneKey) {
    return paneKey;
  }
  return `${pageInstanceKey}::${paneKey}`;
}

export function usePageOverlayKey(paneKey: string): string {
  return scopePageOverlayKey(usePageInstanceKey(), paneKey);
}

type Kept = { location: Location; element: ReactNode };
type Transition = { kind: "push" | "back"; top: string; under: string; from: number };

const DURATION = 380;
const EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
/** How far the page beneath sits to the left, as a share of its width. */
const PARALLAX = 0.3;
/** A touch starting this close to the left edge can begin Back. */
const EDGE = 24;

/**
 * Compact pages are pushed: the pages beneath stay mounted and hidden, so Back
 * reveals each as it was, with its scroll, images and state. Every Tab keeps
 * its stack the same way. History is the only state: a push slides the new
 * page in over the old, Back slides it off, and an edge swipe drives Back with
 * the finger. Animation moves pages by transform only, so no page lays out
 * again while it moves.
 *
 * A page off screen is inert and receives a driver that cannot navigate or
 * hold a leave guard. App-level logic runs once, outside, for the page on
 * screen; a kept page keeps the props it last had on screen.
 *
 * Regular width shows one page and keeps its instance across pushes. Moving
 * between widths keeps the instance on screen.
 */
export function PageStack({ children }: { children: ReactNode }) {
  const compact = useCompactLayout();
  const driver = useNavigationDriver();
  const { page, backPage, keptPages } = driver;
  const location = useLocation();
  const navigationType = useNavigationType();

  const kept = useRef(new Map<string, Kept>());
  const frames = useRef(new Map<string, HTMLDivElement>());
  const keys = useRef({ compact, regular: page, alias: new Map<string, string>() });
  const committedShown = useRef({ page, backPage });
  const runningTransition = useRef<(Transition & { id: number }) | null>(null);
  const runningMoves = useRef<Animation[]>([]);
  const nextTransitionId = useRef(0);
  const [, bumpTransition] = useState(0);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const progress = useRef(0);
  const cancelMoves = useRef<Animation[]>([]);
  const barSwipe = usePageBarSwipe();

  // The instance on screen keeps its React key when the width class changes.
  if (compact !== keys.current.compact) {
    if (compact) {
      keys.current.alias = new Map([[page, keys.current.regular]]);
    } else {
      keys.current.regular = keys.current.alias.get(page) ?? page;
      kept.current.clear();
    }
    keys.current.compact = compact;
  }

  // A push lands on a page whose parent was on screen; a back on the parent
  // of the page that was. Anything else (a Tab, a replace) shows at once.
  // Computed purely during render without `setState`, avoiding a synchronous
  // second render pass on the critical swipe-release path while remaining
  // idempotent under React StrictMode.
  const previousShown = committedShown.current;
  const moving: Transition | null =
    page !== previousShown.page
      ? deriveTransition({
          previous: previousShown,
          page,
          backPage,
          compact,
          keptPages: kept.current,
          fromShare: progress.current,
        })
      : runningTransition.current;

  const pages = kept.current;
  if (compact) {
    pages.set(page, { location, element: children });
    for (const id of unmountedPages(pages.keys(), { page, keptPages, leaving: moving?.top })) {
      pages.delete(id);
      keys.current.alias.delete(id);
    }
  }
  const entries: [string, Kept][] = compact
    ? [...pages]
    : [[keys.current.regular, { location, element: children }]];

  useLayoutEffect(() => {
    const previous = committedShown.current;
    if (page === previous.page) {
      if (backPage !== previous.backPage) {
        committedShown.current = { page, backPage };
      }
      return;
    }

    cancelAnimations(runningMoves);

    const nextMoving = deriveTransition({
      previous,
      page,
      backPage,
      compact,
      keptPages: kept.current,
      fromShare: progress.current,
    });

    committedShown.current = { page, backPage };
    progress.current = 0;

    if (!nextMoving) {
      clearTransform(frames.current.get(previous.page));
      clearTransform(frames.current.get(page));
      runningTransition.current = null;
      return;
    }

    const top = frames.current.get(nextMoving.top);
    const under = frames.current.get(nextMoving.under);
    if (!top || !under) {
      clearTransform(top);
      clearTransform(under);
      runningTransition.current = null;
      bumpTransition((n) => n + 1);
      return;
    }

    const id = ++nextTransitionId.current;
    runningTransition.current = { ...nextMoving, id };

    const enter = nextMoving.kind === "push";
    const from = enter ? 1 : nextMoving.from;
    const to = enter ? 0 : 1;
    const duration = scaledDuration(Math.abs(to - from));
    barSwipe?.transition(nextMoving.kind, enter ? 0 : nextMoving.from, duration);

    // Clear inline drag transforms in the same layout pass right as WAAPI
    // takes over, preventing any intermediate snapped frame.
    clearTransform(top);
    clearTransform(under);

    // The last frame holds until the commit that ends the transition, which
    // hides the page that left in the same paint.
    const options = { duration, easing: EASING, fill: "forwards" as const };
    const moves = [
      top.animate([{ transform: slide(from) }, { transform: slide(to) }], options),
      under.animate([{ transform: beneath(from) }, { transform: beneath(to) }], options),
    ];
    runningMoves.current = moves;
    void moves[0]!.finished.then(
      () => {
        if (runningTransition.current?.id === id) {
          runningTransition.current = null;
          runningMoves.current = [];
          bumpTransition((n) => n + 1);
        }
      },
      () => {},
    );
  }, [page, backPage, compact, barSwipe]);

  useLayoutEffect(() => {
    return () => {
      cancelAnimations(runningMoves);
    };
  }, []);

  // Back by edge swipe: the page follows the finger over the page beneath,
  // and Back runs once the finger lets go far or fast enough.
  const beginSwipe = useCallback(
    (event: React.TouchEvent) => {
      const touch = event.touches[0];
      const top = frames.current.get(page);
      const under = backPage ? frames.current.get(backPage) : undefined;
      if (
        !compact ||
        !touch ||
        event.touches.length > 1 ||
        touch.clientX > EDGE ||
        runningTransition.current ||
        modalScope.blocked ||
        !top ||
        !under
      ) {
        return;
      }

      const width = top.offsetWidth;
      const startX = touch.clientX;
      const startY = touch.clientY;
      let tracking: boolean | null = null;
      let last = { x: startX, t: performance.now() };
      let velocity = 0;

      const stopDragging = () => {
        draggingRef.current = false;
        setDragging(false);
      };

      const move = (e: TouchEvent) => {
        const currentTouch = e.touches[0];
        if (!currentTouch) {
          return;
        }
        const dx = currentTouch.clientX - startX;
        const dy = currentTouch.clientY - startY;
        if (tracking === null) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
            return;
          }
          tracking = dx > Math.abs(dy);
          if (!tracking) {
            end();
            return;
          }
          draggingRef.current = true;
          setDragging(true);
        }
        e.preventDefault();
        const now = performance.now();
        velocity = (currentTouch.clientX - last.x) / Math.max(1, now - last.t);
        last = { x: currentTouch.clientX, t: now };
        const share = clampShare(dx / width);
        progress.current = share;
        barSwipe?.swipeProgress(share);
        stageSwipeFrames(top, under, share);
      };

      const end = () => {
        window.removeEventListener("touchmove", move);
        window.removeEventListener("touchend", end);
        window.removeEventListener("touchcancel", end);
        if (!tracking) {
          return;
        }
        const share = progress.current;
        // A finger that stopped before letting go is not flicking.
        const flick = performance.now() - last.t < 100 && velocity > 0.3;
        const commit = share > 0.5 || (flick && share > 0.05);
        if (commit && driver.back()) {
          stopDragging();
          barSwipe?.swipeEnd(page);
          return;
        }
        progress.current = 0;
        barSwipe?.swipeEnd(null);
        finishCancelledSwipe(top, under, share, cancelMoves, stopDragging);
      };

      window.addEventListener("touchmove", move, { passive: false });
      window.addEventListener("touchend", end);
      window.addEventListener("touchcancel", end);
    },
    [compact, page, backPage, driver, barSwipe],
  );

  // Native overlays (such as MessageStreamView) cover WKWebView and intercept
  // left-edge touches; they drive PageStack through the same progress/commit
  // contract so web and native pages beneath track the finger in lockstep.
  useEffect(() => {
    if (!compact || !barSwipe) {
      return;
    }

    const stopDragging = () => {
      draggingRef.current = false;
      setDragging(false);
    };

    barSwipe.setSwipeHandler({
      onProgress: (share) => {
        const top = frames.current.get(page);
        const under = backPage ? frames.current.get(backPage) : undefined;
        if (runningTransition.current || modalScope.blocked || !top || !under) {
          return;
        }
        cancelAnimations(cancelMoves);
        const clamped = clampShare(share);
        progress.current = clamped;
        // Reveal and transform `under` synchronously on the DOM before React
        // commits `dragging`, avoiding a blank first swipe frame.
        stageSwipeFrames(top, under, clamped);
        if (!draggingRef.current) {
          draggingRef.current = true;
          setDragging(true);
        }
      },
      onEnd: (commit, share) => {
        const top = frames.current.get(page);
        const under = backPage ? frames.current.get(backPage) : undefined;
        const clamped = clampShare(share);
        cancelAnimations(cancelMoves);
        progress.current = clamped;

        // Keep `top` and `under` at `clamped` while `driver.back()` commits;
        // `useLayoutEffect` clears the inline transform in the same frame that
        // WAAPI starts, preventing a 1-frame snapback to x = 0.
        if (top && under && commit) {
          stageSwipeFrames(top, under, clamped);
        }

        if (commit && driver.back()) {
          stopDragging();
          barSwipe.swipeEnd(page);
          return;
        }

        progress.current = 0;
        if (commit) {
          // A leave guard declined Back after native thought it committed.
          barSwipe.swipeEnd(null);
        }
        finishCancelledSwipe(top, under, clamped, cancelMoves, stopDragging);
      },
    });

    return () => {
      cancelAnimations(cancelMoves);
      barSwipe.setSwipeHandler(null);
    };
  }, [compact, page, backPage, driver, barSwipe]);

  // One keyed list in both widths, so the page on screen keeps its instance
  // when the width class changes. Map order is creation order, so a kept page
  // never moves in the DOM; a moved node would lose its scroll position.
  const shownPair = moving ?? (dragging && backPage ? { top: page, under: backPage } : null);
  return (
    <div
      data-page-stack=""
      className={compact ? "relative flex min-w-0 flex-1 overflow-hidden" : "contents"}
      onTouchStart={compact ? beginSwipe : undefined}
    >
      {entries.map(([id, entry]) => {
        const instanceKey = compact ? (keys.current.alias.get(id) ?? id) : id;
        const live = !compact || id === page;
        const settled = live && !moving && !dragging;
        return (
          <PageFrame
            key={instanceKey}
            id={id}
            instanceKey={instanceKey}
            frames={frames.current}
            location={live ? location : entry.location}
            navigationType={live ? navigationType : ("POP" as NavigationType)}
            live={live}
            settled={settled}
            under={compact && dragging && id === shownPair?.under}
            shown={live || id === shownPair?.top || id === shownPair?.under}
            raised={id === shownPair?.top}
            stacked={compact}
          >
            {entry.element}
          </PageFrame>
        );
      })}
    </div>
  );
}

/** The mounted pages to unmount: every one but the page on screen, the
 * pages the store keeps (each Tab's stack), and a page still sliding off. */
export function unmountedPages(
  mounted: Iterable<string>,
  { page, keptPages, leaving }: { page: string; keptPages: readonly string[]; leaving?: string },
): string[] {
  return [...mounted].filter((id) => id !== page && id !== leaving && !keptPages.includes(id));
}

const clampShare = (value: number) => Math.min(1, Math.max(0, value));
const scaledDuration = (distanceShare: number) => DURATION * Math.max(0.3, distanceShare);
const slide = (share: number) => `translateX(${share * 100}%)`;
const beneath = (share: number) => `translateX(${(share - 1) * PARALLAX * 100}%)`;
const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function deriveTransition({
  previous,
  page,
  backPage,
  compact,
  keptPages,
  fromShare,
}: {
  previous: { page: string; backPage: string | null };
  page: string;
  backPage: string | null;
  compact: boolean;
  keptPages: ReadonlyMap<string, Kept>;
  fromShare: number;
}): Transition | null {
  const kind = backPage === previous.page ? "push" : previous.backPage === page ? "back" : null;
  if (!compact || !kind || !keptPages.has(previous.page) || reducedMotion()) {
    return null;
  }
  return {
    kind,
    top: kind === "push" ? page : previous.page,
    under: kind === "push" ? previous.page : page,
    from: kind === "back" ? fromShare : 0,
  };
}

function stageSwipeFrames(top: HTMLDivElement, under: HTMLDivElement, share: number): void {
  under.style.visibility = "visible";
  top.style.zIndex = "1";
  top.style.transform = slide(share);
  under.style.transform = beneath(share);
}

function clearTransform(element: HTMLDivElement | undefined): void {
  if (element) {
    element.style.transform = "";
  }
}

function cancelAnimations(animationsRef: { current: Animation[] }): void {
  for (const animation of animationsRef.current) {
    animation.cancel();
  }
  animationsRef.current = [];
}

function finishCancelledSwipe(
  top: HTMLDivElement | undefined,
  under: HTMLDivElement | undefined,
  share: number,
  cancelMoves: { current: Animation[] },
  onDone: () => void,
): void {
  clearTransform(top);
  clearTransform(under);
  if (top && under && !reducedMotion() && share > 0) {
    const options = { duration: scaledDuration(share), easing: EASING };
    const moves = [
      top.animate([{ transform: slide(share) }, { transform: slide(0) }], options),
      under.animate([{ transform: beneath(share) }, { transform: beneath(0) }], options),
    ];
    cancelMoves.current = moves;
    void moves[0]!.finished.then(
      () => {
        if (cancelMoves.current === moves) {
          cancelMoves.current = [];
          onDone();
        }
      },
      () => {},
    );
    return;
  }
  if (under) {
    under.style.visibility = "hidden";
  }
  if (top) {
    top.style.zIndex = "";
  }
  onDone();
}

const PageFrame = memo(function PageFrame({
  id,
  instanceKey,
  frames,
  location,
  navigationType,
  live,
  settled,
  under,
  shown,
  raised,
  stacked,
  children,
}: {
  id: string;
  instanceKey: string;
  frames: Map<string, HTMLDivElement>;
  location: Location;
  navigationType: NavigationType;
  live: boolean;
  settled: boolean;
  under: boolean;
  shown: boolean;
  raised: boolean;
  stacked: boolean;
  children: ReactNode;
}) {
  useLocale();
  const parent = useNavigationDriver();
  const node = useRef<HTMLDivElement | null>(null);
  const value = useMemo(() => ({ location, navigationType }), [location, navigationType]);
  const driver = useMemo<Driver>(() => (live ? parent : inert(parent)), [live, parent]);
  const reader = useNavigationReaderValue(driver, location);
  const ref = useCallback(
    (next: HTMLDivElement | null) => {
      node.current = next;
      if (next) frames.set(id, next);
      else frames.delete(id);
    },
    [frames, id],
  );

  useLayoutEffect(() => {
    node.current?.toggleAttribute("inert", !live);
  }, [live]);

  // Stacked pages fill the same box, so a kept page keeps its measured size
  // and scroll offset while hidden; `display: none` would drop both. A single
  // page adds no box, so the sheet's own row layout applies.
  return (
    <div
      ref={ref}
      data-page=""
      aria-hidden={live ? undefined : true}
      data-tab-bar={showsTabBar(location.pathname, location.search) ? "" : undefined}
      className={stacked ? "absolute inset-0 flex min-w-0 bg-bg-base" : "contents"}
      style={
        stacked
          ? {
              gap: "var(--pane-gap)",
              visibility: shown ? undefined : "hidden",
              zIndex: raised ? 1 : undefined,
            }
          : undefined
      }
    >
      <NavigationContext.Provider value={driver}>
        <NavigationReaderContext.Provider value={reader}>
          <PageLive.Provider value={live}>
            <PageSettled.Provider value={settled}>
              <PageUnder.Provider value={under}>
                <PageInstanceKey.Provider value={instanceKey}>
                  <LocationContext.Provider value={value}>{children}</LocationContext.Provider>
                </PageInstanceKey.Provider>
              </PageUnder.Provider>
            </PageSettled.Provider>
          </PageLive.Provider>
        </NavigationReaderContext.Provider>
      </NavigationContext.Provider>
    </div>
  );
});

/** A page off screen reads navigation state but cannot change it, and its
 * leave guards never hold a navigation back. */
function inert(driver: Driver): Driver {
  const none = () => false;
  return {
    ...driver,
    go: () => {},
    back: none,
    selectTab: () => {},
    openSection: () => {},
    registerLeaveGuard: () => () => {},
  };
}
