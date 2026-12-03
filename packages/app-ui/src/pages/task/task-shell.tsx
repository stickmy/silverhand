import type { TaskFilters } from "@/features/tasks/model/task-filters";
import { readTaskFilters, writeTaskFilters } from "@/features/tasks/model/task-filters-memory";
import { SectionLayer } from "@/components/layout/section-layer";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCompactLayout } from "@/navigation/layout";
import { useNavigationDriver } from "@/navigation/provider";
import { TaskDetailPanel } from "@/features/tasks/components/task-detail-panel";
import { useNav, useRouteState } from "@/router";
import { TaskDetailDialog } from "@/pages/task/components/task-detail-dialog";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { resolveTaskDetail } from "@/features/tasks/model/task-detail-surface";
import { TaskBoard } from "./task-board";

export function TaskShell({
  onJump,
  mounted = true,
  visible = true,
}: {
  onJump: (target: MessageJumpTarget) => boolean;
  mounted?: boolean;
  visible?: boolean;
}) {
  const [filters, setStoredFilters] = useState<TaskFilters>(readTaskFilters);
  const setFilters = useCallback((next: TaskFilters) => {
    setStoredFilters(next);
    writeTaskFilters(next);
  }, []);
  const route = useRouteState();
  const nav = useNav();
  const openTaskRef = useRef(nav.openTask);
  openTaskRef.current = nav.openTask;

  const openTask = useCallback((taskId: string) => openTaskRef.current(taskId), []);
  const task = resolveTaskDetail(route);
  const taskId = task?.surface === "dialog" ? task.id : null;
  const compact = useCompactLayout();
  const { registerLeaveGuard } = useNavigationDriver();
  const editingRef = useRef(false);
  const [editing, setEditingState] = useState(false);
  const setEditing = useCallback((nextEditing: boolean) => {
    editingRef.current = nextEditing;
    setEditingState(nextEditing);
  }, []);
  const pageTaskId = compact ? taskId : null;

  useEffect(() => {
    if (!pageTaskId) {
      return;
    }
    return registerLeaveGuard(() => !editingRef.current);
  }, [registerLeaveGuard, pageTaskId, editing]);

  if (!mounted) return null;

  // Compact presents the task as a pushed page; the page stack keeps the board
  // beneath it.
  if (compact) {
    return (
      <SectionLayer visible={visible}>
        {pageTaskId ? (
          <TaskDetailPanel
            key={pageTaskId}
            taskId={pageTaskId}
            onEditingChange={setEditing}
            onJump={(target) => {
              if (!onJump(target)) {
                nav.closeTask();
              }
            }}
          />
        ) : (
          <TaskBoard filters={filters} onFiltersChange={setFilters} onOpenTask={openTask} />
        )}
      </SectionLayer>
    );
  }

  return (
    <SectionLayer visible={visible}>
      <TaskBoard filters={filters} onFiltersChange={setFilters} onOpenTask={openTask} />
      <TaskDetailDialog
        taskId={taskId}
        onOpenChange={(open) => {
          if (!open) {
            nav.closeTask();
          }
        }}
        onJump={(target) => {
          // A successful jump already replaces the task URL; closing again would undo it.
          if (!onJump(target)) {
            nav.closeTask();
          }
        }}
      />
    </SectionLayer>
  );
}
