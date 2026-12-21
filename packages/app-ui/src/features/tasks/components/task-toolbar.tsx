import { PlusIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { TaskFilterBar, FILTER_ROW_TRIGGER_BOX, type TaskFilterBarProps } from "./task-filter-bar";
import { t } from "@/lib/i18n";

/** Global and conversation boards share the entire responsive toolbar. Without
 * `onCreate` the row holds filters only (the page or side-panel header puts New
 * task elsewhere). Wrapping and narrow inset track this toolbar's own width via
 * `@container task-toolbar` in `task-board-columns.css`. */
export function TaskToolbar({
  onCreate,
  ...filters
}: TaskFilterBarProps & { onCreate?: () => void }) {
  return (
    <div data-task-board-toolbar-host className="shrink-0">
      <div
        data-task-board-toolbar
        className="flex items-center gap-2 border-b border-border-subtle px-(--pane-inset) py-2"
      >
        <TaskFilterBar {...filters} />
        {onCreate ? (
          <Button
            type="button"
            variant="primary"
            data-task-create
            className={`shrink-0 gap-1.5 ${FILTER_ROW_TRIGGER_BOX}`}
            onClick={onCreate}
          >
            <PlusIcon className="size-3.5" />
            {t("tasks.newTask")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
