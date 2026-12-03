import type { ClientPlatform, ComposerPicker, ComposerPickerIcon } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { getCachedImagePng, rasterizeImage } from "./glyph";

function resolveIconSync(icon: ComposerPickerIcon, missingUrls: Set<string>): ComposerPickerIcon {
  if (!("image" in icon)) {
    return icon;
  }
  const cached = getCachedImagePng(icon.image);
  if (cached !== undefined) {
    return { image: cached };
  }
  missingUrls.add(icon.image);
  return { glyph: "user", ground: true };
}

function resolvePickerSync(picker: ComposerPicker, missingUrls: Set<string>): ComposerPicker {
  return {
    ...picker,
    rows: picker.rows.map((row) => ({
      ...row,
      icon: resolveIconSync(row.icon, missingUrls),
    })),
  };
}

/** The compact composer, drawn natively over the page. */
export function createIOSComposer(bridge: NativeBridge): NonNullable<ClientPlatform["composer"]> {
  const versions = new Map<string, number>();
  let nextVersion = 0;

  return {
    sync: async (state) => {
      const current = ++nextVersion;
      versions.set(state.key, current);

      const missingUrls = new Set<string>();
      const immediatePicker = state.picker
        ? resolvePickerSync(state.picker, missingUrls)
        : undefined;
      const immediateFaces = state.activity
        ? state.activity.faces.map((face) => resolveIconSync(face, missingUrls))
        : undefined;
      const immediateActivity =
        state.activity && immediateFaces ? { ...state.activity, faces: immediateFaces } : undefined;

      // Dispatch synchronously before any `await` so `ComposerView` mounts in
      // `PageSlotController` on frame 0 before `pushViewController` begins.
      const firstSend = bridge.composerSync({
        state: {
          ...state,
          picker: immediatePicker,
          activity: immediateActivity,
        },
      });

      if (missingUrls.size === 0) {
        await firstSend;
        return;
      }

      await Promise.all([...missingUrls].map((url) => rasterizeImage(url)));
      await firstSend;

      if (versions.get(state.key) !== current) {
        return;
      }

      const settledMissing = new Set<string>();
      const settledPicker = state.picker
        ? resolvePickerSync(state.picker, settledMissing)
        : undefined;
      const settledFaces = state.activity
        ? state.activity.faces.map((face) => resolveIconSync(face, settledMissing))
        : undefined;
      const settledActivity =
        state.activity && settledFaces ? { ...state.activity, faces: settledFaces } : undefined;

      await bridge.composerSync({
        state: {
          ...state,
          picker: settledPicker,
          activity: settledActivity,
        },
      });
    },
    remove: (key) => {
      versions.delete(key);
      return bridge.composerRemove({ key });
    },
    setText: (input) => bridge.composerSetText(input),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("composer", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
