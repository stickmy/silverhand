import {
  createContext,
  useContext,
  useId,
  useMemo,
  type HTMLAttributes,
  type KeyboardEvent,
} from "react";
import type {
  ChannelHeaderAction,
  ChannelHeaderState,
  ChannelHeaderTitleMenuItem,
} from "@silverhand/client";
import { useCompactLayout } from "@/navigation/layout";
import { MobileNavigationSlot } from "@/components/layout/mobile-header-slot";
import { NativeChannelHeader } from "@/components/layout/native-channel-header";
import {
  iconMarkup,
  useNativeBar,
  type PageBarDeclaration,
  type PageBarHandlers,
} from "@/components/layout/native-page-bar";
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, DragHandleIcon } from "@/icons";
import { t, useLocale } from "@/lib/i18n";
import { getPlatform } from "@/platform";

/**
 * The fixed-height header row shared by every right-pane side panel — the agent
 * profile panel, the thread panel, the threads list, and the attachments list.
 *
 * Locks the header-height contract to the channel header's `h-12` (48px)
 * *structurally*: height, the bottom hairline, the horizontal padding, and the
 * close affordance live here once, so a panel's content can't grow the outer
 * box and drift off the channel's 48px.
 *
 * Only the header is shared, not the frame: each panel keeps its own outer
 * element because those genuinely differ (the thread panel is a
 * `<aside ref … data-pane>` with a positioned find-bar overlay; the agent panel
 * is a card `<section>` with `--card-radius` / `--card-shadow`). Forcing one
 * frame component would degrade into a soup of element / ref / bg / card props;
 * the drift-prone thing is the header row, so that is what we hoist.
 *
 * On compact iOS a panel that declares `nativeBar` has its header drawn in the
 * native bar, and a clearance takes the web row's place. Native Back leaves
 * the panel, so the close button is not declared.
 */
export function SidePanelHeader({
  children,
  actions,
  onClose,
  onBack,
  nativeBar = null,
  nativeHandlers = {},
  nativeIdentity,
  nativeFloating = true,
}: {
  /** Leading/main header content — usually an icon + `<SidePanelHeaderTitle>`,
   *  or a custom identity block (avatar + name/description). It carries the
   *  row's free width (`flex-1`), so the trailing controls pin right. */
  children: React.ReactNode;
  /** Extra trailing controls rendered before the close button (search, follow,
   *  view-in-channel…). When present they + the close button sit in the
   *  `data-channel-actions` layout cluster, matching the channel header; each
   *  control carries its own poster `data-sticker` hook. */
  actions?: React.ReactNode;
  onBack?: () => void;
  onClose?: () => void;
  /** The header as the native bar draws it; null keeps the web row. */
  nativeBar?: PageBarDeclaration | null;
  nativeHandlers?: PageBarHandlers;
  /** Optional identity glyph or avatar shown inside the wide native Liquid Glass title pill. */
  nativeIdentity?: ChannelHeaderState["identity"];
  /** Float the wide native header over scrollable body content (default true). */
  nativeFloating?: boolean;
}): JSX.Element | null {
  const compact = useCompactLayout();
  const locale = useLocale();
  const fallbackId = useId();
  const movable = useContext(PaneMovableContext);
  const closeButton = onClose ? <SidePanelCloseButton onClose={onClose} /> : null;
  const native = useNativeBar(nativeBar, nativeHandlers);

  const wideNativeActive =
    !compact && !native.active && nativeBar !== null && getPlatform().channelHeader !== undefined;

  const wideActions = useMemo<ChannelHeaderAction[]>(() => {
    void locale;
    if (!wideNativeActive || !nativeBar) {
      return [];
    }
    const list: ChannelHeaderAction[] = [];
    for (const group of nativeBar.actions) {
      for (const item of group) {
        list.push({
          id: item.id,
          label: item.label,
          icon: item.icon,
          ...(item.selected ? { selected: true } : {}),
          ...(item.dot ? { dot: true } : {}),
        });
      }
    }
    if (onClose) {
      list.push({
        id: "__close__",
        label: t("common.close"),
        icon: iconMarkup(CloseIcon),
      });
    }
    return list;
  }, [locale, wideNativeActive, nativeBar, onClose]);

  const titleMenu = useMemo<ChannelHeaderTitleMenuItem[]>(() => {
    void locale;
    if (!wideNativeActive || !movable) {
      return [];
    }
    const items: ChannelHeaderTitleMenuItem[] = [];
    if (movable.moveLeft) {
      items.push({
        id: "move-left",
        label: t("conversationShell.movePaneLeft"),
        icon: iconMarkup(ArrowLeftIcon),
      });
    }
    if (movable.moveRight) {
      items.push({
        id: "move-right",
        label: t("conversationShell.movePaneRight"),
        icon: iconMarkup(ArrowRightIcon),
      });
    }
    return items;
  }, [locale, wideNativeActive, movable]);

  if (native.active) {
    return native.clearance;
  }

  if (wideNativeActive && nativeBar) {
    return (
      <NativeChannelHeader
        headerKey={`side:${movable?.paneKey ?? fallbackId}`}
        backLabel={onBack ? t("common.back") : undefined}
        identity={nativeIdentity ?? { kind: "glyph", icon: "" }}
        title={nativeBar.title}
        subtitle={nativeBar.subtitle}
        titleInteractive={nativeBar.titleAction !== null && nativeHandlers.title !== undefined}
        titleMenu={titleMenu}
        actions={wideActions}
        floating={nativeFloating}
        onEvent={(event) => {
          if (event.kind === "back") {
            onBack?.();
          } else if (event.kind === "title") {
            nativeHandlers.title?.({ kind: "title" });
          } else if (event.kind === "titleMenu") {
            if (event.id === "move-left") {
              movable?.moveLeft?.();
            } else if (event.id === "move-right") {
              movable?.moveRight?.();
            }
          } else if (event.kind === "action") {
            if (event.id === "__close__") {
              onClose?.();
            } else {
              nativeHandlers.action?.({ kind: "action", id: event.id });
            }
          }
        }}
      />
    );
  }

  return (
    <>
      <SidePanelHeaderRow compact={compact} onBack={onBack}>
        {children}
        {actions ? (
          // `data-channel-actions` lays the trailing controls out only; each
          // button declares its own poster sticker axes.
          <div data-channel-actions className="ml-auto flex shrink-0 items-center gap-1.5">
            {actions}
            {closeButton}
          </div>
        ) : onClose ? (
          // Close-only panels keep the button standalone (no `data-channel-actions`
          // wrapper); `ml-auto` pins it right when there is no `flex-1` content.
          <SidePanelCloseButton onClose={onClose} className="ml-auto" />
        ) : null}
      </SidePanelHeaderRow>
    </>
  );
}

