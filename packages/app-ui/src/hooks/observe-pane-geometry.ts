/**
 * Watches an element's viewport rect across both size changes and wide-layout
 * pane reorders/shifts (CSS `order`, sibling width changes, pane add/remove,
 * and `transform` transitions on `[data-pane-row]` slots).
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
  paneRow?.addEventListener("transitionend", onTransitionEnd);
  window.addEventListener("resize", schedule);

  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
    ro.disconnect();
    slotObserver?.disconnect();
    rowObserver?.disconnect();
    paneRow?.removeEventListener("transitionend", onTransitionEnd);
    window.removeEventListener("resize", schedule);
  };
}
