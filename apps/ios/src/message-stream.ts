import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSMessageStream(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["messageStream"]> {
  return {
    layout: (state) => bridge.messageStreamLayout(state),
    sync: (patch) => bridge.messageStreamSync({ json: JSON.stringify(patch) }),
    remove: (key) => bridge.messageStreamRemove({ key }),
    presentTextSelection: (input) => bridge.messageStreamSelectText(input),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("messageStream", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
