import { paneChrome } from "@/components/layout/pane-chrome";
import { FilterIcon, PlusIcon, TaskIcon } from "@/icons";
import { iconMarkup, useNativeBarPlatform } from "@/components/layout/native-page-bar";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import type { TaskBoardContainer } from "@/features/tasks/model/task-container";
import { TaskBoardColumns } from "@/features/tasks/components/task-board-columns";
import { TaskToolbar } from "@/features/tasks/components/task-toolbar";
import { CreateTaskDialog } from "@/features/tasks/components/create-task-dialog";
import { t } from "@/lib/i18n";
import { useChannelTasksBoard } from "./channel-view/channel-tasks-tab";

export interface ChannelTasksPanelProps {
  container: TaskBoardContainer;
  /** Parent channel title, shown as the native bar subtitle. */
  parentTitle?: string | null;
  onClose: () => void;
  /** Drill into one task inside the same pane (`DrillInPane`), so Back returns
   *  to the list's scroll position. */
  onOpenTask: (taskId: string) => void;
}

/**
 * Right-pane Tasks list for one conversation, mirroring `ChannelThreadsPanel`
 * and `ChannelAttachmentsPanel`. Shares all board state, filters, and creation
 * logic with `ChannelTasksTab` via {@link useChannelTasksBoard}.
 *
 * Responsive layout:
 *  - Web / wide native: `+` (New task) lives in `SidePanelHeader` so the filter
 *    toolbar holds only the three compact chips (Assignee / From / Created) on
 *    one row down to minimum pane width (300px), and `TaskBoardColumns` adapts
 *    its row density via `@container tasks-board`.
 *  - Compact native (iPhone): filter sheet + create actions lift into the
 *    native bar and the web toolbar hides, matching `ChannelTasksTab`.
 */
export function ChannelTasksPanel({
  container,
  parentTitle,
  onClose,
  onOpenTask,
}: ChannelTasksPanelProps): JSX.Element {
  const board = useChannelTasksBoard(container);
  const compactNativeSheet = useNativeBarPlatform() && board.filterSheet.available;

  const nativeActions = [
    [
      ...(compactNativeSheet
        ? [
            {
              id: "task-filter",
              label: t("tasks.filterTasks"),
              icon: iconMarkup(FilterIcon),
              dot: board.filterSheet.filtered,
            },
          ]
        : []),
      {
        id: "task-create",
        label: t("tasks.newTask"),
        icon: iconMarkup(PlusIcon),
      },
    ],
  ];

  const headerCreateAction = (
    <button
      type="button"
      data-sticker
      data-sticker-size="md"
      data-sticker-tone="neutral"
      onClick={board.openCreate}
      aria-label={t("tasks.newTask")}
      title={t("tasks.newTask")}
      className="flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
    >
      <PlusIcon className="size-3.5" aria-hidden />
    </button>
  );

  return (
    <aside
      data-panel="side"
      data-pane="tasks-list"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={paneChrome}
    >
      <SidePanelHeader
        onClose={onClose}
        actions={headerCreateAction}
        nativeIdentity={{ kind: "glyph", icon: iconMarkup(TaskIcon) }}
        nativeFloating={false}
        nativeBar={{
          title: t("conversationShell.tasks"),
          subtitle: parentTitle ? `#${parentTitle}` : undefined,
          titleAction: null,
          actions: nativeActions,
          tabs: null,
          addTabs: null,
        }}
        nativeHandlers={{
          action: ({ id }) => {
            if (id === "task-filter") {
              board.filterSheet.open();
            } else if (id === "task-create") {
              board.openCreate();
            }
          },
        }}
      >
        <SidePanelHeaderTitle
          icon={<TaskIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />}
          title={t("conversationShell.tasks")}
        />
      </SidePanelHeader>

      {compactNativeSheet ? null : <TaskToolbar {...board.filterInput} />}

      <TaskBoardColumns
        columns={board.columns}
        counts={board.counts}
        window={board.columnWindow}
        isCollapsed={board.isCollapsed}
        onToggleCollapse={board.toggleCollapse}
        onGrow={board.growColumn}
        onOpenTask={onOpenTask}
        onStatusChange={(taskId, status) => board.updateStatus.mutate({ taskId, status })}
      />

      <CreateTaskDialog
        open={board.createOpen}
        onOpenChange={board.setCreateOpen}
        target={board.createTarget}
        onSubmit={board.submitCreate}
      />
    </aside>
  );
}
