import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Native modal confirmation alert (`UIAlertController`). */
export function createIOSConfirmDialog(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["confirmDialog"]> {
  return {
    show: async (options) => {
      const result = await bridge.confirmDialogShow(options);
      return result.confirmed === true;
    },
  };
}
