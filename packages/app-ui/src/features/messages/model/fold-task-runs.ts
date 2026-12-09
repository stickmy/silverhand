import { type MessageDto, readTaskSystemMetadataPartial } from "@silverhand/shared";

export interface TaskEventFold {
  /** Stable React key: the run's first event. */
  key: string;
  /** Oldest first; the last one is what the folded line shows. */
  events: MessageDto[];
}

/** Splits an activity run into one fold per task, placed where the task last
 *  appears. An event that names no task stands alone. */
export function foldTaskRuns(messages: readonly MessageDto[]): TaskEventFold[] {
  const folds: TaskEventFold[] = [];
  const byTask = new Map<number, TaskEventFold>();

  for (const message of messages) {
    const task = readTaskSystemMetadataPartial(message.metadata)?.task_number ?? null;
    const existing = task === null ? undefined : byTask.get(task);
    if (existing) {
      existing.events.push(message);
      folds.splice(folds.indexOf(existing), 1);
      folds.push(existing);
    } else {
      const fold = { key: message.id, events: [message] };
      if (task !== null) byTask.set(task, fold);
      folds.push(fold);
    }
  }

  return folds;
}

const STATUS_RANK: Record<string, number> = {
  todo: 0,
  in_progress: 1,
  in_review: 2,
  done: 3,
  closed: 3,
};

/** Status changes and how many of them moved the task back (e.g. review → in progress). */
export function summarizeStatusRun(statuses: readonly string[]): {
  changes: number;
  returns: number;
} {
  let returns = 0;
  for (let i = 1; i < statuses.length; i += 1) {
    if ((STATUS_RANK[statuses[i]!] ?? 0) < (STATUS_RANK[statuses[i - 1]!] ?? 0)) returns += 1;
  }
  return { changes: statuses.length, returns };
}

/** 1-based round of each entry: every re-entry into `in_progress` starts a new one. */
export function progressRounds(statuses: readonly (string | null)[]): (number | null)[] {
  let round = 0;
  return statuses.map((status) => {
    if (status !== "in_progress") return null;
    round += 1;
    return round;
  });
}
