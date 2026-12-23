import type { ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon, SidebarCloseIcon, SidebarOpenIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

const STRIP_BUTTON_CLASS =
  "flex size-6 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:pointer-events-none disabled:opacity-40";

/**
 * The window's drag strip above every pane, carrying the macOS traffic lights,
 * the sidebar toggle, history back/forward controls and, centred on the window,
 * the global search entry. Its height never changes, so hiding the sidebar
 * never moves the panes.
 */
export function WindowStrip({
  sidebarToggle,
  sidebarVisible,
  onToggleSidebar,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  workspaceArchived,
  update,
  search,
}: {
  /** The section has a browse sidebar the toggle can hide. */
  sidebarToggle: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  workspaceArchived: boolean;
  /** App update entry, right of the sidebar toggle. */
  update?: ReactNode;
  search?: ReactNode;
}): JSX.Element {
  const sidebarDocked = sidebarToggle && sidebarVisible;

  return (
    <div
      data-window-bar
      className="drag-region relative flex h-(--window-strip-height) shrink-0 items-center gap-1 bg-(--bg-app)"
    >
      <div
        data-window-bar-lead
        className={cn(
          "flex shrink-0 items-center pl-[calc(var(--window-controls-width)+4px)]",
          sidebarDocked ? "justify-between gap-2" : "gap-1.5",
        )}
        style={
          sidebarDocked
            ? {
                width:
                  "calc(var(--frame-padding) * 2 + var(--nav-rail-width) + var(--sidebar-width))",
                maxWidth: "calc(50% - clamp(120px, 18vw, 220px) - 8px)",
              }
            : undefined
        }
      >
        <div className="flex items-center gap-1 empty:hidden">
          {sidebarToggle ? (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label={sidebarVisible ? t("ui.hideSidebar") : t("ui.showSidebar")}
              aria-pressed={sidebarVisible}
              title={t("ui.sidebarShortcut")}
              className={STRIP_BUTTON_CLASS}
            >
              {sidebarVisible ? (
                <SidebarCloseIcon className="size-4" />
              ) : (
                <SidebarOpenIcon className="size-4" />
              )}
            </button>
          ) : null}
          {update}
        </div>
        <div className={cn("flex items-center", sidebarDocked && "-mr-1")}>
          <button
            type="button"
            onClick={onGoBack}
            disabled={!canGoBack}
            aria-label={t("ui.navBack")}
            title={t("ui.navBackShortcut")}
            className={STRIP_BUTTON_CLASS}
          >
            <ArrowLeftIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onGoForward}
            disabled={!canGoForward}
            aria-label={t("ui.navForward")}
            title={t("ui.navForwardShortcut")}
            className={STRIP_BUTTON_CLASS}
          >
            <ArrowRightIcon className="size-3.5" />
          </button>
        </div>
      </div>
      {workspaceArchived ? (
        <span className="rounded-full bg-bg-elevated px-1.5 py-0.5 text-(length:--text-badge) uppercase tracking-wider text-text-muted">
          {t("ui.archived")}
        </span>
      ) : null}
      {search ? (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">{search}</div>
      ) : null}
    </div>
  );
}
