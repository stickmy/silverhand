import type { ChangelogEntryDto } from '@silverhand/shared';
import { useSyncExternalStore } from 'react';

const SEEN_VERSIONS_KEY = 'silverhand:changelog-seen-versions';
const MAX_CACHED_VERSIONS = 64;

const listeners = new Set<() => void>();
let memorySeen: Set<string> | null = null;
let snapshotVersion = 0;

function readStorage(): Set<string> {
  if (memorySeen !== null) return memorySeen;
  const loaded = new Set<string>();
  try {
    const raw = localStorage.getItem(SEEN_VERSIONS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) {
            loaded.add(item.trim());
          }
        }
      }
    }
  } catch {
    // Unavailable or corrupted storage — fall back to session memory.
  }
  memorySeen = loaded;
  return loaded;
}

function writeStorage(set: Set<string>): void {
  try {
    const list = Array.from(set).slice(-MAX_CACHED_VERSIONS);
    localStorage.setItem(SEEN_VERSIONS_KEY, JSON.stringify(list));
  } catch {
    // Quota / disabled storage — in-memory set still holds for this session.
  }
}

function notify(): void {
  snapshotVersion += 1;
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

/** Whether the user has already viewed or dismissed the changelog notice for `version`. */
export function hasSeenChangelogVersion(version: string): boolean {
  const normalized = version.trim();
  if (!normalized) return true;
  return readStorage().has(normalized);
}

/** Persist that `version` has been viewed or dismissed on this device. */
export function markChangelogVersionSeen(version: string): void {
  const normalized = version.trim();
  if (!normalized) return;
  const current = readStorage();
  if (current.has(normalized)) return;
  current.add(normalized);
  writeStorage(current);
  notify();
}

/** Reactive subscription to device-level seen changelog state. */
export function useChangelogSeenRevision(): number {
  return useSyncExternalStore(
    subscribe,
    () => snapshotVersion,
    () => 0,
  );
}

/**
 * Pick the published changelog entry matching the running app's exact `currentVersion`,
 * or `null` when none exists or the user has already seen/dismissed it.
 * Prefers a platform-specific entry (`desktop` / `ios`) over an `'all'` entry if both exist.
 */
export function findPendingChangelogForVersion(
  entries: readonly ChangelogEntryDto[],
  currentVersion: string | null,
): ChangelogEntryDto | null {
  const target = currentVersion?.trim() ?? '';
  if (!target || hasSeenChangelogVersion(target)) return null;

  let fallbackAll: ChangelogEntryDto | null = null;
  for (const entry of entries) {
    if (entry.status !== 'published') continue;
    if (entry.version.trim() !== target) continue;
    if (entry.platform !== 'all') return entry;
    fallbackAll ??= entry;
  }
  return fallbackAll;
}
