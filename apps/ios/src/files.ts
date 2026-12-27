import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";

export function createIOSFiles(bridge: NativeBridge): ClientPlatform["files"] {
  return {
    sharePngExport: async ({ pngBytes }) => {
      try {
        const { completed } = await bridge.sharePng({ base64: encodeBytes(pngBytes) });
        return completed ? { ok: true } : { ok: false, canceled: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "Unable to share image",
        };
      }
    },
    previewPngExport: ({ image, ...labels }) =>
      bridge.previewPng({
        ...("attachmentId" in image
          ? { attachmentId: image.attachmentId }
          : "nativeRef" in image
            ? { nativeRef: image.nativeRef }
            : { base64: encodeBytes(image.pngBytes) }),
        ...labels,
      }),
    previewHtmlAttachment: (input) => bridge.previewHtml(input),
    previewArtifactUrl: (input) => bridge.previewArtifactUrl(input),
    previewMediaAttachment: (input) => bridge.previewMedia(input),
    openExternal: (url) => bridge.openExternal({ url }),
    saveAttachment: async ({ filename, bytes }) => {
      try {
        const { completed } = await bridge.saveAttachment({ filename, base64: encodeBytes(bytes) });
        return completed ? { ok: true } : { ok: false, canceled: true };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : "Unable to save attachment",
        };
      }
    },
  };
}

export function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}
