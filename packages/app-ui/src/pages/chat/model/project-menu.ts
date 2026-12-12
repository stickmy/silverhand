import type { SortMode } from "@silverhand/shared";
import {
  BellOffIcon,
  BellRingIcon,
  ClockIcon,
  DragHandleIcon,
  LeaveIcon,
  PlusIcon,
  SettingsIcon,
  SortIcon,
} from "@/icons";
import type { MenuSections } from "@/components/menus/menu-model";
import { t } from "@/lib/i18n";

/**
 * Project action menu shared across desktop right-click and iOS long-press:
 * New channel, Mute, Sort, Settings — plus Leave in the destructive tail group.
 * The caller resolves each capability with the same gates; an absent handler
 * omits its item.
 */
export function projectMenuSections(input: {
  onCreateChannel?: () => void;
  /** The mute toggle's label and the value it writes; omit to hide Mute. */
  mute?: { label: string; next: boolean | null; run: (next: boolean) => void };
  sort?: { mode: SortMode; onChange: (mode: SortMode) => void };
  onOpenSettings?: () => void;
  onLeave?: () => void;
}): MenuSections {
  const { mute, sort } = input;

  return [
    [
      ...(input.onCreateChannel
        ? [
            {
              id: "create-channel",
              label: t("chat.createChannel"),
              Icon: PlusIcon,
              run: input.onCreateChannel,
            },
          ]
        : []),
      ...(mute
        ? [
            {
              id: "mute",
              label: mute.label,
              Icon: mute.next === false ? BellRingIcon : BellOffIcon,
              disabled: mute.next === null,
              run: () => {
                if (mute.next !== null) {
                  mute.run(mute.next);
                }
              },
            },
          ]
        : []),
      ...(sort
        ? [
            {
              id: "sort",
              label: t("ui.sort"),
              Icon: SortIcon,
              submenu: [
                [
                  {
                    id: "sort.recent",
                    label: t("ui.recent"),
                    Icon: ClockIcon,
                    checked: sort.mode === "recent",
                    run: () => sort.onChange("recent"),
                  },
                  {
                    id: "sort.manual",
                    label: t("ui.manual"),
                    Icon: DragHandleIcon,
                    checked: sort.mode === "manual",
                    run: () => sort.onChange("manual"),
                  },
                ],
              ],
            },
          ]
        : []),
      ...(input.onOpenSettings
        ? [
            {
              id: "settings",
              label: t("chat.projectSettings"),
              Icon: SettingsIcon,
              run: input.onOpenSettings,
            },
          ]
        : []),
    ],
    input.onLeave
      ? [
          {
            id: "leave",
            label: t("chat.leaveProject"),
            Icon: LeaveIcon,
            destructive: true,
            run: input.onLeave,
          },
        ]
      : [],
  ];
}
