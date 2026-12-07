import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

/** Serializes navigation commands to the native iOS stack authority (Option C). */
export function createIOSNavigation(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["navigation"]> {
  let navigationQueue: Promise<unknown> = Promise.resolve();
  const navigationCall = <T>(call: () => Promise<T>): Promise<T> => {
    const result = navigationQueue.then(call);
    navigationQueue = result.catch(() => {});
    return result;
  };

  return {
    ownsPageStack: true,
    badges: (input) => navigationCall(() => bridge.navigationBadges(input)),
    command: (cmd) =>
      navigationCall(async () => {
        const result = await bridge.navigationCommand(cmd);
        return result?.snapshot ?? null;
      }),
    didCommitPage: (input) => navigationCall(() => bridge.navigationDidCommitPage(input)),
    reset: (session) => navigationCall(() => bridge.navigationReset({ session })),
    avatar: (base64) => navigationCall(() => bridge.navigationAvatar({ base64 })),
    setOverlayCutouts: (cutouts) => bridge.overlayCutouts({ cutouts }),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("navigation", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
