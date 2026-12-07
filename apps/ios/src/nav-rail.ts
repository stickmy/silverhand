import type { NavRailCapability, NavRailEvent, NavRailState } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSNavRail(bridge: NativeBridge): NavRailCapability {
  return {
    sync: (state: NavRailState) => bridge.navRailSync({ json: JSON.stringify(state) }),
    remove: () => bridge.navRailRemove(),
    subscribe: async (handler: (event: NavRailEvent) => void) => {
      const handle = await bridge.addListener("navRail", handler);
      return () => {
        void handle.remove();
      };
    },
  };
}
