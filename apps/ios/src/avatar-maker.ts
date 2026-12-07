import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { decodeBase64Bytes } from "./bridge-helpers";

export function createIOSAvatarMaker(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["avatarMaker"]> {
  return {
    edit: async ({ config }) => {
      const result = await bridge.avatarMakerEdit({ config });

      if (!result.config || !result.base64) {
        return null;
      }

      return {
        config: result.config,
        pngBytes: decodeBase64Bytes(result.base64),
      };
    },
  };
}
