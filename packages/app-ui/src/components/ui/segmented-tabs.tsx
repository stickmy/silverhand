import { cn } from "@/lib/cn";

export interface SegmentedTabItem<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/**
 * Shared segmented tab control styled through the theme `[data-panel-tabs]`
 * hook in `surfaces.css` (which owns container and segment radii per theme).
 */
export function SegmentedTabs<T extends string>({
  items,
  value,
  onValueChange,
  ariaLabel,
  size = "md",
  className,
}: {
  items: readonly SegmentedTabItem<T>[];
  value: T;
  onValueChange: (next: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  className?: string;
}): JSX.Element {
  return (
    <div
      data-panel-tabs
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex shrink-0 items-stretch gap-0.5 border-[length:var(--control-border-width)] border-border bg-bg-floating p-0.5",
        size === "sm"
          ? "scrollbar-hide min-w-0 max-w-full overflow-x-auto text-(length:--text-meta)"
          : "h-8 text-xs",
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onValueChange(item.value)}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap transition-colors focus-outline",
              size === "sm" ? "px-2 py-0.5" : "px-2.5",
              selected
                ? "bg-chip-selected font-medium text-text-chip-selected"
                : "text-text-secondary hover:text-text-primary",
            )}
          >
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 ? (
              <span className="tabular-nums opacity-70">{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
