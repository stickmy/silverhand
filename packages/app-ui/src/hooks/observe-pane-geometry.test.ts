import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observePaneGeometry, parseTranslateX } from "./observe-pane-geometry";

interface FakeMutationEntry {
  target: Element;
  options: MutationObserverInit;
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;

  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  disconnect(): void {
    this.observed = [];
    this.disconnected = true;
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  entries: FakeMutationEntry[] = [];
  disconnected = false;

  constructor(readonly callback: MutationCallback) {
    FakeMutationObserver.instances.push(this);
  }

  observe(target: Element, options: MutationObserverInit): void {
    this.entries.push({ target, options });
  }

  disconnect(): void {
    this.entries = [];
    this.disconnected = true;
  }

  trigger(): void {
    this.callback([], this as unknown as MutationObserver);
  }
}

describe("parseTranslateX", () => {
  it("returns 0 for empty, none, or unrecognized values", () => {
    expect(parseTranslateX("")).toBe(0);
    expect(parseTranslateX("none")).toBe(0);
    expect(parseTranslateX("rotate(10deg)")).toBe(0);
  });

  it("extracts horizontal translation from 2D matrix()", () => {
    expect(parseTranslateX("matrix(1, 0, 0, 1, 400, 0)")).toBe(400);
    expect(parseTranslateX("matrix(1, 0, 0, 1, -240.5, 12)")).toBe(-240.5);
  });

  it("extracts horizontal translation from 3D matrix3d()", () => {
    expect(parseTranslateX("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 320, 0, 0, 1)")).toBe(320);
    expect(parseTranslateX("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -180.25, 0, 0, 1)")).toBe(
      -180.25,
    );
  });
});

describe("observePaneGeometry", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalMutationObserver = globalThis.MutationObserver;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalWindow = globalThis.window;

  let windowListeners: Map<string, Set<EventListener>>;
  let rafQueue: Array<FrameRequestCallback>;
  const flushRaf = () => {
    const batch = rafQueue.splice(0);
    for (const cb of batch) {
      cb(0);
    }
  };

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    FakeMutationObserver.instances = [];
    windowListeners = new Map();
    rafQueue = [];

    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    globalThis.MutationObserver = FakeMutationObserver as unknown as typeof MutationObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();
    globalThis.window = {
      addEventListener: (type: string, fn: EventListener) => {
        const set = windowListeners.get(type) ?? new Set();
        set.add(fn);
        windowListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        windowListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    globalThis.MutationObserver = originalMutationObserver;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    globalThis.window = originalWindow;
  });

  it("re-measures when a pane slot mutates style (CSS order swap) or finishes transform transition", () => {
    const slotA = { id: "slotA" } as unknown as HTMLElement;
    const slotB = { id: "slotB" } as unknown as HTMLElement;
    const rowListeners = new Map<string, Set<(e: TransitionEvent) => void>>();
    const paneRow = {
      children: [slotA, slotB],
      addEventListener: (type: string, fn: (e: TransitionEvent) => void) => {
        const set = rowListeners.get(type) ?? new Set();
        set.add(fn);
        rowListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (e: TransitionEvent) => void) => {
        rowListeners.get(type)?.delete(fn);
      },
    } as unknown as HTMLElement;
    const viewport = {
      closest: (selector: string) => (selector === "[data-pane-row]" ? paneRow : null),
    } as unknown as HTMLElement;

    const measure = vi.fn();
    const stop = observePaneGeometry(viewport, measure);
    expect(measure).toHaveBeenCalledTimes(1);

    // Slot MutationObserver watches `style` on every direct child of `[data-pane-row]`
    const [slotObserver, rowObserver] = FakeMutationObserver.instances;
    expect(slotObserver?.entries.map((e) => e.target)).toEqual([slotA, slotB]);
    expect(slotObserver?.entries[0]?.options).toEqual({
      attributes: true,
      attributeFilter: ["style"],
    });
    expect(rowObserver?.entries[0]?.target).toBe(paneRow);

    // CSS `order` swap mutates both slots' `style` without firing ResizeObserver;
    // burst mutations coalesce into one rAF measurement.
    slotObserver!.trigger();
    slotObserver!.trigger();
    flushRaf();
    expect(measure).toHaveBeenCalledTimes(2);

    // End of dnd-kit transform transition re-measures final settled column
    for (const fn of rowListeners.get("transitionend") ?? []) {
      fn({ propertyName: "transform" } as TransitionEvent);
    }
    flushRaf();
    expect(measure).toHaveBeenCalledTimes(3);

    // End of CSS entrance keyframe animation also re-measures final settled column
    for (const fn of rowListeners.get("animationend") ?? []) {
      fn({} as TransitionEvent);
    }
    flushRaf();
    expect(measure).toHaveBeenCalledTimes(4);

    // Adding a new pane slot re-binds observers and re-measures
    const slotC = { id: "slotC" } as unknown as HTMLElement;
    (paneRow as unknown as { children: HTMLElement[] }).children = [slotA, slotB, slotC];
    rowObserver!.trigger();
    flushRaf();
    expect(slotObserver?.entries.map((e) => e.target)).toEqual([slotA, slotB, slotC]);
    expect(measure).toHaveBeenCalledTimes(5);

    stop();
    expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
    expect(slotObserver?.disconnected).toBe(true);
    expect(rowObserver?.disconnected).toBe(true);
    expect(rowListeners.get("transitionend")?.size ?? 0).toBe(0);
    expect(rowListeners.get("animationend")?.size ?? 0).toBe(0);
    expect(windowListeners.get("resize")?.size ?? 0).toBe(0);
  });
});
