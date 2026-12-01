import { useEffect, useSyncExternalStore } from "react";

/**
 * Reference-counted scope for Web overlays that overlap the native iOS message
 * stream without being full modals (wide-screen search overlay, sidebar peek,
 * Radix popovers/dropdowns). Unlike `modalScope`, acquiring a stream cover does
 * not hide the native top bar or tab bar — it only asks covered native message
 * streams to step aside while the overlay is open.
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
