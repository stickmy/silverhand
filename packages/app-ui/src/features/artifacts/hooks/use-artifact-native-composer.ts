import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { apiPaths, type ArtifactAnchor, type AttachmentDto } from "@silverhand/shared";
import type { ComposerQuotePreview } from "@silverhand/client";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { SaveIcon } from "@/icons";
import type { ArtifactPendingAttachment } from "@/features/artifacts/model/comment-draft-cache";
import {
  releaseNativeDraftFiles,
  type CachedPendingAttachment,
  type NativeDraftFile,
} from "@/features/messages/composer-draft-cache";
import { useNativeComposer } from "@/features/messages/hooks/use-native-composer";
import { apiUploadParts, deleteAttachmentBestEffort } from "@/lib/api";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import {
  useMentionPicker,
  type ArtifactMentionDirectory,
} from "@/features/artifacts/hooks/use-artifact-mentions";
import { describeArtifactActionError } from "@/features/artifacts/model/artifact-errors";

export function formatArtifactAnchorPreview(anchor: ArtifactAnchor, maxLen = 68): string {
  const raw =
    anchor.kind === "text_quote"
      ? anchor.quote.replace(/\s+/g, " ").trim()
      : anchor.label?.trim() || anchor.text_excerpt?.trim() || anchor.selector;
  return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
}

export interface ArtifactNativeComposerOptions {
  host: RefObject<HTMLElement | null>;
  shown: boolean;
  draftKey: string;
  conversationId: string;
  anchor: ArtifactAnchor | null;
  anchorCancelLabel: string;
  /** Optional explicit quote banner (e.g. Edit/Reply mode) overriding `anchor`. */
  customQuoteOverride?: ComposerQuotePreview | null;
  onCancelAnchor: () => void;
  placeholder?: string;
  sendLabel?: string;
  /** Defaults to true; set false for text-only Edit/Reply modes. */
  offersAttachments?: boolean;
  /** Defaults to true; set false when "Save draft" secondary action does not apply. */
  showSecondaryAction?: boolean;
  body: string;
  caret: number;
  onChange: (text: string, caret: number) => void;
  pendingAttachments: readonly ArtifactPendingAttachment[];
  onAddAttachment: (attachment: ArtifactPendingAttachment) => void;
  onRemoveAttachment: (id: string) => void;
  submitting: boolean;
  canSubmit: boolean;
  autoFocus?: boolean;
  mention: ArtifactMentionDirectory;
  onSubmit: (asDraft: boolean, text: string) => void;
}

/**
 * Shared iOS native Liquid Glass composer wiring for Artifact comments (both
 * the comments drawer and anchored element/selection commenting).
 */
