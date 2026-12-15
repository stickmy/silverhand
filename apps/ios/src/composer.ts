import type {
  ClientPlatform,
  ComposerActivity,
  ComposerAttachment,
  ComposerPicker,
  ComposerPickerIcon,
} from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { getCachedImagePng, rasterizeImage } from "./glyph";

const ATTACHMENT_THUMBNAIL_PX = 36;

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

function resolveActivitySync(
  activity: ComposerActivity,
  missingUrls: Set<string>,
): ComposerActivity {
  return {
    ...activity,
    faces: activity.faces.map((face) => resolveIconSync(face, missingUrls)),
    agents: activity.agents.map((agent) => ({
      ...agent,
      face: resolveIconSync(agent.face, missingUrls),
    })),
  };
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

function resolveAttachmentsSync(
  attachments: ComposerAttachment[],
  missingUrls: Set<string>,
): ComposerAttachment[] {
  return attachments.map((attachment) => {
    if (!attachment.preview) {
      return attachment;
    }
    const cached = getCachedImagePng(attachment.preview, ATTACHMENT_THUMBNAIL_PX);
    if (cached !== undefined) {
      return { ...attachment, preview: cached || undefined };
    }
    missingUrls.add(attachment.preview);
    return { ...attachment, preview: undefined };
  });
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
      const missingAttachmentUrls = new Set<string>();
      const immediatePicker = state.picker
        ? resolvePickerSync(state.picker, missingUrls)
        : undefined;
      const immediateActivity = state.activity
        ? resolveActivitySync(state.activity, missingUrls)
        : undefined;
      const immediateAttachments = state.attachments
        ? resolveAttachmentsSync(state.attachments, missingAttachmentUrls)
        : undefined;

      // Dispatch synchronously before any `await` so `ComposerView` mounts in
      // `PageSlotController` on frame 0 before `pushViewController` begins.
      const firstSend = bridge.composerSync({
        state: {
          ...state,
          picker: immediatePicker,
          activity: immediateActivity,
          attachments: immediateAttachments,
        },
      });

      if (missingUrls.size === 0 && missingAttachmentUrls.size === 0) {
        await firstSend;
        return;
      }

      await Promise.all([
        ...[...missingUrls].map((url) => rasterizeImage(url)),
        ...[...missingAttachmentUrls].map((url) => rasterizeImage(url, ATTACHMENT_THUMBNAIL_PX)),
      ]);
      await firstSend;

      if (versions.get(state.key) !== current) {
        return;
      }

      const settledMissing = new Set<string>();
      const settledMissingAttachments = new Set<string>();
      const settledPicker = state.picker
        ? resolvePickerSync(state.picker, settledMissing)
        : undefined;
      const settledActivity = state.activity
        ? resolveActivitySync(state.activity, settledMissing)
        : undefined;
      const settledAttachments = state.attachments
        ? resolveAttachmentsSync(state.attachments, settledMissingAttachments)
        : undefined;

      await bridge.composerSync({
        state: {
          ...state,
          picker: settledPicker,
          activity: settledActivity,
          attachments: settledAttachments,
        },
      });
    },
    remove: (key) => {
      versions.delete(key);
      return bridge.composerRemove({ key });
    },
    setText: (input) => bridge.composerSetText(input),
    releaseFiles: (refs) =>
      refs.length === 0 ? Promise.resolve() : bridge.composerReleaseFiles({ refs }),
    subscribe: async (handler) => {
      const listener = await bridge.addListener("composer", handler);
      return () => {
        void listener.remove();
      };
    },
  };
}