function SidePanelHeaderRow({
  compact,
  onBack,
  children,
}: {
  compact: boolean;
  onBack?: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <header
      data-side-panel-header
      className="flex h-12 shrink-0 items-center gap-2 border-b border-border-subtle px-3"
    >
      <MobileNavigationSlot />
      <PaneGrip />
      {!compact && onBack ? (
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={onBack}
          className="flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary hover:bg-bg-hover focus-outline"
        >
          <ArrowLeftIcon className="size-4" />
        </button>
      ) : null}
      {children}
    </header>
  );
}

function SidePanelCloseButton({
  onClose,
  className = "",
}: {
  onClose: () => void;
  className?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={t("common.close")}
      title={t("common.close")}
      onClick={onClose}
      data-sticker-close
      data-sticker
      data-sticker-size="md"
      data-sticker-tone="neutral"
      className={
        "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline " +
        className
      }
    >
      <CloseIcon className="size-3.5" />
    </button>
  );
}

/** The header of a pane the viewer can reorder: the grip is its keyboard
 *  handle. Null for a pane that does not move. */
export interface PaneMovable {
  ref: (node: HTMLElement | null) => void;
  attributes: HTMLAttributes<HTMLElement>;
  onKeyDown: ((event: KeyboardEvent) => void) | undefined;
  paneKey?: string;
  moveLeft?: () => void;
  moveRight?: () => void;
}

const PaneMovableContext = createContext<PaneMovable | null>(null);
export const PaneMovableProvider = PaneMovableContext.Provider;
export function usePaneMovable(): PaneMovable | null {
  return useContext(PaneMovableContext);
}

/** The drag hint on a movable pane's header. The whole header drags with the
 *  pointer; the grip is where the keyboard picks the pane up. */
export function PaneGrip(): JSX.Element | null {
  const movable = useContext(PaneMovableContext);
  if (!movable) return null;
  return (
    <span
      ref={movable.ref}
      {...movable.attributes}
      onKeyDown={movable.onKeyDown}
      data-pane-grip
      className="-ml-1 flex shrink-0 cursor-grab items-center rounded-(--control-radius) text-text-muted focus-outline"
    >
      <DragHandleIcon className="size-3.5" />
    </span>
  );
}

/**
 * The icon + title + context idiom shared by the thread, threads-list, and
 * attachments panels: one line, the context muted after the title. The context
 * is short and stays whole up to a cap; a long title truncates first. Pass this
 * as `SidePanelHeader`'s children.
 */
export function SidePanelHeaderTitle({
  icon,
  title,
  subtitle,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}): JSX.Element {
  return (
    <>
      {icon}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="min-w-0 shrink truncate text-sm font-medium text-text-primary">{title}</div>
        {subtitle ? (
          <div className="max-w-[45%] shrink-0 truncate text-xs text-text-muted">{subtitle}</div>
        ) : null}
      </div>
    </>
  );
}
