import { useSyncExternalStore } from "react";
import type { RowBadge } from "@/features/attention/attention-mode";

/**
 * Session-only "Unread only" filter for the desktop Chats sidebar.
 *
 * Kept in memory (deliberately NOT persisted to `localStorage`) so reopening
 * or reloading the app always returns to the full chat list instead of hiding
 * channels behind a forgotten filter. Shared via a module store so the docked
 * sidebar and the nav-rail hover peek stay in sync.
 */
let unreadOnly = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return unreadOnly;
}

export function setSidebarUnreadOnly(next: boolean): void {
  if (next === unreadOnly) {
    return;
  }
  unreadOnly = next;
  emit();
}

export function toggleSidebarUnreadOnly(): void {
  setSidebarUnreadOnly(!unreadOnly);
}

export function useSidebarUnreadOnly(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Whether a sidebar conversation row survives the "Unread only" filter:
 * - Unmuted (`loud`) unread rows always survive; muted (`quiet`) rows do not.
 * - The currently selected row always survives so clicking an unread row does
 *   not make it vanish out from under the cursor when marked read.
 */
export function matchesUnreadFilter(badge: RowBadge | null, selected: boolean): boolean {
  return selected || badge?.tier === "loud";
}

/**
 * Filter a list of sidebar rows under the "Unread only" toggle while keeping
 * the exact original order.
 */
export function filterUnreadRows<T>(
  rows: readonly T[],
  opts: {
    unreadOnly: boolean;
    badgeOf: (row: T) => RowBadge | null;
    isSelected: (row: T) => boolean;
  },
): T[] {
  if (!opts.unreadOnly) {
    return [...rows];
  }
  return rows.filter((row) => matchesUnreadFilter(opts.badgeOf(row), opts.isSelected(row)));
}