export function useArtifactNativeComposer(options: ArtifactNativeComposerOptions): {
  focusText: (text: string, caret: number) => void;
  uploadingNative: boolean;
} {
  const {
    host,
    shown,
    draftKey,
    conversationId,
    anchor,
    anchorCancelLabel,
    customQuoteOverride,
    onCancelAnchor,
    placeholder,
    sendLabel,
    offersAttachments = true,
    showSecondaryAction = true,
    body,
    caret,
    onChange,
    pendingAttachments,
    onAddAttachment,
    onRemoveAttachment,
    submitting,
    canSubmit,
    autoFocus,
    mention,
    onSubmit,
  } = options;

  const [composing, setComposing] = useState(false);
  const focusTextRef = useRef<(text: string, caret: number) => void>(() => {});
  const bodyCaretRef = useRef({ body, caret });
  bodyCaretRef.current = { body, caret };

  useEffect(() => {
    setComposing(false);
  }, [draftKey, shown]);

  const [uploadingNativeAttachments, setUploadingNativeAttachments] = useState<
    CachedPendingAttachment[]
  >([]);
  const uploadingNative = uploadingNativeAttachments.length > 0;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const uploadNativeFiles = useCallback(
    async (files: NativeDraftFile[]) => {
      if (files.length === 0) return;
      try {
        for (const file of files) {
          const tempKey = `native-upload:${file.nativeRef}`;
          setUploadingNativeAttachments((prev) => [
            ...prev,
            {
              key: tempKey,
              filename: file.filename,
              size: file.size,
              contentType: file.contentType,
              state: "uploading",
              previewUrl: file.previewDataUrl,
            },
          ]);
          try {
            const uploaded = await apiUploadParts<AttachmentDto>(
              apiPaths.channelAttachments(conversationId),
              {
                files: [
                  {
                    fieldName: "file",
                    filename: file.filename || "attachment",
                    contentType: file.contentType || "application/octet-stream",
                    nativeRef: file.nativeRef,
                  },
                ],
              },
            );
            if (!mountedRef.current) {
              void deleteAttachmentBestEffort(uploaded.id);
              continue;
            }
            onAddAttachment({
              id: uploaded.id,
              filename: uploaded.filename,
              previewUrl: file.previewDataUrl ?? null,
              size: uploaded.size,
              contentType: uploaded.content_type,
            });
          } finally {
            releaseNativeDraftFiles([file.nativeRef]);
            if (mountedRef.current) {
              setUploadingNativeAttachments((prev) => prev.filter((item) => item.key !== tempKey));
            }
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          toast.error(describeArtifactActionError(err, t("conversationShell.artifactAttachImage")));
        }
      }
    },
    [conversationId, onAddAttachment],
  );

  const nativeAttachments = useMemo<CachedPendingAttachment[]>(() => {
    if (!shown) return [];
    const doneItems: CachedPendingAttachment[] = pendingAttachments.map((att) => ({
      key: att.id,
      filename: att.filename,
      size: att.size ?? 0,
      contentType: att.contentType ?? (att.previewUrl ? "image/png" : "application/octet-stream"),
      state: "done",
      previewUrl: att.previewUrl ?? undefined,
    }));
    return [...doneItems, ...uploadingNativeAttachments];
  }, [shown, pendingAttachments, uploadingNativeAttachments]);

  const nativeAnchorQuote = useMemo<ComposerQuotePreview | null>(() => {
    if (!shown) return null;
    if (customQuoteOverride !== undefined) return customQuoteOverride;
    if (!anchor) return null;
    return {
      messageId: "artifact-anchor",
      authorName: "",
      authorInitial: "",
      excerpt: formatArtifactAnchorPreview(anchor),
      cancelLabel: anchorCancelLabel,
    };
  }, [shown, customQuoteOverride, anchor, anchorCancelLabel]);

  const effectiveCanSubmit = canSubmit && !uploadingNative;

  const picker = useMentionPicker({
    text: body,
    caret,
    composing,
    offersMentions: mention.offersMentions,
    mentionSource: mention.mentionSource,
    onApplyEdit: (nextText, nextCaret) => {
      setComposing(false);
      onChange(nextText, nextCaret);
      focusTextRef.current(nextText, nextCaret);
    },
  });

  const { focusText } = useNativeComposer({
    host,
    shown,
    draftKey,
    conversationId,
    placeholder: placeholder ?? t("conversationShell.artifactCommentPlaceholder"),
    enabled: !submitting,
    canSend: effectiveCanSubmit,
    sendLabel: sendLabel ?? t("conversationShell.artifactComment"),
    secondaryAction: showSecondaryAction
      ? {
          id: "save-draft",
          label: t("conversationShell.artifactSaveDraft"),
          icon: iconMarkup(SaveIcon),
          enabled: effectiveCanSubmit,
        }
      : undefined,
    offersAttachments,
    offersMentions: mention.offersMentions,
    offersChannels: false,
    showActivity: false,
    autoFocus,
    accessoryHeight: 0,
    picker: picker.pickerShown ? picker.pickerView : null,
    agentAvatarUrls: mention.agentAvatarUrls,
    humanAvatarUrls: mention.humanAvatarUrls,
    activityAgentIds: null,
    attachments: offersAttachments ? nativeAttachments : undefined,
    customQuote: nativeAnchorQuote,
    removeAttachmentsDisabled: submitting,
    draft: body,
    caret,
    onChange: (nextText, nextCaret, nextComposing) => {
      setComposing(nextComposing);
      onChange(nextText, nextCaret);
    },
    onSend: (text) => {
      setComposing(false);
      onSubmit(false, text);
    },
    onSecondaryAction: (id, text) => {
      if (id === "save-draft") {
        setComposing(false);
        onSubmit(true, text);
      }
    },
    onPick: picker.insertPick,
    onTrigger: (kind) => {
      if (kind === "@") {
        const current = bodyCaretRef.current;
        picker.insertMentionTrigger(current.body, current.caret);
      }
    },
    onNativeFiles: (files) => {
      void uploadNativeFiles(files);
    },
    onRemoveAttachment,
    onCancelQuoteReply: onCancelAnchor,
  });
  focusTextRef.current = focusText;

  return { focusText, uploadingNative };
}
