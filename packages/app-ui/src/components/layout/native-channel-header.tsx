import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ChannelHeaderAction,
  ChannelHeaderAddTabMenu,
  ChannelHeaderEvent,
  ChannelHeaderMember,
  ChannelHeaderMemberPickerState,
  ChannelHeaderPalette,
  ChannelHeaderState,
  ChannelHeaderTab,
  ChannelHeaderTitleMenuItem,
} from "@silverhand/client";
import { usePaneOverlayMode } from "@/components/layout/pane-overlay-state";
import { measurePaneRect, observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { usePageOverlayKey } from "@/navigation/page-instance";
import { usePageLive } from "@/navigation/page-stack";
import { getPlatform } from "@/platform";
import { readColorToken } from "@/lib/color-token";

const HEADER_HEIGHT = 56;
const TAB_STRIP_HEIGHT = 44;

function readCss(style: CSSStyleDeclaration, fallback: CSSStyleDeclaration, prop: string): string {
  const raw = style.getPropertyValue(prop).trim() || fallback.getPropertyValue(prop).trim();
  // Derived tokens are formulas (styles/tokens.css); native parses only hex and rgb().
  return raw && !/^(#|rgba?\()/i.test(raw) ? readColorToken(prop, raw) : raw;
}

function sampleHeaderPalette(el: HTMLElement | null): ChannelHeaderPalette {
  const rootStyle = getComputedStyle(document.documentElement);
  const paneEl = el?.closest<HTMLElement>("[data-panel]") ?? el;
  const paneStyle = paneEl ? getComputedStyle(paneEl) : rootStyle;

  const background =
    paneStyle.backgroundColor && paneStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
      ? paneStyle.backgroundColor
      : readCss(paneStyle, rootStyle, "--pane-bg") ||
        readCss(paneStyle, rootStyle, "--bg-base") ||
        "#ffffff";

  const topLeadingRadius = paneEl ? Number.parseFloat(paneStyle.borderTopLeftRadius) || 0 : 0;
  const topTrailingRadius = paneEl ? Number.parseFloat(paneStyle.borderTopRightRadius) || 0 : 0;
  const borderWidth = paneEl ? Number.parseFloat(paneStyle.borderTopWidth) || 0 : 0;

  return {
    background,
    border:
      readCss(paneStyle, rootStyle, "--border-subtle") ||
      readCss(paneStyle, rootStyle, "--border") ||
      "rgba(0,0,0,0.08)",
    textPrimary: readCss(paneStyle, rootStyle, "--text-primary") || "#171717",
    textSecondary: readCss(paneStyle, rootStyle, "--text-secondary") || "#525252",
    textMuted: readCss(paneStyle, rootStyle, "--text-muted") || "#737373",
    accent: readCss(paneStyle, rootStyle, "--accent") || "#2563eb",
    unread: readCss(paneStyle, rootStyle, "--unread") || "#ef4444",
    hoverFill: readCss(paneStyle, rootStyle, "--bg-hover") || "rgba(0,0,0,0.06)",
    badgeFill: readCss(paneStyle, rootStyle, "--bg-elevated") || "rgba(0,0,0,0.06)",
    accentBadgeFill: readCss(paneStyle, rootStyle, "--accent-soft") || "rgba(37,99,235,0.12)",
    topLeadingRadius: Math.max(0, topLeadingRadius - borderWidth),
    topTrailingRadius: Math.max(0, topTrailingRadius - borderWidth),
    borderWidth,
  };
}

export interface NativeChannelHeaderProps {
  /** Stable per-pane suffix (`channel:<id>`, `thread:<rootId>`, or `side:<paneKey>`). */
  headerKey: string;
  backLabel?: string;
  identity: ChannelHeaderState["identity"];
  title: string;
  subtitle?: string;
  titleInteractive?: boolean;
  titleMenu?: ChannelHeaderTitleMenuItem[];
  statusPill?: ChannelHeaderState["statusPill"];
  linkAction?: ChannelHeaderState["linkAction"];
  members?: ChannelHeaderMember[];
  memberOverflowCount?: number;
  memberOverflowLabel?: string;
  addMemberLabel?: string;
  addMemberPicker?: ChannelHeaderMemberPickerState;
  actions: ChannelHeaderAction[];
  tabs?: ChannelHeaderTab[];
  addTabs?: ChannelHeaderAddTabMenu;
  /**
   * When true (default), floats over the pane's top edge so native
   * `MessageStreamView` and scrollable WebView bodies glide behind the Liquid
   * Glass capsules. Set false for panels with fixed sub-bars or non-scrolling
   * preview canvases directly below the header.
   */
  floating?: boolean;
  onEvent: (event: ChannelHeaderEvent) => void;
}

/**
 * Native wide-layout floating Liquid Glass pane header (+ optional unified
 * glass view tab platter) for iPad and unfolded iPhone Duo.
 */
export function NativeChannelHeader(props: NativeChannelHeaderProps): JSX.Element {
  const capability = getPlatform().channelHeader!;
  const scopedKey = usePageOverlayKey(`ch-header:${props.headerKey}`);
  const pageLive = usePageLive();
  const overlayMode = usePaneOverlayMode();
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<ChannelHeaderState["frame"] | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const onEventRef = useRef(props.onEvent);
  onEventRef.current = props.onEvent;

  const floating = props.floating !== false;
  const hasTabs = Boolean(props.tabs && props.tabs.length > 0);
  const reservedHeight = hasTabs ? HEADER_HEIGHT + TAB_STRIP_HEIGHT : HEADER_HEIGHT;

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
      return undefined;
    }
    const observer = new MutationObserver(() => setThemeTick((n) => n + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = spacerRef.current;
    if (!el || !floating) {
      return undefined;
    }
    const host = el.closest<HTMLElement>("[data-panel]") ?? el.parentElement;
    if (!host) {
      return undefined;
    }
    host.setAttribute("data-native-floating-header-host", "");
    host.style.setProperty(
      "--native-pane-header-height",
      `calc(var(--native-header-top-inset, env(safe-area-inset-top, 0px)) + ${reservedHeight}px)`,
    );
    return () => {
      host.removeAttribute("data-native-floating-header-host");
      host.style.removeProperty("--native-pane-header-height");
    };
  }, [floating, reservedHeight]);

  useLayoutEffect(() => {
    const el = spacerRef.current;
    if (!el || !pageLive) {
      setFrame(null);
      return undefined;
    }
    const measure = () => {
      const rect = measurePaneRect(el);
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
  }, [pageLive, reservedHeight, floating]);

  const palette = useMemo<ChannelHeaderPalette>(() => {
    void themeTick;
    void frame?.width;
    return sampleHeaderPalette(spacerRef.current);
  }, [themeTick, frame?.width]);

  const lastSerializedRef = useRef("");

  useEffect(() => {
    if (!pageLive || overlayMode === "exiting" || !frame) {
      if (lastSerializedRef.current) {
        lastSerializedRef.current = "";
        void capability.remove(scopedKey);
      }
      return;
    }

    const state: ChannelHeaderState = {
      key: scopedKey,
      visible: overlayMode === "active",
      frame,
      ...(props.backLabel ? { backLabel: props.backLabel } : {}),
      identity: props.identity,
      title: props.title,
      ...(props.subtitle ? { subtitle: props.subtitle } : {}),
      ...(props.titleInteractive ? { titleInteractive: true } : {}),
      ...(props.titleMenu && props.titleMenu.length > 0 ? { titleMenu: props.titleMenu } : {}),
      ...(props.statusPill ? { statusPill: props.statusPill } : {}),
      ...(props.linkAction ? { linkAction: props.linkAction } : {}),
      ...(props.members && props.members.length > 0 ? { members: props.members } : {}),
      ...(props.memberOverflowCount ? { memberOverflowCount: props.memberOverflowCount } : {}),
      ...(props.memberOverflowLabel ? { memberOverflowLabel: props.memberOverflowLabel } : {}),
      ...(props.addMemberLabel ? { addMemberLabel: props.addMemberLabel } : {}),
      ...(props.addMemberPicker ? { addMemberPicker: props.addMemberPicker } : {}),
      actions: props.actions,
      ...(props.tabs && props.tabs.length > 0 ? { tabs: props.tabs } : {}),
      ...(props.addTabs && props.addTabs.items.length > 0 ? { addTabs: props.addTabs } : {}),
      palette,
    };

    const serialized = JSON.stringify(state);
    if (serialized === lastSerializedRef.current) {
      return;
    }
    lastSerializedRef.current = serialized;
    void capability.sync(state);
  }, [
    capability,
    scopedKey,
    pageLive,
    overlayMode,
    frame,
    props.backLabel,
    props.identity,
    props.title,
    props.subtitle,
    props.titleInteractive,
    props.titleMenu,
    props.statusPill,
    props.linkAction,
    props.members,
    props.memberOverflowCount,
    props.memberOverflowLabel,
    props.addMemberLabel,
    props.addMemberPicker,
    props.actions,
    props.tabs,
    props.addTabs,
    palette,
  ]);

  useEffect(() => {
    return () => {
      lastSerializedRef.current = "";
      void capability.remove(scopedKey);
    };
  }, [capability, scopedKey]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    void capability
      .subscribe((event) => {
        if (!active || event.key !== scopedKey) {
          return;
        }
        onEventRef.current(event);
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
  }, [capability, scopedKey]);

  return (
    <div
      ref={spacerRef}
      aria-hidden
      data-native-channel-header
      className={
        floating ? "pointer-events-none absolute inset-x-0 z-10 shrink-0" : "w-full shrink-0"
      }
      style={
        floating
          ? {
              top: "var(--native-header-top-inset, env(safe-area-inset-top, 0px))",
              height: reservedHeight,
            }
          : {
              marginTop: "var(--native-header-top-inset, env(safe-area-inset-top, 0px))",
              height: reservedHeight,
            }
      }
    />
  );
}
