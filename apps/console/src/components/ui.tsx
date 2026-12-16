import { useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { formatCompact, formatNumber, formatShortDate } from '@/lib/format';
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from './icons';

export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <section className={clsx('rounded-xl border border-(--c-border) bg-(--c-surface)', className)}>
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      className={clsx(
        'flex flex-wrap items-center justify-between gap-2 border-b border-(--c-border) px-5 py-3.5',
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-(--c-text)">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-xs text-(--c-text-muted)">{subtitle}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function StatCard({
  label,
  value,
  sublabel,
  tone = 'neutral',
}: {
  label: string;
  value: string | number;
  sublabel?: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger';
}): JSX.Element {
  const toneClass =
    tone === 'ok'
      ? 'text-(--c-ok)'
      : tone === 'warn'
        ? 'text-(--c-warn)'
        : tone === 'danger'
          ? 'text-(--c-danger)'
          : 'text-(--c-text)';

  return (
    <div className="rounded-xl border border-(--c-border) bg-(--c-surface) px-4 py-3.5">
      <div className="text-xs font-medium text-(--c-text-muted)">{label}</div>
      <div className={clsx('tabular mt-1.5 text-2xl font-semibold tracking-[-0.02em]', toneClass)}>
        {typeof value === 'number' ? formatCompact(value) : value}
      </div>
      {sublabel ? (
        <div className="mt-1 truncate text-[11px] text-(--c-text-muted)">{sublabel}</div>
      ) : null}
    </div>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  mono = false,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';
  mono?: boolean;
}): JSX.Element {
  const palette =
    tone === 'accent'
      ? 'bg-(--c-accent-soft) text-(--c-accent)'
      : tone === 'ok'
        ? 'bg-(--c-ok-soft) text-(--c-ok)'
        : tone === 'warn'
          ? 'bg-(--c-warn-soft) text-(--c-warn)'
          : tone === 'danger'
            ? 'bg-(--c-danger-soft) text-(--c-danger)'
            : 'bg-(--c-sunken) text-(--c-text-secondary)';

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium leading-4',
        palette,
        mono && 'font-mono-code',
      )}
    >
      {children}
    </span>
  );
}

