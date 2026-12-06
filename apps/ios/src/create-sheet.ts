import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Native SwiftUI form sheet for project and channel creation. */
export function createIOSCreateSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["createSheet"]> {
  return {
    show: (state) => bridge.createSheetShow({ json: JSON.stringify(state) }),
    hide: () => bridge.createSheetHide(),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("createSheet", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
