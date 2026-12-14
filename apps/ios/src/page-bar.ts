import type { ClientPlatform, PageBarState } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { getCachedImagePng, rasterizeImage } from "./glyph";
import { createSerialBridgeQueue, type BridgeCommandQueue } from "./navigation";

/** The compact page header, drawn as the system navigation bar. */
export function createIOSPageBar(
  bridge: NativeBridge,
  enqueue: BridgeCommandQueue = createSerialBridgeQueue(),
): NonNullable<ClientPlatform["pageBar"]> {
  const versions = new Map<string, number>();
  let nextVersion = 0;

  const payload = (state: PageBarState | null, pageKey?: string) => {
    if (pageKey !== undefined) {
      return { pageKey, state };
    }
    return { state };
  };

  return {
    sync: async (state, pageKey) => {
      const slot = pageKey ?? "__default__";
      if (pageKey === undefined && !state) {
        versions.clear();
      }
      const current = ++nextVersion;
      versions.set(slot, current);

      if (!state) {
        await enqueue(() => bridge.pageBar(payload(null, pageKey)));
        return;
      }

      if (!state.titleIcon || "glyph" in state.titleIcon) {
        await enqueue(() => bridge.pageBar(payload(state, pageKey)));
        return;
      }

      const imageUrl = state.titleIcon.image;
      const cached = getCachedImagePng(imageUrl);
      if (cached !== undefined) {
        await enqueue(() =>
          bridge.pageBar(
            payload(
              {
                ...state,
                titleIcon: { image: cached },
              },
              pageKey,
            ),
          ),
        );
        return;
      }

      // Send frame-0 title capsule immediately with a native glyph placeholder
      // so `UINavigationBar` never pushes an empty title while decoding a blob URL.
      const immediateSend = enqueue(() =>
        bridge.pageBar(
          payload(
            {
              ...state,
              titleIcon: { glyph: "user" },
            },
            pageKey,
          ),
        ),
      );
      const decoded = await rasterizeImage(imageUrl);
      await immediateSend;
      if (decoded && versions.get(slot) === current) {
        await enqueue(() => {
          if (versions.get(slot) !== current) {
            return Promise.resolve();
          }
          return bridge.pageBar(
            payload(
              {
                ...state,
                titleIcon: { image: decoded },
              },
              pageKey,
            ),
          );
        });
      }
    },
    subscribe: async (handler) => {
      const listener = await bridge.addListener("pageBar", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
