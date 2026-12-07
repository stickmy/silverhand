import type {
  ChannelHeaderCapability,
  ChannelHeaderEvent,
  ChannelHeaderState,
} from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSChannelHeader(bridge: NativeBridge): ChannelHeaderCapability {
  return {
    sync: (state: ChannelHeaderState) => bridge.channelHeaderSync({ json: JSON.stringify(state) }),
    remove: (key: string) => bridge.channelHeaderRemove({ key }),
    subscribe: async (handler: (event: ChannelHeaderEvent) => void) => {
      const handle = await bridge.addListener("channelHeader", handler);
      return () => {
        void handle.remove();
      };
    },
  };
}
