export interface PaneRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/** Extracts the horizontal translation (px) from a computed CSS `transform` matrix. */
export function parseTranslateX(transform: string): number {
  const trimmed = transform.trim();
  if (!trimmed || trimmed === "none") {
    return 0;
  }
  if (trimmed.startsWith("matrix3d(") && trimmed.endsWith(")")) {
    const parts = trimmed.slice("matrix3d(".length, -1).split(",");
    if (parts.length === 16) {
      const tx = Number.parseFloat(parts[12] ?? "");
      return Number.isFinite(tx) ? tx : 0;
    }
    return 0;
  }
  if (trimmed.startsWith("matrix(") && trimmed.endsWith(")")) {
    const parts = trimmed.slice("matrix(".length, -1).split(",");
    if (parts.length === 6) {
      const tx = Number.parseFloat(parts[4] ?? "");
      return Number.isFinite(tx) ? tx : 0;
    }
  }
  return 0;
}

/**
 * Measures `el` in viewport coordinates while removing any active horizontal
 * CSS entrance or sidebar-slide transform on its ancestor container, so native
 * UIKit overlays always receive their resting layout frame while UIKit drives
 * the matching slide animation.
 */
export function measurePaneRect(el: HTMLElement): PaneRect {
  const rect = el.getBoundingClientRect();
  let offsetX = 0;

  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const sidebarAnimating = document.documentElement.hasAttribute("data-native-sidebar-animating");
    let node: HTMLElement | null = el;
    while (node && node !== document.body) {
      const isPaneEnter = node.hasAttribute("data-pane-enter");
      const isSidebarSlide =
        sidebarAnimating &&
        (node.hasAttribute("data-pane-primary") ||
          Boolean(node.parentElement?.hasAttribute("data-section-sheet")));
      if (isPaneEnter || isSidebarSlide) {
        offsetX += parseTranslateX(getComputedStyle(node).transform);
      }
      if (node.hasAttribute("data-section-sheet")) {
        break;
      }
      node = node.parentElement;
    }
  }

  return {
    left: rect.left - offsetX,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right - offsetX,
    bottom: rect.bottom,
  };
}

/**
 * Watches an element's viewport rect across both size changes and wide-layout
 * pane reorders/shifts (CSS `order`, sibling width changes, pane add/remove,
 * and `transform` transitions/animations on `[data-pane-row]` slots).
 */
export function observePaneGeometry(el: HTMLElement, measure: () => void): () => void {
  let rafId: number | null = null;
  const schedule = () => {
    if (rafId !== null) {
      return;
    }
    rafId = requestAnimationFrame(() => {
      rafId = null;
      measure();
    });
  };

  measure();

  const paneRow = el.closest<HTMLElement>("[data-pane-row]");
  const ro = new ResizeObserver(schedule);
  let slotObserver: MutationObserver | null = null;

  const syncRowObservers = () => {
    ro.disconnect();
    ro.observe(el);
    slotObserver?.disconnect();
    if (!paneRow) {
      return;
    }
    ro.observe(paneRow);
    for (const child of Array.from(paneRow.children)) {
      ro.observe(child);
      slotObserver?.observe(child, { attributes: true, attributeFilter: ["style"] });
    }
  };

  let rowObserver: MutationObserver | null = null;
  if (paneRow && typeof MutationObserver !== "undefined") {
    slotObserver = new MutationObserver(schedule);
    rowObserver = new MutationObserver(() => {
      syncRowObservers();
      schedule();
    });
    rowObserver.observe(paneRow, { childList: true });
  }
  syncRowObservers();

  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.propertyName === "transform" || event.propertyName === "width") {
      schedule();
    }
  };
  const onAnimationEnd = () => {
    schedule();
  };
  paneRow?.addEventListener("transitionend", onTransitionEnd);
  paneRow?.addEventListener("animationend", onAnimationEnd);
  window.addEventListener("resize", schedule);

  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
    ro.disconnect();
    slotObserver?.disconnect();
    rowObserver?.disconnect();
    paneRow?.removeEventListener("transitionend", onTransitionEnd);
    paneRow?.removeEventListener("animationend", onAnimationEnd);
    window.removeEventListener("resize", schedule);
  };
}
