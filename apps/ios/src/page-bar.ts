import type { ClientPlatform, PageBarItem, PageBarState } from "@silverhand/client";
import { rasterizeImage, rasterizeMarkup } from "./glyph";
import type { NativeBridge } from "./bridge";

/**
 * Two-tier icon PNG cache: keeps in-flight rasterization promises deduplicated
 * while exposing settled results synchronously so warm page-bar transitions
 * dispatch to UIKit in the current JS turn without microtask lag.
 */
class IconPngCache {
  private readonly pending = new Map<string, Promise<string>>();
  private readonly settled = new Map<string, string>();

  getSync(source: string, picture = false): string | undefined {
    return this.settled.get(this.keyOf(source, picture));
  }

  load(source: string, picture = false): Promise<string> {
    const key = this.keyOf(source, picture);
    let inFlight = this.pending.get(key);
    if (!inFlight) {
      const render = picture ? rasterizeImage(source) : rasterizeMarkup(source);
      inFlight = render.then((png) => {
        this.settled.set(key, png);
        return png;
      });
      this.pending.set(key, inFlight);
    }
    return inFlight;
  }

  private keyOf(source: string, picture: boolean): string {
    return (picture ? "image:" : "glyph:") + source;
  }
}

const iconCache = new IconPngCache();

function tryResolveItemsSync<T extends PageBarItem>(items: readonly T[]): T[] | null {
  const resolved: T[] = [];
  for (const item of items) {
    const icon = iconCache.getSync(item.icon);
    if (icon === undefined) {
      return null;
    }
    resolved.push({ ...item, icon });
  }
  return resolved;
}

function tryResolveTitleIconSync(
  icon: PageBarState["titleIcon"],
): { glyph: string } | { image: string } | null | undefined {
  if (!icon) {
    return undefined;
  }
  if ("glyph" in icon) {
    const glyph = iconCache.getSync(icon.glyph);
    return glyph === undefined ? null : { glyph };
  }
  const image = iconCache.getSync(icon.image, true);
  return image === undefined ? null : { image };
}

function tryResolvePageBarSync(state: PageBarState): PageBarState | null {
  const titleIcon = tryResolveTitleIconSync(state.titleIcon);
  if (titleIcon === null) {
    return null;
  }

  let overflow: PageBarState["overflow"] = undefined;
  if (state.overflow) {
    const icon = iconCache.getSync(state.overflow.icon);
    if (icon === undefined) {
      return null;
    }
    overflow = { ...state.overflow, icon };
  }

  const actions: PageBarItem[][] = [];
  for (const group of state.actions) {
    const resolvedGroup = tryResolveItemsSync(group);
    if (resolvedGroup === null) {
      return null;
    }
    actions.push(resolvedGroup);
  }

  let tabs: PageBarState["tabs"] = null;
  if (state.tabs) {
    const resolvedTabs = tryResolveItemsSync(state.tabs);
    if (resolvedTabs === null) {
      return null;
    }
    tabs = resolvedTabs;
  }

  let addTabs: PageBarState["addTabs"] = state.addTabs;
  if (state.addTabs) {
    const resolvedItems = tryResolveItemsSync(state.addTabs.items);
    if (resolvedItems === null) {
      return null;
    }
    addTabs = {
      ...state.addTabs,
      items: resolvedItems,
    };
  }

  return {
    ...state,
    titleIcon,
    overflow,
    actions,
    tabs,
    addTabs,
  };
}

async function resolveTitleIconAsync(
  icon: PageBarState["titleIcon"],
): Promise<{ glyph: string } | { image: string } | undefined> {
  if (!icon) {
    return undefined;
  }
  if ("glyph" in icon) {
    return { glyph: await iconCache.load(icon.glyph) };
  }
  return { image: await iconCache.load(icon.image, true) };
}

async function resolveItemAsync<T extends PageBarItem>(item: T): Promise<T> {
  return { ...item, icon: await iconCache.load(item.icon) };
}

async function resolvePageBarAsync(state: PageBarState): Promise<PageBarState> {
  return {
    ...state,
    titleIcon: await resolveTitleIconAsync(state.titleIcon),
    overflow: state.overflow && {
      ...state.overflow,
      icon: await iconCache.load(state.overflow.icon),
    },
    actions: await Promise.all(
      state.actions.map((group) => Promise.all(group.map(resolveItemAsync))),
    ),
    tabs: state.tabs ? await Promise.all(state.tabs.map(resolveItemAsync)) : null,
    addTabs: state.addTabs && {
      ...state.addTabs,
      items: await Promise.all(state.addTabs.items.map(resolveItemAsync)),
    },
  };
}

/** The compact page header, drawn as the system navigation bar. */
export function createIOSPageBar(bridge: NativeBridge): NonNullable<ClientPlatform["pageBar"]> {
  const versions = new Map<string, number>();
  let nextVersion = 0;

  const payload = (state: PageBarState | null, pageKey?: string) => {
    if (pageKey !== undefined) {
      return { pageKey, state };
    }
    return { state };
  };

  return {
    sync: async (state, pageKey) => {
      const slot = pageKey ?? "__default__";
      if (pageKey === undefined && !state) {
        versions.clear();
      }
      const current = ++nextVersion;
      versions.set(slot, current);
      if (!state) {
        await bridge.pageBar(payload(null, pageKey));
        return;
      }
      const immediate = tryResolvePageBarSync(state);
      if (immediate !== null) {
        await bridge.pageBar(payload(immediate, pageKey));
        return;
      }
      const resolved = await resolvePageBarAsync(state);
      // A later state for this page slot may have been sent while glyphs rendered.
      if (versions.get(slot) === current) {
        await bridge.pageBar(payload(resolved, pageKey));
      }
    },
    subscribe: async (handler) => {
      const listener = await bridge.addListener("pageBar", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
