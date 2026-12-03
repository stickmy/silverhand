import type { ClientPlatform, PageBarItem, PageBarState } from "@silverhand/client";
import { rasterizeImage, rasterizeMarkup } from "./glyph";
import type { NativeBridge } from "./bridge";

const pngs = new Map<string, Promise<string>>();
const resolvedPngs = new Map<string, string>();

function pngKey(source: string, picture = false): string {
  return (picture ? "image:" : "glyph:") + source;
}

function png(source: string, picture = false): Promise<string> {
  const key = pngKey(source, picture);
  let cached = pngs.get(key);
  if (!cached) {
    cached = (picture ? rasterizeImage(source) : rasterizeMarkup(source)).then((rendered) => {
      resolvedPngs.set(key, rendered);
      return rendered;
    });
    pngs.set(key, cached);
  }
  return cached;
}

function resolveTitleIconSync(
  icon: PageBarState["titleIcon"],
): { glyph: string } | { image: string } | null | undefined {
  if (!icon) {
    return undefined;
  }
  if ("glyph" in icon) {
    const glyph = resolvedPngs.get(pngKey(icon.glyph));
    return glyph === undefined ? null : { glyph };
  }
  const image = resolvedPngs.get(pngKey(icon.image, true));
  return image === undefined ? null : { image };
}

function resolveItemsSync<T extends PageBarItem>(items: readonly T[]): T[] | null {
  const out: T[] = [];
  for (const item of items) {
    const icon = resolvedPngs.get(pngKey(item.icon));
    if (icon === undefined) {
      return null;
    }
    out.push({ ...item, icon });
  }
  return out;
}

function resolveStateSync(state: PageBarState): PageBarState | null {
  const resolvedIcon = resolveTitleIconSync(state.titleIcon);
  if (resolvedIcon === null) {
    return null;
  }
  let resolvedOverflow: PageBarState["overflow"] = undefined;
  if (state.overflow) {
    const icon = resolvedPngs.get(pngKey(state.overflow.icon));
    if (icon === undefined) {
      return null;
    }
    resolvedOverflow = { ...state.overflow, icon };
  }
  const resolvedActions: PageBarItem[][] = [];
  for (const group of state.actions) {
    const items = resolveItemsSync(group);
    if (items === null) {
      return null;
    }
    resolvedActions.push(items);
  }
  let resolvedTabs: PageBarState["tabs"] = null;
  if (state.tabs) {
    const tabs = resolveItemsSync(state.tabs);
    if (tabs === null) {
      return null;
    }
    resolvedTabs = tabs;
  }
  let resolvedAddTabs: PageBarState["addTabs"] = state.addTabs;
  if (state.addTabs) {
    const items = resolveItemsSync(state.addTabs.items);
    if (items === null) {
      return null;
    }
    resolvedAddTabs = {
      ...state.addTabs,
      items,
    };
  }
  return {
    ...state,
    titleIcon: resolvedIcon,
    overflow: resolvedOverflow,
    actions: resolvedActions,
    tabs: resolvedTabs,
    addTabs: resolvedAddTabs,
  };
}

async function titleIcon(
  icon: PageBarState["titleIcon"],
): Promise<{ glyph: string } | { image: string } | undefined> {
  if (!icon) {
    return undefined;
  }
  return "glyph" in icon
    ? { glyph: await png(icon.glyph) }
    : { image: await png(icon.image, true) };
}

async function withPng<T extends PageBarItem>(item: T): Promise<T> {
  return { ...item, icon: await png(item.icon) };
}

/** The compact page header, drawn as the system navigation bar. */
export function createIOSPageBar(bridge: NativeBridge): NonNullable<ClientPlatform["pageBar"]> {
  let version = 0;

  return {
    sync: async (state) => {
      const current = ++version;
      if (!state) {
        await bridge.pageBar({ state: null });
        return;
      }
      // Fast-path: when every glyph/image in `state` has already been rasterized,
      // invoke the native bridge synchronously in the current JS turn so bar
      // cross-fades start on the exact same frame as page transitions.
      const immediate = resolveStateSync(state);
      if (immediate !== null) {
        await bridge.pageBar({ state: immediate });
        return;
      }
      const native: PageBarState = {
        ...state,
        titleIcon: await titleIcon(state.titleIcon),
        overflow: state.overflow && {
          ...state.overflow,
          icon: await png(state.overflow.icon),
        },
        actions: await Promise.all(state.actions.map((group) => Promise.all(group.map(withPng)))),
        tabs: state.tabs ? await Promise.all(state.tabs.map(withPng)) : null,
        addTabs: state.addTabs && {
          ...state.addTabs,
          items: await Promise.all(state.addTabs.items.map(withPng)),
        },
      };
      // A later state may have been sent while glyphs rendered.
      if (current === version) {
        await bridge.pageBar({ state: native });
      }
    },
    backProgress: (progress) => bridge.pageBarBackProgress({ progress }),
    transition: (input) => bridge.pageBarTransition(input),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("pageBar", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
