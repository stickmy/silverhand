import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { PageBarCapability, PageBarEvent, PageBarState } from "@silverhand/client";
import { getPlatform } from "@/platform";
import { useCompactLayout } from "./layout";
import { usePageInstanceKey } from "./page-instance";
import { NavigationContext } from "./provider";
import { t } from "@/lib/i18n";

/*
 * The page/native boundary for the compact header. A page declares its header
 * as data, including every string, and keeps every handler:
 *
 *   page ──claim(declaration)──▶ PageBarHub ──sync──▶ native draws
 *   page ◀──handlers[kind]────── PageBarHub ◀──event── native tap
 *
 * The hub shows the latest-mounted claim still standing; the shell's fallback
 * claims below every page. Under native stack ownership, each stacked page
 * syncs its own bar by `pageKey`; otherwise only the page on screen claims.
 * Native code draws and reports which control was used; it decides nothing.
 */

/** The page header the shared UI declares; Back is added from navigation. */
export type PageBarDeclaration = Omit<PageBarState, "back">;
/** A declaration, or `"none"` for no bar. */
export type PageBarClaim = PageBarDeclaration | "none";
export type PageBarHandlers = {
  [K in Exclude<PageBarEvent["kind"], "back">]?: (
    event: Extract<PageBarEvent, { kind: K }>,
  ) => void;
};

type Claim = {
  pageKey?: string | null;
  fallback?: boolean;
  bar: PageBarDeclaration | null;
  handlers: () => PageBarHandlers;
};

/** Legacy order constant for direct shell fallback claims in tests. */
export const FALLBACK_ORDER = 0;

const STACK_SENT_SENTINEL = "__stacked__";

/** Decides what the native bar shows and where its events go. `flush` sends
 * the outcome of every change since the last one. */
export class PageBarHub {
  private readonly claims = new Map<number, Claim>();
  private next = FALLBACK_ORDER;
  private sent = "null";
  private readonly sentByPage = new Map<string, string>();
  private navigation = {
    canBack: false,
    page: null as string | null,
    stack: [] as readonly string[],
    keptPages: [] as readonly string[],
    back: () => {},
  };

  constructor(
    private readonly bar: PageBarCapability,
    private readonly changed: () => void,
  ) {}

  order(): number {
    return ++this.next;
  }

  claim(order: number, claim: Claim | null): void {
    if (claim) {
      this.claims.set(order, claim);
    } else {
      this.claims.delete(order);
    }
    this.changed();
  }

  navigate(navigation: {
    canBack: boolean;
    page: string | null;
    stack?: readonly string[];
    keptPages?: readonly string[];
    back: () => void;
  }): void {
    this.navigation = {
      canBack: navigation.canBack,
      page: navigation.page,
      stack: navigation.stack ?? [],
      keptPages: navigation.keptPages ?? [],
      back: navigation.back,
    };
  }

  flush(): void {
    const { stack, keptPages, canBack } = this.navigation;
    if (stack.length > 0) {
      this.sent = STACK_SENT_SENTINEL;
      const retained = new Set([...stack, ...keptPages]);
      for (const existingKey of this.sentByPage.keys()) {
        if (!retained.has(existingKey)) {
          this.sentByPage.delete(existingKey);
          void this.bar.sync(null, existingKey).catch(() => {});
        }
      }
      stack.forEach((pageKey, index) => {
        const bar = this.standingForPage(pageKey)?.bar ?? null;
        const pageCanBack = index > 0 || (stack.length === 1 && canBack);
        const state = bar
          ? {
              ...bar,
              back: pageCanBack ? t("common.back") : null,
              largeTitle: pageCanBack ? undefined : bar.largeTitle,
            }
          : null;
        const serialized = JSON.stringify(state);
        if (serialized !== this.sentByPage.get(pageKey)) {
          this.sentByPage.set(pageKey, serialized);
          void this.bar.sync(state, pageKey).catch(() => {});
        }
      });
      return;
    }

    if (this.sentByPage.size > 0) {
      this.sentByPage.clear();
    }
    const bar = this.standingForPage(this.navigation.page)?.bar ?? null;
    // A pushed page's title is never large.
    const state = bar
      ? {
          ...bar,
          back: canBack ? t("common.back") : null,
          largeTitle: canBack ? undefined : bar.largeTitle,
        }
      : null;
    const serialized = JSON.stringify(state);
    if (serialized !== this.sent) {
      this.sent = serialized;
      void this.bar.sync(state).catch(() => {});
    }
  }

