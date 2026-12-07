import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Native SwiftUI Project Settings sheet. */
export function createIOSProjectSettingsSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["projectSettingsSheet"]> {
  return {
    show: (state) => bridge.projectSettingsSheetShow({ json: JSON.stringify(state) }),
    hide: () => bridge.projectSettingsSheetHide(),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("projectSettingsSheet", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
