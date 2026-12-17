import { getCurrentUserId } from "@/features/session/current-user";

const STORAGE_PREFIX = "silverhand:onboarding:v1:";

export interface OnboardingRecord {
  dismissed: boolean;
  completed: boolean;
  firstMessageSent: boolean;
  /** Recorded once the viewer is observed missing a prerequisite step; existing
   *  veteran accounts that already have Computer + Agent + Project on first
   *  observation are silently marked completed so the guide never interrupts them. */
  seenIncomplete: boolean;
}

const DEFAULT_RECORD: OnboardingRecord = {
  dismissed: false,
  completed: false,
  firstMessageSent: false,
  seenIncomplete: false,
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const listeners = new Set<() => void>();
const createProjectListeners = new Set<() => void>();
const createAgentListeners = new Set<() => void>();
let pendingCreateAgent = false;
let snapshotVersion = 0;

function notify(): void {
  snapshotVersion += 1;
  for (const fn of listeners) {
    fn();
  }
}

function resolveStorage(override?: StorageLike): StorageLike | null {
  if (override) return override;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function onboardingStorageKey(userId: string | null | undefined): string {
  const scope = userId && userId.trim().length > 0 ? userId.trim() : "local";
  return `${STORAGE_PREFIX}${scope}`;
}

export function readOnboardingRecord(
  userId?: string | null,
  storage?: StorageLike,
): OnboardingRecord {
  const store = resolveStorage(storage);
  if (!store) return DEFAULT_RECORD;
  try {
    const raw = store.getItem(onboardingStorageKey(userId));
    if (!raw) return DEFAULT_RECORD;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_RECORD;
    const obj = parsed as Record<string, unknown>;
    return {
      dismissed: obj.dismissed === true,
      completed: obj.completed === true,
      firstMessageSent: obj.firstMessageSent === true,
      seenIncomplete: obj.seenIncomplete === true,
    };
  } catch {
    return DEFAULT_RECORD;
  }
}

export function patchOnboardingRecord(
  patch: Partial<OnboardingRecord>,
  userId?: string | null,
  storage?: StorageLike,
): OnboardingRecord {
  const current = readOnboardingRecord(userId, storage);
  const next: OnboardingRecord = {
    dismissed: patch.dismissed ?? current.dismissed,
    completed: patch.completed ?? current.completed,
    firstMessageSent: patch.firstMessageSent ?? current.firstMessageSent,
    seenIncomplete: patch.seenIncomplete ?? current.seenIncomplete,
  };
  if (
    next.dismissed === current.dismissed &&
    next.completed === current.completed &&
    next.firstMessageSent === current.firstMessageSent &&
    next.seenIncomplete === current.seenIncomplete
  ) {
    return current;
  }
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(onboardingStorageKey(userId), JSON.stringify(next));
    } catch {
      // Storage quota / private mode: ignore silently.
    }
  }
  notify();
  return next;
}

export function dismissOnboarding(userId?: string | null, storage?: StorageLike): void {
  patchOnboardingRecord({ dismissed: true }, userId, storage);
}

export function markOnboardingFirstMessageSent(
  userId: string | null | undefined = getCurrentUserId(),
  storage?: StorageLike,
): void {
  const current = readOnboardingRecord(userId, storage);
  if (current.firstMessageSent) return;
  patchOnboardingRecord({ firstMessageSent: true }, userId, storage);
}

export function subscribeOnboardingStorage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOnboardingStorageVersion(): number {
  return snapshotVersion;
}

/** Ask the Chat shell to open its Create Project dialog. */
export function requestCreateProject(): void {
  for (const fn of createProjectListeners) {
    fn();
  }
}

export function subscribeCreateProjectRequest(listener: () => void): () => void {
  createProjectListeners.add(listener);
  return () => {
    createProjectListeners.delete(listener);
  };
}

/** Ask the Members/Agent shell to open its Create Agent dialog. Buffered if
 *  the Members shell has not mounted yet during navigation. */
export function requestCreateAgent(): void {
  if (createAgentListeners.size > 0) {
    for (const fn of createAgentListeners) {
      fn();
    }
  } else {
    pendingCreateAgent = true;
  }
}

export function subscribeCreateAgentRequest(listener: () => void): () => void {
  createAgentListeners.add(listener);
  if (pendingCreateAgent) {
    pendingCreateAgent = false;
    listener();
  }
  return () => {
    createAgentListeners.delete(listener);
  };
}