  /** Removes the bar outside a flush. It is recorded as sent, so a later
   * flush of the same page draws it again instead of taking it as current. */
  clear(): void {
    this.sent = "null";
    this.sentByPage.clear();
    void this.bar.sync(null).catch(() => {});
  }

  dispatch(event: PageBarEvent): void {
    if (event.kind === "back") {
      this.navigation.back();
      return;
    }
    const targetPage = event.pageKey ?? this.navigation.page;
    const handler = this.standingForPage(targetPage)?.handlers()[event.kind] as
      | ((e: PageBarEvent) => void)
      | undefined;
    handler?.(event);
  }

  private standingForPage(pageKey: string | null): Claim | null {
    let bestOrder = -1;
    let bestClaim: Claim | null = null;
    let bestScopedFallbackOrder = -1;
    let bestScopedFallback: Claim | null = null;
    let bestGlobalFallbackOrder = -1;
    let bestGlobalFallback: Claim | null = null;

    for (const [order, claim] of this.claims) {
      const claimPage = claim.pageKey ?? null;
      const matchesPage = pageKey === null || claimPage === null || claimPage === pageKey;
      if (!matchesPage) {
        continue;
      }
      const isFallback = order === FALLBACK_ORDER || claim.fallback === true;
      if (isFallback) {
        if (pageKey !== null && claimPage === pageKey) {
          if (order > bestScopedFallbackOrder) {
            bestScopedFallbackOrder = order;
            bestScopedFallback = claim;
          }
        } else if (order > bestGlobalFallbackOrder) {
          bestGlobalFallbackOrder = order;
          bestGlobalFallback = claim;
        }
        continue;
      }
      if (order > bestOrder) {
        bestOrder = order;
        bestClaim = claim;
      }
    }

    if (bestClaim !== null) {
      return bestClaim;
    }
    return bestScopedFallback ?? bestGlobalFallback;
  }
}

const HubContext = createContext<PageBarHub | null>(null);

/** Hosts the hub for the platform's native page bar, if it has one. */
export function PageBarHost({ children }: { children: ReactNode }): JSX.Element {
  const platform = getPlatform();
  const pageBar = platform.pageBar;
  const ownsPageStack = Boolean(platform.navigation?.ownsPageStack);
  const compact = useCompactLayout();
  const driver = useContext(NavigationContext);
  const [version, setVersion] = useState(0);
  const [hub] = useState(() =>
    pageBar ? new PageBarHub(pageBar, () => setVersion((v) => v + 1)) : null,
  );

  const canBack = driver?.canBack ?? false;
  const page = driver?.page ?? null;
  const stack = compact && ownsPageStack ? driver?.stack : undefined;
  const keptPages = driver?.keptPages;
  const back = driver?.back;
  useEffect(() => {
    hub?.navigate({
      canBack,
      page,
      stack,
      keptPages,
      back: () => {
        void back?.();
      },
    });
    hub?.flush();
  }, [hub, version, canBack, page, stack, keptPages, back]);

  useEffect(() => {
    if (!pageBar || !hub) {
      return;
    }

    const listening = pageBar.subscribe((event) => {
      hub.dispatch(event);
    });
    return () => {
      void listening.then((remove) => {
        remove();
      });
      // The shell leaves (a session lost to the sign-in gate) without a last
      // flush, so the bar would keep the previous page.
      hub.clear();
    };
  }, [pageBar, hub]);

  return <HubContext.Provider value={hub}>{children}</HubContext.Provider>;
}

/** Shows `bar` in the native bar while it is set; taps come back to
 * `handlers`. A `fallback` claim shows only while no page claims the bar. */
export function usePageBarClaim(
  bar: PageBarClaim | null,
  handlers: PageBarHandlers,
  { fallback = false }: { fallback?: boolean } = {},
): void {
  const hub = useContext(HubContext);
  const enclosingPageKey = usePageInstanceKey();
  const [order] = useState(() => hub?.order() ?? FALLBACK_ORDER);
  const latest = useRef(handlers);
  latest.current = handlers;
  const serialized = bar ? JSON.stringify(bar) : null;

  useEffect(() => {
    if (!hub || serialized === null) {
      return;
    }

    const claimed = JSON.parse(serialized) as PageBarClaim;
    hub.claim(order, {
      pageKey: enclosingPageKey,
      fallback,
      bar: claimed === "none" ? null : claimed,
      handlers: () => latest.current,
    });
    return () => {
      hub.claim(order, null);
    };
  }, [hub, order, enclosingPageKey, fallback, serialized]);
}
