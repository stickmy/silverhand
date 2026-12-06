import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSChatList(bridge: NativeBridge): NonNullable<ClientPlatform["chatList"]> {
  return {
    sync: (state) => bridge.chatListSync({ json: JSON.stringify(state) }),
    remove: (key) => bridge.chatListRemove({ key }),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("chatList", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
