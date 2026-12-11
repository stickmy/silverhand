import dayjs from "dayjs";
import { memo, useState } from "react";
import {
  type MessageDto,
  type UserDto,
  readTaskSystemMetadata,
  readTaskSystemMetadataPartial,
} from "@silverhand/shared";
import { ChevronDownIcon } from "@/icons";
import { t } from "@/lib/i18n";
import {
  TASK_HISTORY_PREVIEW_COUNT,
  TaskHistoryList,
} from "@/features/tasks/components/task-history-section";
import { useTaskHistory } from "@/features/tasks/hooks/use-task-history";
import { SystemMessage } from "./system-message";
import type { ChannelReference } from "./channel-ref";
import type { WorkspaceChannelReference } from "./conversation-ref";
import { foldTaskRuns, summarizeStatusRun } from "../model/fold-task-runs";

/**
 * Activity cluster — renders a contiguous run of low-priority system
 * events (the `task_*` family) as a single muted narration strip rather
 * than as N independent message rows (PR-10). (`rename` / `session_cleared`
 * were removed from the clusterable set in #task:1145 — they render
 * standalone.)
 *
 * The grouping decision lives in `group-messages.ts`; this component
 * only paints the visual frame:
 *  - skip the avatar lane (the cluster's content aligns to the chat
 *    column, just like a real reply body) so the strip doesn't carry
 *    "this is N independent senders' rows" mass.
 *  - left rail (1px subtle) + 10px inset to give the strip a single
 *    anchor edge — this is what makes "this is one activity segment"
 *    legible after the per-row chrome is demoted.
 *  - tight inner stacking (2px row gap) so multi-event clusters look
 *    like one strip, not N stacked rows.
 *  - 7px outer margin so the strip detaches from real messages above
 *    and below it.
 *  - background is intentionally transparent — cards are reserved for
 *    info blocks (`schedule_fire`, context-card series, `mention_cc`,
 *    `onboarding`); a tinted cluster would compete with
 *    those and re-introduce the "everything is a card" density problem
 *    PR-10 is meant to undo.
 *
 * The per-row demotion (actor → muted, chip → transparent + outline,
 * pill → transparent + outline, dot → smaller) is handled entirely via
 * CSS scoped to `.system-activity-cluster` in `chrome.css`. This keeps
 * the per-subtype renderers in `system-message.tsx` unchanged — they
 * still know how to render standalone, and the cluster just borrows
 * their structured output and restyles it from the outside.
 */
export interface SystemActivityClusterProps {
  messages: MessageDto[];
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  onOpenConversationRef?: (id: string) => void;
  channelsByName?: Map<string, ChannelReference | null>;
  onOpenChannelRef?: (channelId: string) => void;
  humansByName?: Map<string, UserDto>;
}

export const SystemActivityCluster = memo(function SystemActivityCluster({
  messages,
  ...rowProps
}: SystemActivityClusterProps): JSX.Element {
  return (
    <div className="system-activity-cluster" data-system-activity-cluster={String(messages.length)}>
      {foldTaskRuns(messages).map((fold) => (
        <TaskEventFoldRow key={fold.key} events={fold.events} {...rowProps} />
      ))}
    </div>
  );
});

type RowProps = Omit<SystemActivityClusterProps, "messages">;

/** One task as one block: its latest line plus change / return counts,
 *  expanding into the task's full history timeline. */
function TaskEventFoldRow({ events, ...rowProps }: RowProps & { events: MessageDto[] }) {
  const [open, setOpen] = useState(false);
  const latest = events[events.length - 1]!;
  const taskId = readTaskSystemMetadata(latest.metadata)?.task_id ?? null;
  const statuses = events.flatMap((event) => {
    const meta = readTaskSystemMetadataPartial(event.metadata);
    return meta?.subtype === "task_status" ? [meta.task_status] : [];
  });
  const { changes, returns } = summarizeStatusRun(statuses);

  return (
    <div data-task-fold={open ? "open" : "closed"}>
      <div data-activity-row className="relative">
        <ActivityTime at={latest.created_at} />
        <SystemMessage message={latest} {...rowProps} />
        {changes > 1 ? (
          <span data-task-fold-count>{t("tasks.history.changes", { count: changes })}</span>
        ) : null}
        {returns > 0 ? (
          <span data-task-fold-count data-task-fold-returns>
            {t("tasks.history.returns", { count: returns })}
          </span>
        ) : null}
        {taskId ? (
          <button
            type="button"
            data-task-fold-toggle
            aria-expanded={open}
            aria-label={t("tasks.history.expand")}
            onClick={() => setOpen(!open)}
            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-text-muted hover:bg-bg-hover hover:text-text-primary focus-outline"
          >
            <ChevronDownIcon className="size-3" aria-hidden />
          </button>
        ) : null}
      </div>
      {open && taskId ? <TaskFoldTimeline taskId={taskId} /> : null}
    </div>
  );
}

export function TaskFoldTimeline({
  taskId,
  initialShowAll = false,
}: {
  taskId: string;
  initialShowAll?: boolean;
}): JSX.Element | null {
  const { data: entries } = useTaskHistory(taskId);
  const [showAll, setShowAll] = useState(initialShowAll);
  if (!entries || entries.length === 0) return null;

  const hasMore = entries.length > TASK_HISTORY_PREVIEW_COUNT;
  const list = (
    <TaskHistoryList
      entries={entries}
      limit={showAll || !hasMore ? undefined : TASK_HISTORY_PREVIEW_COUNT}
    />
  );

  return (
    <div data-task-fold-timeline data-task-fold-expanded={showAll && hasMore ? "all" : "preview"}>
      {showAll && hasMore ? <div data-task-fold-scroll>{list}</div> : list}
      {hasMore ? (
        <button
          type="button"
          data-task-fold-more
          onClick={() => setShowAll(!showAll)}
          className="w-fit cursor-pointer text-(length:--text-meta) text-text-muted underline-offset-2 hover:text-text-secondary hover:underline focus-outline"
        >
          {showAll
            ? t("tasks.history.showLess")
            : t("tasks.history.showAll", { count: entries.length })}
        </button>
      ) : null}
    </div>
  );
}

function ActivityTime({ at }: { at: number }): JSX.Element {
  const createdAt = dayjs(at);

  return (
    <time
      data-activity-time
      dateTime={createdAt.toISOString()}
      title={createdAt.format("YYYY-MM-DD HH:mm:ss")}
    >
      {createdAt.format("HH:mm")}
    </time>
  );
}
