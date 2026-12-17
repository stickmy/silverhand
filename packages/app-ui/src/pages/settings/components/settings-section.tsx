import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import "./settings-section.css";

const SETTINGS_PAGE_WIDTH = {
  /** Key-value settings forms where left labels stay paired with right controls. */
  default: "max-w-2xl",
  /** Long-form reading panes (e.g. Changelog), aligned with the chat reading measure. */
  wide: "max-w-300",
} as const;

export type SettingsPageWidth = keyof typeof SETTINGS_PAGE_WIDTH;

/** Scrollable single-column body shared by every Settings detail pane. */
export function SettingsPage({
  children,
  className,
  width = "default",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  width?: SettingsPageWidth;
} & React.HTMLAttributes<HTMLElement>): JSX.Element {
  return (
    <section
      data-settings-page
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-y-auto px-(--space-surface) py-(--space-surface) sm:px-(--space-section) sm:py-(--space-section)",
        className,
      )}
      {...rest}
    >
      <div
        className={cn(
          "mx-auto flex w-full min-w-0 flex-col gap-(--space-section)",
          SETTINGS_PAGE_WIDTH[width],
        )}
      >
        {children}
      </div>
    </section>
  );
}

/** Labelled settings section: an outside section label above a grouped surface,
 *  with an optional footer for status banners or validation copy. */
export function SettingsSection({
  id,
  label,
  footer,
  children,
}: {
  id?: string;
  label?: string;
  footer?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <section id={id} className="flex min-w-0 scroll-mt-(--space-section) flex-col">
      {label ? (
        <h3
          data-settings-section-label
          className="px-1 pb-(--space-item) text-[13px] font-semibold text-text-secondary"
        >
          {label}
        </h3>
      ) : null}
      <div className="min-w-0">{children}</div>
      {footer ? <div className="px-1 pt-(--space-item)">{footer}</div> : null}
    </section>
  );
}

/** Inset grouped card that holds one or more `SettingsRow` entries. */
export function SettingsGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      data-settings-group
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-(--card-radius) border border-border-subtle bg-[color-mix(in_srgb,var(--text-primary)_2.8%,var(--bg-base))]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Standard row inside a `SettingsGroup`: left label + optional description,
 *  right control. Pass `stack` for multi-band rows (e.g. font presets + preview)
 *  or `wrapMobile` when the right control needs full width on narrow viewports. */
export function SettingsRow({
  label,
  description,
  htmlFor,
  control,
  stack = false,
  wrapMobile = false,
  className,
  children,
}: {
  label?: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  stack?: boolean;
  wrapMobile?: boolean;
  className?: string;
  children?: ReactNode;
}): JSX.Element {
  if (stack) {
    return (
      <div
        data-settings-row
        className={cn(
          "flex min-w-0 flex-col gap-(--space-group) px-(--space-surface) py-(--space-group)",
          className,
        )}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      data-settings-row
      className={cn(
        "flex min-h-12 min-w-0 gap-(--space-group) px-(--space-surface) py-(--space-group)",
        wrapMobile
          ? "flex-col items-stretch sm:flex-row sm:items-center sm:justify-between sm:gap-(--space-surface)"
          : "items-center justify-between gap-(--space-surface)",
        className,
      )}
    >
      {children ?? (
        <>
          <div className="min-w-0 flex-1">
            {label ? (
              htmlFor ? (
                <label
                  htmlFor={htmlFor}
                  className="block text-sm font-semibold leading-snug text-text-primary"
                >
                  {label}
                </label>
              ) : (
                <div className="text-sm font-semibold leading-snug text-text-primary">{label}</div>
              )
            ) : null}
            {description ? (
              <p className="mt-0.5 text-xs leading-snug text-text-muted">{description}</p>
            ) : null}
          </div>
          {control ? (
            <div
              className={cn(
                "flex shrink-0 items-center gap-(--space-item)",
                wrapMobile && "w-full sm:w-auto sm:justify-end",
              )}
            >
              {control}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
