import { type JSX, type ReactNode } from "react";
import {
  ActivityIcon,
  ArrowDownToLineIcon,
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";

/**
 * Top-level app sections. Outer to the channels/sessions sidebars —
 * picking one swaps what those sidebars (and the main pane) show.
 *
 * `settings` is reachable through the dedicated bottom button rather
 * than the main rail, but it still participates in section selection
 * so the bottom button can highlight when its route is active.
 */
export type AppSection =
  | "chat"
  | "activity"
  | "tasks"
  | "members"
  | "computers"
  | "settings"
  | "me";

interface NavRailProps {
  current: AppSection;
  onChange: (section: AppSection) => void;
  /**
   * Per-section "has new content" flags — a section whose value is `true` gets a
   * single attention dot (no count) on its rail button. Presentational only: the
   * bools are derived upstream from the existing viewer read-models (Chat = the
   * message-unread summary; Activity = the unattended-items list) and clear
   * naturally as that content is observed. The dot rides `--accent` — the app's
   * one unread/brand hue — so it reads as the same "unread" signal the sidebar n
   * badge already uses, not a second colour language (#task:1408).
   */
  dots?: Partial<Record<AppSection, boolean>>;
  /** Shown above Settings while an app update awaits the user. */
  update?: { label: string; onClick: () => void } | null;
  /** Saved messages entry placed below Computers. */
  saved?: { active: boolean; onSelect: () => void };
  /** Global search entry below Saved when the platform omits a top titlebar (iPad). */
  onOpenSearch?: () => void;
  /** Browse-sidebar toggle above Settings when the platform omits a top titlebar (iPad). */
  sidebarToggle?: { shown: boolean; onToggle: () => void } | null;
  /** Hover of a section button; drives the hidden sidebar's peek. */
  onHoverSection?: (section: AppSection) => void;
  onHoverEnd?: () => void;
  /** A sidebar is peeking: it already names the section, and the shortcut
   *  tooltip would sit on top of its rows. */
  peeking?: boolean;
}

interface NavItem {
  id: AppSection;
  label: string;
  icon: ReactNode;
  /** ⌘<n> global shortcut for this section. Surfaced in the
   *  tooltip so the binding is discoverable; the handler lives in the
   *  renderer's keyboard-shortcuts hook, not here. */
  shortcut: number;
}

const navItems = (): NavItem[] => [
  { id: "chat", label: t("ui.chat"), icon: <ChatsIcon className="size-[18px]" />, shortcut: 1 },
  {
    id: "activity",
    label: t("ui.activity"),
    icon: <ActivityIcon className="size-[18px]" />,
    shortcut: 2,
  },
  { id: "tasks", label: t("ui.tasks"), icon: <TaskIcon className="size-[18px]" />, shortcut: 3 },
  {
    id: "members",
    label: t("ui.members"),
    icon: <MembersIcon className="size-[18px]" />,
    shortcut: 4,
  },
  {
    id: "computers",
    label: t("ui.computers"),
    icon: <ComputerIcon className="size-[18px]" />,
    shortcut: 5,
  },
];

/**
 * Derive the two nav-rail attention dots from the viewer read-models (#task:1408).
 * Pure so the "has new content" contract is testable without a render harness.
 *
 * - `chat` = ANY workspace has unread. Reads the message-unread summary's
 *   `by_workspace` map straight — archived channels are already excluded at the
 *   rollup source (#1403-A), so there is deliberately NO archived re-filter here
 *   (re-filtering would fork a second unread-rule in the renderer).
 * - `activity` = the unattended-items list is non-empty. Activity's `observe()`
 *   drops handled items, so a non-empty list already means "has new" — no
 *   per-item `is_new` needed.
 *
 * Both inputs may be `undefined` while their query is cold → dot off (no false
 * positive before data lands).
 */
export function deriveNavRailDots(input: {
  workspaceUnread: Record<string, number> | undefined;
  activityItemCount: number | undefined;
}): { chat: boolean; activity: boolean } {
  return {
    chat: Object.values(input.workspaceUnread ?? {}).some((count) => count > 0),
    activity: (input.activityItemCount ?? 0) > 0,
  };
}

export function NavRail({
  current,
  onChange,
  dots,
  update,
  saved,
  onOpenSearch,
  sidebarToggle,
  onHoverSection,
  onHoverEnd,
  peeking = false,
}: NavRailProps): JSX.Element {
  const settingsSelected = current === "settings";
  const savedSelected = saved?.active === true;
  return (
    <nav
      aria-label={t("ui.appSections")}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") {
          onHoverEnd?.();
        }
      }}
      className="nav-rail flex h-full w-(--nav-rail-width) shrink-0 flex-col items-center gap-2"
    >
      <TooltipProvider>
        {navItems().map((item) => {
          const selected = item.id === current && !(item.id === "chat" && savedSelected);
          const hasDot = dots?.[item.id] === true;
          return (
            <Tooltip key={item.id} open={peeking ? false : undefined}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={item.label}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => onChange(item.id)}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== "touch") {
                      onHoverSection?.(item.id);
                    }
                  }}
                  className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center transition-colors"
                >
                  {item.icon}
                  {hasDot && (
                    // Attention dot: no count, top-right corner (icon is centred, so
                    // the corner is empty). `--accent` = the app's unread/brand hue.
                    // `data-nav-unread-dot` lets a theme reshape it (e.g. poster's
                    // square-sticker language) without touching this layout.
                    <span
                      data-nav-unread-dot
                      aria-hidden
                      className="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-(--unread)"
                    />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">⌘{item.shortcut}</TooltipContent>
            </Tooltip>
          );
        })}

        {saved ? (
          <Tooltip open={peeking ? false : undefined}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t("chat.saved")}
                aria-current={savedSelected ? "page" : undefined}
                onClick={saved.onSelect}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "touch") {
                    onHoverEnd?.();
                  }
                }}
                className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center transition-colors"
              >
                <BookmarkIcon className="size-[18px]" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{t("chat.saved")}</TooltipContent>
          </Tooltip>
        ) : null}

        {onOpenSearch ? (
          <Tooltip open={peeking ? false : undefined}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t("common.search")}
                onClick={onOpenSearch}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "touch") {
                    onHoverEnd?.();
                  }
                }}
                className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center transition-colors"
              >
                <SearchIcon className="size-[18px]" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">⌘K</TooltipContent>
          </Tooltip>
        ) : null}

        <div className="mt-auto flex flex-col items-center gap-2">
          {update ? (
            <button
              type="button"
              title={update.label}
              aria-label={update.label}
              onClick={update.onClick}
              className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center text-(--accent) transition-colors"
            >
              <ArrowDownToLineIcon className="size-[18px]" />
            </button>
          ) : null}

          {sidebarToggle ? (
            <Tooltip open={peeking ? false : undefined}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={sidebarToggle.shown ? t("ui.hideSidebar") : t("ui.showSidebar")}
                  aria-pressed={sidebarToggle.shown}
                  onClick={sidebarToggle.onToggle}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== "touch") {
                      onHoverEnd?.();
                    }
                  }}
                  className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center transition-colors"
                >
                  {sidebarToggle.shown ? (
                    <SidebarCloseIcon className="size-[18px]" />
                  ) : (
                    <SidebarOpenIcon className="size-[18px]" />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">{t("ui.sidebarShortcut")}</TooltipContent>
            </Tooltip>
          ) : null}

          <button
            type="button"
            title={t("ui.settings")}
            aria-label={t("ui.settings")}
            aria-current={settingsSelected ? "page" : undefined}
            onClick={() => onChange("settings")}
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") {
                onHoverSection?.("settings");
              }
            }}
            className="nav-rail__item flex size-(--nav-rail-width) shrink-0 items-center justify-center transition-colors"
          >
            <SettingsIcon className="size-[18px]" />
          </button>
        </div>
      </TooltipProvider>
    </nav>
  );
}
