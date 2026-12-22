import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { paneChrome } from "./pane-chrome";

interface SidebarProps {
  /** `data-sidebar` value. The per-theme sidebar painting (carrier ground,
   *  ink ladder, row sticker states) keys on this ancestor, so every section's
   *  list gets it for free — the reason these are real `aside[data-sidebar]`
   *  islands and not look-alikes. */
  name: string;
  /** aria-label for the sidebar landmark, when the section wants one. */
  label?: string;
  /** Sidebar column width as a CSS value (`var(--sidebar-width)` /
   *  `var(--activity-list-width)`). Ignored when `fill` is set. */
  width?: string;
  /** The sidebar fills the whole content area (flex-1) with no page or
   *  splitter beside it — Activity's no-channel state, where the list IS the
   *  section. Off by default: a fixed-width column with the page to its right. */
  fill?: boolean;
  /** Content inside the sidebar `aside` — a `<nav>`, a list. The aside owns the
   *  pane chrome + `overflow: hidden`; scrolling lives on the consumer's inner
   *  `<nav>`. */
  sidebar: ReactNode;
  /** Large heading atop a docked sidebar, with `actions` at its right. */
  title?: string;
  actions?: ReactNode;
  /** Column divider between sidebar and page. Only Activity has one today
   *  (its list resizes against the conversation); the fixed-width sections
   *  read a width var resized elsewhere, so they pass nothing. */
  splitter?: ReactNode;
  /** The page / detail column(s) to the right of the sidebar. */
  children?: ReactNode;
}

export function Sidebar({
  name,
  label,
  width,
  fill = false,
  sidebar,
  title,
  actions,
  splitter,
  children,
}: SidebarProps): JSX.Element {
  return (
    <>
      <aside
        data-panel="sidebar"
        data-sidebar={name}
        aria-label={label}
        className={cn(
          "flex h-full flex-col px-(--sidebar-inset) py-1.5",
          fill ? "min-w-0 flex-1" : "shrink-0",
        )}
        style={{ ...paneChrome, overflow: "hidden", width: fill ? undefined : width }}
      >
        {fill || !title ? null : (
          <div data-sidebar-header className="flex h-10 shrink-0 items-center gap-1 pr-0.5 pl-2.5">
            <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-text-primary">
              {title}
            </h2>
            {actions}
          </div>
        )}
        {sidebar}
      </aside>
      {splitter}
      {children}
    </>
  );
}

export interface SidebarHeaderButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> {
  label: string;
  /** Toggle state for filter-like header actions. Omit for plain command buttons. */
  active?: boolean;
  children: ReactNode;
}

/** An icon action in the sidebar title row. */
export const SidebarHeaderButton = forwardRef<HTMLButtonElement, SidebarHeaderButtonProps>(
  function SidebarHeaderButton({ label, active, onClick, children, className, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-pressed={active}
        data-active={active || undefined}
        title={label}
        className={cn(
          "no-drag flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) transition-colors focus-outline",
          active
            ? "bg-text-primary/[0.1] text-text-primary"
            : "text-text-muted hover:bg-text-primary/[0.06] hover:text-text-primary",
          className,
        )}
        {...rest}
      >
        {children}
      </button>
    );
  },
);
