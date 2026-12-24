import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NavRailItem, NavRailPalette, NavRailState } from "@silverhand/client";
import {
  ActivityIcon,
  BookmarkIcon,
  ChatsIcon,
  ComputerIcon,
  MembersIcon,
  SearchIcon,
  SettingsIcon,
  SidebarCloseIcon,
  SidebarOpenIcon,
  TaskIcon,
} from "@/icons";
import type { AppSection } from "@/components/layout/nav-rail";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { useAppearance } from "@/features/appearance/use-appearance";
import { observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { t, useLocale } from "@/lib/i18n";
import { getPlatform } from "@/platform";

interface NativeNavRailProps {
  current: AppSection;
  dots?: Partial<Record<AppSection, boolean>>;
  saved?: { active: boolean; onSelect: () => void };
  onOpenSearch?: () => void;
  sidebarToggle?: { shown: boolean; onToggle: () => void } | null;
  onChange: (section: AppSection) => void;
}

function readVar(style: CSSStyleDeclaration, prop: string): string {
  return style.getPropertyValue(prop).trim();
}

function sampleNavRailPalette(el: HTMLElement | null): NavRailPalette {
  const rootStyle = getComputedStyle(document.documentElement);
  const shellEl =
    el?.closest<HTMLElement>(".app-shell") ?? document.querySelector<HTMLElement>(".app-shell");
  const style = shellEl ? getComputedStyle(shellEl) : rootStyle;
  const pick = (prop: string, fallback: string) =>
    readVar(style, prop) || readVar(rootStyle, prop) || fallback;

  const isPoster = document.documentElement.dataset.theme === "poster";
  const radiusRaw = Number.parseFloat(pick("--control-radius", "8"));

  return {
    background: pick("--bg-app", pick("--bg-base", "#ffffff")),
    icon: isPoster ? pick("--frame-text-muted", "#a3a3a3") : pick("--text-secondary", "#525252"),
    activeIcon: isPoster ? pick("--frame-text", "#ffffff") : pick("--text-primary", "#171717"),
    activeFill: isPoster ? "rgba(255, 255, 255, 0.14)" : pick("--bg-hover", "rgba(0, 0, 0, 0.06)"),
    dot: pick("--unread", "#ef4444"),
    itemRadius: Number.isFinite(radiusRaw) ? radiusRaw : 8,
  };
}

/** Reference count of mounted `NativeNavRail` instances so StrictMode double
 *  mounts or overlapping transitions never clear the root attribute early. */
let mountedNativeNavRailCount = 0;

/**
 * Native iPad wide navigation rail. Renders a width-preserving empty spacer
 * inside `.app-shell` so `[data-section-sheet]` and docked `ChatListView`
 * remain pixel-aligned while UIKit draws and handles the rail natively.
 * Hidden automatically when a native vertical tab bar (open Duo) is present.
 *
 * Publishes `data-has-native-nav-rail` on `document.documentElement` so CSS
 * can branch on the native shell in O(1) without root-level `:has()` selectors
 * (which force Blink full-document style invalidation on every body mutation).
 */
export function NativeNavRail(props: NativeNavRailProps): JSX.Element {
  const navRail = getPlatform().navRail!;
  const locale = useLocale();
  const { appearance } = useAppearance();
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<NavRailState["frame"] | null>(null);
  const [verticalBar, setVerticalBar] = useState<boolean>(
    () =>
      typeof document !== "undefined" && document.documentElement.hasAttribute("data-vertical-bar"),
  );

  const callbacksRef = useRef(props);
  callbacksRef.current = props;

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return undefined;
    }
    mountedNativeNavRailCount += 1;
    document.documentElement.setAttribute("data-has-native-nav-rail", "");
    return () => {
      mountedNativeNavRailCount = Math.max(0, mountedNativeNavRailCount - 1);
      if (mountedNativeNavRailCount === 0) {
        document.documentElement.removeAttribute("data-has-native-nav-rail");
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return undefined;
    }
    const read = () => setVerticalBar(document.documentElement.hasAttribute("data-vertical-bar"));
    read();
    if (typeof MutationObserver === "undefined") {
      return undefined;
    }
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-vertical-bar"],
    });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = spacerRef.current;
    if (!el || verticalBar) {
      setFrame(null);
      return undefined;
    }
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        setFrame(null);
        return;
      }
      const next = {
        left: Math.round(rect.left * 2) / 2,
        top: Math.round(rect.top * 2) / 2,
        width: Math.round(rect.width * 2) / 2,
        height: Math.round(rect.height * 2) / 2,
      };
      setFrame((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    };
    return observePaneGeometry(el, measure);
  }, [verticalBar]);

  const { current, dots, saved, onOpenSearch, sidebarToggle } = props;
  const savedSelected = saved?.active === true;
  const hasSaved = saved !== undefined;
  const hasSearch = onOpenSearch !== undefined;
  const hasSidebarToggle = sidebarToggle != null;
  const sidebarShown = sidebarToggle?.shown === true;
  const items = useMemo<NavRailItem[]>(() => {
    void locale;
    const list: NavRailItem[] = [
      {
        id: "chat",
        label: t("ui.chat"),
        icon: iconMarkup(ChatsIcon),
        selected: current === "chat" && !savedSelected,
        dot: dots?.chat === true,
        placement: "top",
      },
      {
        id: "activity",
        label: t("ui.activity"),
        icon: iconMarkup(ActivityIcon),
        selected: current === "activity",
        dot: dots?.activity === true,
        placement: "top",
      },
      {
        id: "tasks",
        label: t("ui.tasks"),
        icon: iconMarkup(TaskIcon),
        selected: current === "tasks",
        dot: dots?.tasks === true,
        placement: "top",
      },
      {
        id: "members",
        label: t("ui.members"),
        icon: iconMarkup(MembersIcon),
        selected: current === "members",
        placement: "top",
      },
      {
        id: "computers",
        label: t("ui.computers"),
        icon: iconMarkup(ComputerIcon),
        selected: current === "computers",
        placement: "top",
      },
    ];

    if (hasSaved) {
      list.push({
        id: "saved",
        label: t("chat.saved"),
        icon: iconMarkup(BookmarkIcon),
        selected: savedSelected,
        placement: "top",
      });
    }

    if (hasSearch) {
      list.push({
        id: "search",
        label: t("common.search"),
        icon: iconMarkup(SearchIcon),
        placement: "top",
      });
    }

    if (hasSidebarToggle) {
      list.push({
        id: "sidebar-toggle",
        label: sidebarShown ? t("ui.hideSidebar") : t("ui.showSidebar"),
        icon: iconMarkup(sidebarShown ? SidebarCloseIcon : SidebarOpenIcon),
        placement: "bottom",
      });
    }

    list.push({
      id: "settings",
      label: t("ui.settings"),
      icon: iconMarkup(SettingsIcon),
      selected: current === "settings",
      placement: "bottom",
    });

    return list;
  }, [
    locale,
    current,
    dots?.chat,
    dots?.activity,
    dots?.tasks,
    hasSaved,
    savedSelected,
    hasSearch,
    hasSidebarToggle,
    sidebarShown,
  ]);

  const palette = useMemo<NavRailPalette>(() => {
    void appearance.theme;
    void verticalBar;
    return sampleNavRailPalette(spacerRef.current);
  }, [appearance.theme, verticalBar]);

  const lastSerializedRef = useRef("");

  useEffect(() => {
    if (verticalBar || !frame) {
      if (lastSerializedRef.current) {
        lastSerializedRef.current = "";
        void navRail.remove();
      }
      return;
    }

    const state: NavRailState = {
      visible: true,
      frame,
      items,
      palette,
    };
    const serialized = JSON.stringify(state);
    if (serialized === lastSerializedRef.current) {
      return;
    }
    lastSerializedRef.current = serialized;
    void navRail.sync(state);
  }, [navRail, verticalBar, frame, items, palette]);

  useEffect(() => {
    return () => {
      lastSerializedRef.current = "";
      void navRail.remove();
    };
  }, [navRail]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    void navRail
      .subscribe((event) => {
        if (!active || event.kind !== "select") {
          return;
        }
        const current = callbacksRef.current;
        if (event.id === "saved") {
          current.saved?.onSelect();
        } else if (event.id === "search") {
          current.onOpenSearch?.();
        } else if (event.id === "sidebar-toggle") {
          current.sidebarToggle?.onToggle();
        } else if (
          event.id === "chat" ||
          event.id === "activity" ||
          event.id === "tasks" ||
          event.id === "members" ||
          event.id === "computers" ||
          event.id === "settings"
        ) {
          current.onChange(event.id);
        }
      })
      .then((unsub) => {
        if (active) {
          dispose = unsub;
        } else {
          unsub();
        }
      });
    return () => {
      active = false;
      dispose?.();
    };
  }, [navRail]);

  return (
    <div
      ref={spacerRef}
      aria-hidden
      data-native-nav-rail
      className="nav-rail h-full w-(--nav-rail-width) shrink-0"
    />
  );
}
