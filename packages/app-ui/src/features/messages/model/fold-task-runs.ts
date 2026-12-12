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

/** 1-based round of each entry: every re-entry into `in_progress` starts a new one. */
export function progressRounds(statuses: readonly (string | null)[]): (number | null)[] {
  let round = 0;
  return statuses.map((status) => {
    if (status !== "in_progress") return null;
    round += 1;
    return round;
  });
}