export function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}): JSX.Element {
  return (
    <div className="inline-flex rounded-lg border border-(--c-border) bg-(--c-sunken) p-0.5">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            className={clsx(
              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              active
                ? 'bg-(--c-surface) text-(--c-text) shadow-xs'
                : 'text-(--c-text-muted) hover:text-(--c-text)',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}): JSX.Element {
  return (
    <label className="relative flex w-full max-w-xs items-center">
      <SearchIcon className="pointer-events-none absolute left-2.5 size-3.5 text-(--c-text-muted)" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-lg border border-(--c-border) bg-(--c-surface) py-1.5 pr-3 pl-8 text-xs text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
      />
    </label>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (next: number) => void;
}): JSX.Element | null {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  return (
    <div className="flex items-center justify-between border-t border-(--c-border) px-5 py-3 text-xs text-(--c-text-muted)">
      <span className="tabular">
        Showing {formatNumber(from)}–{formatNumber(to)} of {formatNumber(total)}
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex items-center gap-1 rounded-md border border-(--c-border) bg-(--c-surface) px-2 py-1 text-xs font-medium text-(--c-text-secondary) hover:bg-(--c-hover) disabled:opacity-40"
        >
          <ChevronLeftIcon className="size-3.5" />
          Prev
        </button>
        <span className="tabular px-1.5 text-xs">
          {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex items-center gap-1 rounded-md border border-(--c-border) bg-(--c-surface) px-2 py-1 text-xs font-medium text-(--c-text-secondary) hover:bg-(--c-hover) disabled:opacity-40"
        >
          Next
          <ChevronRightIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}): JSX.Element {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--c-danger)/25 bg-(--c-danger-soft) px-4 py-3 text-xs text-(--c-danger)"
    >
      <span>{message}</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md bg-(--c-surface) px-2.5 py-1 text-xs font-medium text-(--c-text) shadow-xs hover:bg-(--c-hover)"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
}: {
  title: string;
  description?: string;
}): JSX.Element {
  return (
    <div className="px-6 py-12 text-center">
      <div className="text-sm font-medium text-(--c-text-secondary)">{title}</div>
      {description ? <p className="mt-1 text-xs text-(--c-text-muted)">{description}</p> : null}
    </div>
  );
}

export function SkeletonBlock({ className }: { className?: string }): JSX.Element {
  return <div className={clsx('animate-pulse rounded-lg bg-(--c-sunken)', className)} />;
}

export interface ActivitySeriesPoint {
  date: string;
  primary: number;
  secondary?: number;
  meta?: string;
}

/** Crisp interactive stacked SVG bar chart with hover inspection. */
export function ActivityBarChart({
  data,
  primaryLabel,
  secondaryLabel,
  height = 196,
}: {
  data: readonly ActivitySeriesPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  height?: number;
}): JSX.Element {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (data.length === 0) {
    return <EmptyState title="No activity data" />;
  }

  const maxTotal = Math.max(1, ...data.map((d) => d.primary + (d.secondary ?? 0)));
  const active = hoveredIndex !== null ? (data[hoveredIndex] ?? null) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4 text-(--c-text-muted)">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-xs bg-(--c-series-human)" />
            {primaryLabel}
          </span>
          {secondaryLabel ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-xs bg-(--c-series-agent)" />
              {secondaryLabel}
            </span>
          ) : null}
        </div>
        <div className="tabular h-4 text-xs text-(--c-text-secondary)">
          {active ? (
            <span>
              <strong className="font-mono-code font-medium text-(--c-text)">{active.date}</strong>
              {' · '}
              {primaryLabel}: {formatNumber(active.primary)}
              {secondaryLabel && active.secondary !== undefined
                ? ` · ${secondaryLabel}: ${formatNumber(active.secondary)}`
                : ''}
              {active.meta ? ` · ${active.meta}` : ''}
            </span>
          ) : (
            <span className="text-(--c-text-muted)">Hover bars to inspect daily counts</span>
          )}
        </div>
      </div>

      <div
        className="relative flex w-full items-end gap-1 pt-2"
        style={{ height }}
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {/* Subtle horizontal reference gridlines */}
        <div className="pointer-events-none absolute inset-x-0 top-2 bottom-6 flex flex-col justify-between">
          <div className="border-t border-dashed border-(--c-border)" />
          <div className="border-t border-dashed border-(--c-border)" />
          <div className="border-t border-(--c-border)" />
        </div>

        {data.map((point, index) => {
          const secondary = point.secondary ?? 0;
          const total = point.primary + secondary;
          const totalPct = total > 0 ? Math.max(3, (total / maxTotal) * 100) : 0;
          const primaryShare = total > 0 ? (point.primary / total) * 100 : 0;
          const isHovered = hoveredIndex === index;
          const showTick =
            index === 0 || index === data.length - 1 || index === Math.floor(data.length / 2);

          return (
            <div
              key={point.date}
              onMouseEnter={() => setHoveredIndex(index)}
              className="group relative flex h-full flex-1 flex-col items-center justify-end pb-6"
            >
              <div className="relative flex h-full w-full items-end justify-center">
                {total > 0 ? (
                  <div
                    className={clsx(
                      'flex w-full max-w-[18px] flex-col justify-end overflow-hidden rounded-t-[3px] transition-opacity',
                      hoveredIndex !== null && !isHovered && 'opacity-45',
                    )}
                    style={{ height: `${totalPct}%` }}
                  >
                    {secondary > 0 ? (
                      <div
                        className="w-full bg-(--c-series-agent)"
                        style={{ height: `${100 - primaryShare}%` }}
                      />
                    ) : null}
                    {point.primary > 0 ? (
                      <div
                        className="w-full bg-(--c-series-human)"
                        style={{ height: `${primaryShare}%` }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <div className="h-[2px] w-full max-w-[18px] rounded-full bg-(--c-border)" />
                )}
              </div>
              {showTick ? (
                <span className="font-mono-code absolute bottom-0 text-[10px] whitespace-nowrap text-(--c-text-muted)">
                  {formatShortDate(point.date)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
