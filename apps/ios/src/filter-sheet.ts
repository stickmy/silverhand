import type { ClientPlatform, FilterSheetState } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { subscribeBridgeEvent } from "./bridge-helpers";
import { rasterizeImage } from "./glyph";

const AVATAR_PX = 28;

/** Avatar URLs are the page's object URLs, which native cannot open; it gets
 *  the pictures as PNG bytes instead (`rasterizeImage` already caches & deduplicates). */
async function withPictures(state: FilterSheetState): Promise<FilterSheetState> {
  return {
    ...state,
    fields: await Promise.all(
      state.fields.map(async (field) => ({
        ...field,
        options: await Promise.all(
          field.options.map(async (option) =>
            option.avatar?.image
              ? {
                  ...option,
                  avatar: { image: (await rasterizeImage(option.avatar.image, AVATAR_PX)) || null },
                }
              : option,
          ),
        ),
      })),
    ),
  };
}

/** A sheet of task filters, drawn natively over the page. */
export function createIOSFilterSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["filterSheet"]> {
  let version = 0;

  return {
    show: async (state) => {
      const current = ++version;
      const native = await withPictures(state);
      if (current === version) {
        await bridge.filterSheetShow({ state: native });
      }
    },
    hide: () => {
      version++;
      return bridge.filterSheetHide();
    },
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("filterSheet", cb), handler),
  };
}
