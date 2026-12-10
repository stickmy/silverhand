import type { ReactNode } from "react";
import { SidebarCloseIcon, SidebarOpenIcon } from "@/icons";
import { t } from "@/lib/i18n";

/**
 * The window's drag strip above every pane, carrying the macOS traffic lights,
 * the sidebar toggle and, centred on the window, the global search entry. Its height never changes, so hiding the sidebar
 * never moves the panes.
 */
export function WindowStrip({
  sidebarToggle,
  sidebarVisible,
  onToggleSidebar,
  workspaceArchived,
  update,
  search,
}: {
  /** The section has a browse sidebar the toggle can hide. */
  sidebarToggle: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  workspaceArchived: boolean;
  /** App update entry, right of the sidebar toggle. */
  update?: ReactNode;
  search?: ReactNode;
}): JSX.Element {
  return (
    <div
      data-window-bar
      className="drag-region relative flex h-(--window-strip-height) shrink-0 items-center gap-1 bg-(--bg-app,transparent) pl-[calc(var(--window-controls-width)+4px)]"
    >
      {sidebarToggle ? (
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarVisible ? t("ui.hideSidebar") : t("ui.showSidebar")}
          aria-pressed={sidebarVisible}
          title={t("ui.sidebarShortcut")}
          className="flex size-6 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          {sidebarVisible ? (
            <SidebarCloseIcon className="size-3.5" />
          ) : (
            <SidebarOpenIcon className="size-3.5" />
          )}
        </button>
      ) : null}
      {update}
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
