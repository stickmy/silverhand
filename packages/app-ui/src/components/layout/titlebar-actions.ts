import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PageBarItem } from "@silverhand/client";
import type { NativeBarAction } from "./native-page-bar";

/*
 * Wide-layout buttons handed to the native titlebar where it carries them
 * (beside a vertical tab bar, which leaves no titlebar row). Section-level
 * actions (e.g. Chats' Saved / Archived) compose ahead of the active pane
 * header's own actions so opening Saved or Archived keeps both reachable.
 */

export type TitlebarActionLayer = "section" | "pane";

type Claim = {
  layer: TitlebarActionLayer;
  items: PageBarItem[];
  run: Map<string, () => void>;
};

const claims = new Map<symbol, Claim>();
const listeners = new Set<() => void>();
let shown: PageBarItem[] = [];

function latestClaim(layer: TitlebarActionLayer): Claim | undefined {
  let match: Claim | undefined;
  for (const claim of claims.values()) {
    if (claim.layer === layer) {
      match = claim;
    }
  }
  return match;
}

function publish(): void {
  const section = latestClaim("section")?.items ?? [];
  const pane = latestClaim("pane")?.items ?? [];
  const next = [...section, ...pane];
  if (JSON.stringify(next) === JSON.stringify(shown)) {
    return;
  }
  shown = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The buttons the titlebar shows. */
export function useTitlebarActions(): PageBarItem[] {
  return useSyncExternalStore(subscribe, () => shown);
}

/** Runs the shown button `id`. */
export function runTitlebarAction(id: string): void {
  const handler = latestClaim("pane")?.run.get(id) ?? latestClaim("section")?.run.get(id);
  handler?.();
}

/** Claims titlebar buttons on `layer` while `actions` is non-null. */
export function useTitlebarActionsClaim(
  actions: readonly (NativeBarAction | null)[] | null,
  options?: { layer?: TitlebarActionLayer },
): void {
  const layer = options?.layer ?? "pane";
  const [owner] = useState(() => Symbol("titlebar-actions"));
  const latest = useRef(actions);
  latest.current = actions;
  const shownActions = actions?.filter((action) => action !== null) ?? null;
  const serialized = shownActions
    ? JSON.stringify(shownActions.map(({ run: _, ...item }) => item))
    : null;

  useEffect(() => {
    if (serialized === null) {
      return;
    }

    const run = new Map<string, () => void>();
    for (const action of JSON.parse(serialized) as PageBarItem[]) {
      run.set(action.id, () =>
        latest.current?.find((candidate) => candidate?.id === action.id)?.run(),
      );
    }
    claims.delete(owner);
    claims.set(owner, { layer, items: JSON.parse(serialized) as PageBarItem[], run });
    publish();
    return () => {
      claims.delete(owner);
      publish();
    };
  }, [owner, layer, serialized]);
}
