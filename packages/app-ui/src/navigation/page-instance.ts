import { createContext, useContext } from "react";

export const PageInstanceKey = createContext<string | null>(null);

/** Stable identity of the enclosing `PageStack` frame matching `NavigationStore`
 * `page` / `stack` IDs, or `null` outside `PageStack`. */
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
