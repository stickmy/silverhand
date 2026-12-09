import { SidebarCloseIcon, SidebarOpenIcon } from "@/icons";
import { t } from "@/lib/i18n";

/**
 * The window's drag strip, carrying the macOS traffic lights and the sidebar
 * toggle. With a docked sidebar it overlays only the rail and sidebar tops, so
 * the main pane reaches the top edge; otherwise it is a thin row above the
 * whole sheet.
 */
export function WindowStrip({
  sidebarDocked,
  sidebarToggle,
  sidebarVisible,
  onToggleSidebar,
  workspaceArchived,
}: {
  sidebarDocked: boolean;
  /** The section has a browse sidebar the toggle can hide. */
  sidebarToggle: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  workspaceArchived: boolean;
}): JSX.Element {
  return (
    <div
      data-window-strip={sidebarDocked ? "sidebar" : "full"}
      className={
        sidebarDocked
          ? "drag-region absolute top-0 left-0 z-(--z-sticky) flex h-[calc(var(--window-strip-height)+var(--frame-padding,0px))] w-[calc(var(--frame-padding,0px)*2+var(--nav-rail-width)+var(--sidebar-width))] items-center gap-1 pl-[calc(var(--window-controls-width)+14px)]"
          : "drag-region relative flex h-[calc(var(--window-strip-height)+var(--frame-padding,0px))] shrink-0 items-center gap-1 pl-[calc(var(--window-controls-width)+14px)]"
      }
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
      {workspaceArchived ? (
        <span className="rounded-full bg-bg-elevated px-1.5 py-0.5 text-(length:--text-badge) uppercase tracking-wider text-text-muted">
          {t("ui.archived")}
        </span>
      ) : null}
    </div>
  );
}
