import type { JSX, ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface EmptyStateAction {
  label: string;
  onClick: () => void;
}

export interface EmptyStateProps {
  /** Primary description text centered inside the lower overlapping card. */
  title: ReactNode;
  /** Optional secondary detail line directly beneath `title`. */
  description?: ReactNode;
  /** Optional action stacked vertically beneath the text inside the lower card. */
  action?: EmptyStateAction | ReactNode;
  /** `compact` fits narrow sidebars and popovers; `default` fits main panes. */
  size?: "compact" | "default";
  /**
   * Expand to fill the remaining height of a flex-column pane/sidebar and
   * place the card at optical vertical center (~1:2 top/bottom space ratio,
   * compensating for headers or pinned rows above).
   */
  fill?: boolean;
  className?: string;
}

function isEmptyStateAction(value: EmptyStateProps["action"]): value is EmptyStateAction {
  return (
    typeof value === "object" &&
    value !== null &&
    "label" in value &&
    "onClick" in value &&
    typeof (value as EmptyStateAction).label === "string" &&
    typeof (value as EmptyStateAction).onClick === "function"
  );
}

/**
 * Shared two-layer stacked empty state used across sidebars, lists, and panels.
 *
 * Anatomy: a slightly narrower recessed upper rectangle (with faint placeholder
 * bars hinting at list content) overlapped along its bottom edge by a slightly
 * wider opaque foreground rectangle carrying centered copy and an optional
 * vertically stacked action — zero blurry drop shadows; depth comes strictly
 * from opaque tonal stepping and restrained edges.
 */
export function EmptyState({
  title,
  description,
  action,
  size = "default",
  fill = false,
  className,
}: EmptyStateProps): JSX.Element {
  const compact = size === "compact";
  const hasAction = action !== undefined && action !== null && action !== false;

  const renderedAction = isEmptyStateAction(action) ? (
    <button
      type="button"
      onClick={action.onClick}
      className="inline-flex h-6 items-center justify-center rounded-(--control-radius) bg-text-primary/[0.08] px-2.5 text-[11px] font-medium leading-none text-text-primary transition-colors hover:bg-text-primary/[0.14] focus-outline"
    >
      {action.label}
    </button>
  ) : (
    action
  );

  return (
    <div
      data-empty-state
      data-empty-state-size={size}
      data-empty-state-fill={fill ? "" : undefined}
      className={cn(
        "flex w-full flex-col items-center",
        fill
          ? "min-h-36 flex-1 before:flex-1 before:content-[''] after:flex-[2] after:content-['']"
          : "justify-center",
        fill
          ? compact
            ? "px-(--space-tight) py-(--space-surface)"
            : "px-(--space-surface) py-(--space-section)"
          : compact
            ? "px-(--space-tight) py-(--space-section)"
            : "px-(--space-surface) py-12",
        className,
      )}
    >
      <div
        data-empty-state-stack
        className={cn(
          "flex w-full shrink-0 flex-col items-center",
          compact ? "max-w-[240px]" : "max-w-[276px]",
        )}
      >
        <div
          aria-hidden="true"
          data-empty-state-back
          className={cn(
            "flex w-[88%] items-start gap-1.5 rounded-(--card-radius) px-3 pt-2.5",
            compact ? "h-8" : "h-8.5",
          )}
        >
          <span className="mt-px size-1.5 shrink-0 rounded-full bg-text-primary/[0.1]" />
          <span className="mt-[2px] h-1 w-[46%] rounded-full bg-text-primary/[0.08]" />
          <span className="mt-[2px] ml-auto h-1 w-[15%] rounded-full bg-text-primary/[0.05]" />
        </div>

        <div
          data-empty-state-front
          className={cn(
            "relative z-[1] -mt-2.5 flex w-full flex-col items-center justify-center rounded-(--card-radius) text-center",
            hasAction
              ? compact
                ? "gap-(--space-item) px-(--space-group) py-(--space-group)"
                : "gap-(--space-item) px-(--space-surface) py-(--space-group)"
              : compact
                ? "gap-(--space-tight) px-(--space-group) py-(--space-group)"
                : "gap-(--space-tight) px-(--space-surface) py-(--space-group)",
          )}
        >
          <p className={cn("leading-snug text-text-muted", compact ? "text-xs" : "text-[13px]")}>
            {title}
          </p>
          {description ? (
            <p className="text-[11px] leading-snug text-text-muted/75">{description}</p>
          ) : null}
          {hasAction ? renderedAction : null}
        </div>
      </div>
    </div>
  );
}
