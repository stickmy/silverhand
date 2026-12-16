import type { ReactNode } from 'react';
import { clsx } from 'clsx';
import {
  FleetIcon,
  LockIcon,
  MoonIcon,
  OverviewIcon,
  RefreshIcon,
  SunIcon,
  SystemIcon,
  UsersIcon,
  WorkspacesIcon,
} from './icons';

export type ConsoleSectionId = 'overview' | 'users' | 'workspaces' | 'fleet' | 'system';

export interface ConsoleNavItem {
  id: ConsoleSectionId;
  label: string;
  description: string;
  icon: (props: { className?: string }) => JSX.Element;
}

export const CONSOLE_NAV_ITEMS: readonly ConsoleNavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Platform totals, activity trends, and runtime distribution',
    icon: OverviewIcon,
  },
  {
    id: 'users',
    label: 'Users',
    description: 'User activity ranking, search, and per-user drill-down',
    icon: UsersIcon,
  },
  {
    id: 'workspaces',
    label: 'Workspaces',
    description: 'Regular workspaces, channel counts, and window activity',
    icon: WorkspacesIcon,
  },
  {
    id: 'fleet',
    label: 'Agents & Computers',
    description: 'Registered hosts, daemon status, and agent runtimes',
    icon: FleetIcon,
  },
  {
    id: 'system',
    label: 'System',
    description: 'Protocol epochs, inbox delivery health, schedules, and storage',
    icon: SystemIcon,
  },
];

export function ConsoleShell({
  section,
  onSelectSection,
  theme,
  onToggleTheme,
  onRefresh,
  isRefreshing,
  onLock,
  children,
}: {
  section: ConsoleSectionId;
  onSelectSection: (section: ConsoleSectionId) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onLock: () => void;
  children: ReactNode;
}): JSX.Element {
  const activeItem = CONSOLE_NAV_ITEMS.find((item) => item.id === section) ?? CONSOLE_NAV_ITEMS[0]!;

  return (
    <div className="flex min-h-screen flex-col bg-(--c-bg) md:flex-row">
      {/* Sidebar */}
      <aside className="flex shrink-0 flex-col border-b border-(--c-border) bg-(--c-surface) md:sticky md:top-0 md:h-screen md:w-58 md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b border-(--c-border) px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex size-7 items-center justify-center rounded-lg bg-(--c-accent) text-xs font-bold tracking-tight text-white">
              SH
            </span>
            <div className="leading-tight">
              <div className="text-[13px] font-semibold tracking-[-0.01em] text-(--c-text)">
                Silverhand
              </div>
              <div className="text-[11px] text-(--c-text-muted)">Operator Console</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-(--c-ok-soft) px-2 py-0.5 text-[10px] font-medium text-(--c-ok)">
            <span className="size-1.5 rounded-full bg-(--c-ok)" />
            Live
          </span>
        </div>

        <nav
          aria-label="Console sections"
          className="flex gap-1 overflow-x-auto px-2.5 py-2 md:flex-1 md:flex-col md:overflow-y-auto md:py-3"
        >
          <div className="hidden px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-(--c-text-muted) uppercase md:block">
            Observability
          </div>
          {CONSOLE_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSection(item.id)}
                className={clsx(
                  'flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors',
                  active
                    ? 'bg-(--c-accent-soft) text-(--c-accent)'
                    : 'text-(--c-text-secondary) hover:bg-(--c-hover) hover:text-(--c-text)',
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden border-t border-(--c-border) p-3 md:flex md:items-center md:justify-between md:gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-(--c-text-secondary) hover:bg-(--c-hover) hover:text-(--c-text)"
          >
            {theme === 'dark' ? (
              <SunIcon className="size-3.5" />
            ) : (
              <MoonIcon className="size-3.5" />
            )}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button
            type="button"
            onClick={onLock}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-(--c-text-secondary) hover:bg-(--c-danger-soft) hover:text-(--c-danger)"
          >
            <LockIcon className="size-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-(--c-border) bg-(--c-bg)/90 px-5 py-3.5 backdrop-blur-md md:px-8">
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-[-0.02em] text-(--c-text)">
              {activeItem.label}
            </h1>
            <p className="text-xs text-(--c-text-muted)">{activeItem.description}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-(--c-border) bg-(--c-surface) px-3 py-1.5 text-xs font-medium text-(--c-text-secondary) transition-colors hover:bg-(--c-hover) hover:text-(--c-text) disabled:opacity-50"
            >
              <RefreshIcon className={clsx('size-3.5', isRefreshing && 'animate-spin')} />
              <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="inline-flex items-center justify-center rounded-lg border border-(--c-border) bg-(--c-surface) p-1.5 text-(--c-text-secondary) hover:bg-(--c-hover) md:hidden"
            >
              {theme === 'dark' ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
            </button>
            <button
              type="button"
              onClick={onLock}
              aria-label="Lock console"
              className="inline-flex items-center justify-center rounded-lg border border-(--c-border) bg-(--c-surface) p-1.5 text-(--c-text-secondary) hover:bg-(--c-danger-soft) hover:text-(--c-danger) md:hidden"
            >
              <LockIcon className="size-4" />
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-6 md:px-8">{children}</main>
      </div>
    </div>
  );
}
