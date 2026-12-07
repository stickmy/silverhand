import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Unified native SwiftUI modal sheet for Create Agent, New Computer, Delete Computer, and Delete Account. */
export function createIOSModalSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["modalSheet"]> {
  return {
    show: (state) => bridge.modalSheetShow({ json: JSON.stringify(state) }),
    hide: () => bridge.modalSheetHide(),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("modalSheet", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
