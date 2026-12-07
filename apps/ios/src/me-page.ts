import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSMePage(bridge: NativeBridge): NonNullable<ClientPlatform["mePage"]> {
  return {
    sync: (state) => bridge.mePageSync({ json: JSON.stringify(state) }),
    remove: (key) => bridge.mePageRemove({ key }),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("mePage", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
