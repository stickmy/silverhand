import type { ContextMenuItem } from "@silverhand/client";
import type { IconComponent } from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";

/** One menu action as data, so the web menu and the platform's own menu list
 *  the same items. A `submenu` opens its groups in place of running. */
export interface MenuEntry {
  id: string;
  label: string;
  Icon: IconComponent | null;
  run?: () => void;
  checked?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  submenu?: MenuEntry[][];
}

/** Groups of entries, divided from each other. */
export type MenuSections = MenuEntry[][];

export function nativeMenuSections(sections: MenuSections): ContextMenuItem[][] {
  return sections
    .filter((section) => section.length > 0)
    .map((section) =>
      section.map((entry) => ({
        id: entry.id,
        label: entry.label,
        icon: entry.Icon ? iconMarkup(entry.Icon) : "",
        checked: entry.checked,
        disabled: entry.disabled,
        destructive: entry.destructive,
        children: entry.submenu ? nativeMenuSections(entry.submenu) : undefined,
      })),
    );
}

export function findMenuEntry(sections: MenuSections, id: string): MenuEntry | undefined {
  for (const entry of sections.flat()) {
    if (entry.id === id) {
      return entry;
    }

    const nested = entry.submenu ? findMenuEntry(entry.submenu, id) : undefined;
    if (nested) {
      return nested;
    }
  }

  return undefined;
}
