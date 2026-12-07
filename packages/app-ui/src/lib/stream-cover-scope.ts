import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { OverlayCutout } from "@silverhand/client";

const OVERLAY_CUTOUT_SELECTOR =
  '[data-popover-frame], [data-dropdown-frame], [data-radix-menu-content], .sidebar-peek[data-state="open"] > .sidebar-surface';

/**
 * Reference-counted scope for Web overlays that overlap the native iOS message
 * stream without being full modals (wide-screen search overlay, sidebar peek,
 * Radix popovers/dropdowns). Unlike `modalScope`, acquiring a stream cover does
 * not hide the native top bar or tab bar — it either asks native overlays to
 * cut out the open Web surfaces (keeping native content visible behind them) or
 * falls back to stepping them aside when cutouts are unsupported.
 */
class StreamCoverScope {
  private openCount = 0;
  private listeners = new Set<() => void>();

  get covered(): boolean {
    return this.openCount > 0;
  }

  acquire(): () => void {
    const wasCovered = this.covered;
    this.openCount += 1;
    if (!wasCovered) {
      this.notify();
    }

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.openCount = Math.max(0, this.openCount - 1);
      if (!this.covered) {
        this.notify();
      }
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const streamCoverScope = new StreamCoverScope();

const subscribe = (listener: () => void) => streamCoverScope.subscribe(listener);
const getSnapshot = () => streamCoverScope.covered;

export function useStreamCovered(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Acquires a stream cover while `active` is true (e.g. an open wide popover or search overlay). */
export function useStreamCover(active: boolean): void {
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    return streamCoverScope.acquire();
  }, [active]);
}

/** Measures visible floating Web surfaces that need cutout holes in native overlays. */
export function collectOverlayCutouts(root: ParentNode): OverlayCutout[] {
  const cutouts: OverlayCutout[] = [];
  const elements = root.querySelectorAll<HTMLElement>(OVERLAY_CUTOUT_SELECTOR);

  for (const el of elements) {
    if (el.dataset.state === "closed" || el.getAttribute("aria-hidden") === "true") {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      continue;
    }
    const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
    cutouts.push({
      left: Math.round(rect.left * 2) / 2,
      top: Math.round(rect.top * 2) / 2,
      width: Math.round(rect.width * 2) / 2,
      height: Math.round(rect.height * 2) / 2,
      radius: Math.max(0, Math.round(radius * 2) / 2),
    });
  }

  return cutouts;
}

export function serializeOverlayCutouts(cutouts: readonly OverlayCutout[]): string {
  return cutouts.map((c) => `${c.left},${c.top},${c.width},${c.height},${c.radius}`).join("|");
}

/**
 * Publishes active Web popover/dropdown rects to native iOS overlays whenever
 * `streamCoverScope` is held, keeping native chat list & message stream visible
 * behind the popover instead of blanking them out.
 */
export function useNativeOverlayCutouts(
  setOverlayCutouts: ((cutouts: OverlayCutout[]) => Promise<void>) | undefined,
): void {
  const covered = useStreamCovered();
  const lastSignatureRef = useRef("");

  useLayoutEffect(() => {
    if (!setOverlayCutouts || typeof document === "undefined") {
      return undefined;
    }

    const push = (cutouts: OverlayCutout[]) => {
      const signature = serializeOverlayCutouts(cutouts);
      if (signature === lastSignatureRef.current) {
        return;
      }
      lastSignatureRef.current = signature;
      void setOverlayCutouts(cutouts).catch(() => {});
    };

    if (!covered) {
      push([]);
      return undefined;
    }

    const observed = new Set<HTMLElement>();
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            sync();
          })
        : null;

    const sync = () => {
      if (resizeObserver) {
        const current = new Set(document.querySelectorAll<HTMLElement>(OVERLAY_CUTOUT_SELECTOR));
        for (const el of observed) {
          if (!current.has(el)) {
            resizeObserver.unobserve(el);
            observed.delete(el);
          }
        }
        for (const el of current) {
          if (!observed.has(el)) {
            resizeObserver.observe(el);
            observed.add(el);
          }
        }
      }
      push(collectOverlayCutouts(document));
    };

    sync();

    const mutationObserver = new MutationObserver(() => {
      sync();
    });
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-state", "class"],
    });
    window.addEventListener("resize", sync);

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [covered, setOverlayCutouts]);

  useEffect(() => {
    return () => {
      if (setOverlayCutouts && lastSignatureRef.current !== "") {
        lastSignatureRef.current = "";
        void setOverlayCutouts([]).catch(() => {});
      }
    };
  }, [setOverlayCutouts]);
}
