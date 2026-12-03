import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** The system context menu, drawn above the native composer and bars. */
export function createIOSContextMenu(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["contextMenu"]> {
  return {
    show: async (menu) => {
      const { choice } = await bridge.contextMenuShow({ menu });
      return choice ?? null;
    },
  };
}
