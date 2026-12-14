import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { subscribeBridgeEvent } from "./bridge-helpers";

/**
 * Serializes bridge calls that mutate shared native navigation slots (`navigation` + `pageBar`).
 * When idle, invokes `call()` synchronously on the caller's tick so frame-0 syncs reach
 * WKWebView without microtask lag; when busy, chains strictly behind in-flight commands so
 * `pageBar` can never overtake `navigationReset` or `navigationCommand`.
 */
export type BridgeCommandQueue = <T>(call: () => Promise<T>) => Promise<T>;

export function createSerialBridgeQueue(): BridgeCommandQueue {
  let pending = 0;
  let tail: Promise<unknown> = Promise.resolve();

  return <T>(call: () => Promise<T>): Promise<T> => {
    const run = (): Promise<T> => {
      try {
        return Promise.resolve(call());
      } catch (error) {
        return Promise.reject(error);
      }
    };

    const result = pending === 0 ? run() : tail.then(run);
    pending += 1;
    tail = result.then(
      () => {
        pending -= 1;
      },
      () => {
        pending -= 1;
      },
    );
    return result;
  };
}

/** Serializes navigation commands to the native iOS stack authority (Option C). */
export function createIOSNavigation(
  bridge: NativeBridge,
  navigationCall: BridgeCommandQueue = createSerialBridgeQueue(),
): NonNullable<ClientPlatform["navigation"]> {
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
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("navigation", cb), handler),
  };
}
