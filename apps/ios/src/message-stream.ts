import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Native UIKit message stream bridge, ordered per-call like `createIOSComposer`. */
export function createIOSMessageStream(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["messageStream"]> {
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(call: () => Promise<T>): Promise<T> => {
    const result = queue.then(call);
    queue = result.catch(() => {});
    return result;
  };

  return {
    sync: (patch) => run(() => bridge.messageStreamSync({ patch })),
    remove: (key) => run(() => bridge.messageStreamRemove({ key })),
    presentTextSelection: (input) => bridge.messageStreamSelectText(input),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("messageStream", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
