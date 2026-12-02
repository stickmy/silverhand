import * as Select from "@radix-ui/react-select";
import dayjs from "dayjs";
import { ChevronDownIcon, ClockIcon } from "@/icons";
import {
  FilterSelectItem,
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_TRIGGER_CLASS,
  SEARCH_FILTER_TRIGGER_CLASS,
} from "@/components/ui/filter-select";
import { cn } from "@/lib/cn";
import { t, useLocale } from "@/lib/i18n";

export type TimeRange = "all" | "today" | "week1" | "week2" | "month";

function timeRangeOptions(): Array<{ value: TimeRange; label: string }> {
  return [
    { value: "all", label: t("chat.allTime") },
    { value: "today", label: t("chat.today") },
    { value: "week1", label: t("chat.last1Week") },
    { value: "week2", label: t("chat.last2Weeks") },
    { value: "month", label: t("chat.lastMonth") },
  ];
}

export function timeRangeBounds(value: TimeRange): { from?: number; to?: number } {
  const now = Date.now();
  if (value === "today") {
    return { from: dayjs().startOf("day").valueOf(), to: now };
  }
  if (value === "week1") {
    return { from: dayjs(now).subtract(1, "week").valueOf(), to: now };
  }
  if (value === "week2") {
    return { from: dayjs(now).subtract(2, "week").valueOf(), to: now };
  }
  if (value === "month") {
    return { from: dayjs(now).subtract(1, "month").valueOf(), to: now };
  }
  return {};
}

export function TimeRangeSelect({
  value,
  onChange,
  variant = "default",
  triggerClassName,
  contentClassName,
}: {
  value: TimeRange;
  onChange: (value: TimeRange) => void;
  variant?: "default" | "search";
  triggerClassName?: string;
  contentClassName?: string;
}): JSX.Element {
  useLocale();
  const options = timeRangeOptions();
  const selected = options.find((option) => option.value === value)?.label ?? t("chat.allTime");
  const isSearch = variant === "search";

  return (
    <Select.Root value={value} onValueChange={(v) => onChange(v as TimeRange)}>
      <Select.Trigger
        aria-label={t("chat.timeFilter")}
        data-search-filter={isSearch ? "" : undefined}
        data-filter-trigger={isSearch ? "" : undefined}
        data-filtered={isSearch && value !== "all" ? "" : undefined}
        className={cn(
          isSearch ? SEARCH_FILTER_TRIGGER_CLASS : FILTER_SELECT_TRIGGER_CLASS,
          triggerClassName,
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ClockIcon
            className={cn("size-3.5 shrink-0", isSearch ? "opacity-70" : "text-text-muted")}
          />
          <span className="truncate">{selected}</span>
        </span>
        <Select.Icon>
          <ChevronDownIcon
            className={cn("size-3.5 shrink-0", isSearch ? "opacity-65" : "text-text-muted")}
          />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          data-dropdown-frame
          className={cn(FILTER_SELECT_CONTENT_CLASS, contentClassName)}
        >
          <Select.Viewport className="p-1">
            {options.map((option) => (
              <FilterSelectItem
                key={option.value}
                value={option.value}
                icon={<ClockIcon className="size-3.5" />}
              >
                {option.label}
              </FilterSelectItem>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
