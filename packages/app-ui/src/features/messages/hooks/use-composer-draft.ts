import { useEffect, useRef, useState } from "react";
import { displayableObjectUrl, isTiff } from "@/lib/tiff";
import {
  rewriteShorthandReferences,
  type ShorthandResolver,
} from "@silverhand/shared/reference-markdown";
import { isGenericMimeHint, mimeFromFilename } from "@silverhand/shared";
import { createLogicalSend, type LogicalSend } from "@/features/channels/logical-send";
import { useSendMessage } from "@/features/channels/hooks";
import { getCurrentUserId } from "@/features/session/current-user";
import { useMaxAttachmentBytes } from "@/features/session/server-environment";
import {
  assignAttachmentLabel,
  clearComposerDraft,
  clearComposerSendAttempt,
  dropSentAttachmentsFromDraft,
  hasComposerDraftInFlightUpload,
  patchComposerDraftText,
  pendingAttachmentsBlockSend,
  readComposerDraft,
  releaseNativeDraftFiles,
  removeComposerDraftAttachment,
  startComposerDraftAttachmentUpload,
  subscribeComposerDraft,
  threadDraftKey,
  upsertComposerDraftAttachment,
  writeComposerDraft,
  type CachedPendingAttachment,
  type ComposerDraftSnapshot,
  type NativeDraftFile,
} from "@/features/messages/composer-draft-cache";
import { formatBytes } from "../model/format-bytes";
import { canResolveShorthandNow, type ComposerMentionSource } from "../model/composer-picker";
import { MAX_ATTACHMENTS } from "../model/oversize-paste";
import { usePageLive } from "@/navigation/page-stack";
import { t } from "@/lib/i18n";
import { ApiError } from "@/lib/api";
import { toast } from "@/lib/toast";

export type PendingAttachment = CachedPendingAttachment;

export function formatAttachmentLimit(maxBytes: number): string {
  return maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MB` : formatBytes(maxBytes);
}

function effectiveNativeContentType(contentType: string, filename: string): string {
  if (!isGenericMimeHint(contentType)) {
    return contentType;
  }
  return mimeFromFilename(filename) ?? "application/octet-stream";
}

/**
 * The content type the backend will store: a usable browser hint, else the
 * filename suffix, as the backend's own hint path does. Labels (`Image #1` /
 * `File #1`) follow it, so a hintless `.png` is not labelled a file and then
 * rejected at send as a kind mismatch.
 */
export function effectiveContentType(file: File): string {
  const hint = file.type;
  if (!isGenericMimeHint(hint)) {
    return hint;
  }
  return mimeFromFilename(file.name) ?? "application/octet-stream";
}

type SubmittingSnapshot = {
  snapshot: ComposerDraftSnapshot;
  editGeneration: number;
  sentAttachmentIds: string[];
};

export type ComposerSendPayload = {
  /** Trimmed draft text (may be empty when sending attachments only). */
  content: string;
  /** Ready attachments (`state === "done"`). */
  attachments: PendingAttachment[];
};

export type ComposerSendStrategy =
  | {
      /** Eagerly upload each attachment into an existing channel, then send by attachment id. */
      mode: "channel";
      conversationId: string;
      threadRootId?: string;
      mentionSource: ComposerMentionSource;
      refetchMentionResolver: () => Promise<ShorthandResolver | null>;
    }
  | {
      /** Keep validated attachments on-device until submit (e.g. direct-pair first-send multipart). */
      mode: "deferred";
      draftKey: string;
      sending: boolean;
      send: (payload: ComposerSendPayload) => void;
      onEdit?: () => void;
    };

interface ComposerDraftOptions {
  strategy: ComposerSendStrategy;
  disabled: boolean;
}

export interface ComposerDraft {
  draftKey: string;
  draft: string;
  caret: number;
  pending: PendingAttachment[];
  sending: boolean;
  /** The latest draft, for edits made outside a render. */
  current: () => { text: string; caret: number; pendingCount: number };
  updateDraft: (text: string, caret: number) => void;
  updateCaret: (caret: number) => void;
  submit: () => void;
  clear: () => void;
  addFiles: (files: FileList | File[]) => void;
  addNativeFiles: (files: NativeDraftFile[]) => void;
  reservePending: (entries: { filename: string; contentType: string }[]) => string[];
  fillPending: (key: string, file: File) => void;
  fillPendingNative: (key: string, file: NativeDraftFile) => void;
  failPending: (key: string, reason?: "too_large") => void;
  removePending: (key: string) => void;
}

/**
 * One composer's draft and its attachment lifecycle, shared across existing
 * conversations and pre-mint direct-message drafts.
 *
 * The draft persists in `composer-draft-cache` and survives unmount. Attachment
 * validation, labels, previews, and iOS `nativeRef` cleanup live here once;
 * `strategy` only chooses whether attachments upload eagerly into a channel or
 * travel with a deferred first-send request.
 */
export function useComposerDraft({ strategy, disabled }: ComposerDraftOptions): ComposerDraft {
  const channelId = strategy.mode === "channel" ? strategy.conversationId : null;
  const threadRootId = strategy.mode === "channel" ? strategy.threadRootId : undefined;
  // Network calls still target `channelId`; only the draft is keyed apart.
  const draftKey =
    strategy.mode === "channel"
      ? threadRootId
        ? threadDraftKey(strategy.conversationId, threadRootId)
        : strategy.conversationId
      : strategy.draftKey;
  const pageLive = usePageLive();
  const [initialDraft] = useState(() => readComposerDraft(draftKey));
  const [draft, setDraftState] = useState(initialDraft?.text ?? "");
  const [caret, setCaretState] = useState(initialDraft?.caret ?? 0);
  const [pending, setPendingState] = useState<PendingAttachment[]>(
    () => initialDraft?.pending ?? [],
  );
  // Async callbacks and the unmount write read these, not stale render state.
  const draftRef = useRef(draft);
  const caretRef = useRef(caret);
  const pendingRef = useRef<PendingAttachment[]>(pending);
  const retrySendRef = useRef<LogicalSend | undefined>(initialDraft?.sendAttempt);
  const pageLiveRef = useRef(pageLive);
  pageLiveRef.current = pageLive;
  const wasPageLiveRef = useRef(pageLive);
  // Bumped by every edit, so a late failure never restores over a new message.
  const editGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const submittingSnapshotRef = useRef<SubmittingSnapshot | null>(null);
  const send = useSendMessage(channelId, threadRootId);
  const maxAttachmentBytes = useMaxAttachmentBytes();
  const maxBytesRef = useRef(maxAttachmentBytes);
  maxBytesRef.current = maxAttachmentBytes;

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Resume uploads a previous mount left in flight (eager channel mode only).
  useEffect(() => {
    if (!channelId) {
      return;
    }
    for (const item of pendingRef.current) {
      if (
        item.state === "uploading" &&
        item.file &&
        !hasComposerDraftInFlightUpload(draftKey, item.key)
      ) {
        void startComposerDraftAttachmentUpload({
          conversationId: draftKey,
          uploadChannelId: channelId,
          attachmentKey: item.key,
          file: item.file,
          previewUrl: item.previewUrl,
        });
      }
    }
  }, [draftKey, channelId]);

  useEffect(() => {
    return subscribeComposerDraft(draftKey, (event) => {
      if (event.type === "clear") {
        retrySendRef.current = undefined;
        draftRef.current = "";
        caretRef.current = 0;
        pendingRef.current = [];
        setDraftState("");
        setCaretState(0);
        setPendingState([]);
        return;
      }
      if (event.type === "attachment-remove") {
        setPendingValue((curr) => curr.filter((item) => item.key !== event.attachmentKey));
        return;
      }
      setPendingValue((curr) =>
        curr.map((item) => (item.key === event.attachmentKey ? { ...item, ...event.patch } : item)),
      );
    });
  }, [draftKey]);

  // When a kept stack page returns to the foreground, reconcile any draft edits
  // made in another pushed page for the same `draftKey` while this page was buried.
  useEffect(() => {
    const becameLive = !wasPageLiveRef.current && pageLive;
    wasPageLiveRef.current = pageLive;
    if (!becameLive || submittingSnapshotRef.current) {
      return;
    }
    const cached = readComposerDraft(draftKey);
    const nextText = cached?.text ?? "";
    const nextCaret = cached?.caret ?? 0;
    const nextPending = cached?.pending ?? [];
    retrySendRef.current = cached?.sendAttempt;
    if (draftRef.current !== nextText) {
      draftRef.current = nextText;
      setDraftState(nextText);
    }
    if (caretRef.current !== nextCaret) {
      caretRef.current = nextCaret;
      setCaretState(nextCaret);
    }
    pendingRef.current = nextPending;
    setPendingState(nextPending);
  }, [pageLive, draftKey]);

  // While a send is in flight and untouched, the submitted snapshot is the
  // draft to keep: if it fails after unmount, the author still gets it back.
  // A buried non-live stack frame without an in-flight send skips writing so
  // simultaneous stack teardown never overwrites a newer foreground draft.
  useEffect(() => {
    return () => {
      const submitting = submittingSnapshotRef.current;
      if (!pageLiveRef.current && !submitting) {
        return;
      }
      const snapshot =
        submitting && editGenerationRef.current === submitting.editGeneration
          ? submitting.snapshot
          : {
              conversationId: draftKey,
              sendAttempt: retrySendRef.current,
              text: draftRef.current,
              caret: caretRef.current,
              pending: pendingRef.current,
              updatedAt: Date.now(),
            };
      writeComposerDraft({
        ...snapshot,
        updatedAt: Date.now(),
      });
    };
  }, [draftKey]);

  function setPendingValue(
    next: PendingAttachment[] | ((current: PendingAttachment[]) => PendingAttachment[]),
  ): void {
    const value = typeof next === "function" ? next(pendingRef.current) : next;
    pendingRef.current = value;
    setPendingState(value);
  }

  function notifyEdit(): void {
    detachSubmittingDraftForEdit();
    editGenerationRef.current += 1;
    if (strategy.mode === "deferred") {
      strategy.onEdit?.();
    }
  }

  function updateDraft(nextDraft: string, nextCaret: number): void {
    notifyEdit();
    draftRef.current = nextDraft;
    caretRef.current = nextCaret;
    setDraftState(nextDraft);
    setCaretState(nextCaret);
    patchComposerDraftText(draftKey, nextDraft, nextCaret);
  }

  function updateCaret(nextCaret: number): void {
    caretRef.current = nextCaret;
    setCaretState(nextCaret);
    patchComposerDraftText(draftKey, draftRef.current, nextCaret);
  }

  function clear(): void {
    submittingSnapshotRef.current = null;
    retrySendRef.current = undefined;
    clearComposerDraft(draftKey);
  }

  /** Editing starts the next message: the in-flight one no longer owns the
   *  draft, and a stale retry identity must not be reused for new content. */
  function detachSubmittingDraftForEdit(): void {
    retrySendRef.current = undefined;
    clearComposerSendAttempt(draftKey);
    const submitting = submittingSnapshotRef.current;
    if (!submitting) {
      return;
    }
    dropSentAttachmentsFromDraft(
      draftKey,
      submitting.snapshot.pending.map((item) => item.key),
    );
    submittingSnapshotRef.current = null;
    patchComposerDraftText(draftKey, draftRef.current, caretRef.current);
  }

  function submit(): void {
    // Refs, not state: a native composer sets the text it sends in the same
    // turn as the send.
    const content = draftRef.current.trim();
    const pending = pendingRef.current;
    if (disabled || pendingAttachmentsBlockSend(pending)) {
      return;
    }
    if (strategy.mode === "deferred") {
      const ready = pending.filter(
        (item) =>
          item.state === "done" && (item.file !== undefined || item.nativeRef !== undefined),
      );
      if (!content && ready.length === 0) {
        return;
      }
      strategy.send({ content, attachments: ready });
      return;
    }
    // The send carries each attachment's compose-time label, the reference
    // its chip showed.
    const ready = pending
      .filter((p) => p.state === "done" && p.attachment)
      .map((p) => ({ ...p.attachment!, label: p.label }));
    if (!content && ready.length === 0) {
      return;
    }
    const submittedPending = pending.filter((p) => p.state === "done" && p.attachment);
    const sentAttachmentIds = ready.map((item) => item.id);
    const logicalSend =
      retrySendRef.current ?? createLogicalSend(strategy.conversationId, threadRootId ?? null);
    retrySendRef.current = undefined;
    // A failed send restores what the author typed (the shorthand), never the
    // rewritten body.
    const submittedSnapshot: ComposerDraftSnapshot = {
      sendAttempt: logicalSend,
      conversationId: draftKey,
      text: content,
      caret: content.length,
      pending: submittedPending,
      updatedAt: Date.now(),
    };
    const editGeneration = editGenerationRef.current;
    submittingSnapshotRef.current = {
      snapshot: submittedSnapshot,
      editGeneration,
      sentAttachmentIds,
    };
    draftRef.current = "";
    caretRef.current = 0;
    pendingRef.current = [];
    setDraftState("");
    setCaretState(0);
    setPendingState([]);

    /** No-op once the next message has started; idempotent, as it clears the
     *  ref it tests. */
    const restoreDraft = (error?: unknown): void => {
      if (logicalSend.userId !== getCurrentUserId()) {
        return;
      }
      const submitting = submittingSnapshotRef.current;
      if (submitting?.editGeneration !== editGeneration) {
        return;
      }
      submittingSnapshotRef.current = null;
      retrySendRef.current = logicalSend;
      const goneId = unavailableAttachmentId(error);
      if (goneId) {
        submittedSnapshot.pending = submittedSnapshot.pending.map((item) =>
          item.attachment?.id === goneId
            ? { ...item, state: "error", error: t("messages.attachmentUnavailable") }
            : item,
        );
        toast.error(t("messages.attachmentUnavailable"));
      }
      if (mountedRef.current) {
        draftRef.current = submittedSnapshot.text;
        caretRef.current = submittedSnapshot.caret;
        pendingRef.current = submittedSnapshot.pending;
        setDraftState(submittedSnapshot.text);
        setCaretState(submittedSnapshot.caret);
        setPendingState(submittedSnapshot.pending);
      }
      patchComposerDraftText(draftKey, submittedSnapshot.text, submittedSnapshot.caret);
      for (const item of submittedSnapshot.pending) {
        upsertComposerDraftAttachment(draftKey, item);
      }
      writeComposerDraft(submittedSnapshot);
    };
    const dispatch = (storedContent: string): void => {
      logicalSend.canonicalContent ??= storedContent;
      void send
        .mutateAsync({ content: logicalSend.canonicalContent, attachments: ready, logicalSend })
        .then(() => {
          if (logicalSend.userId !== getCurrentUserId()) {
            return;
          }
          const submitting = submittingSnapshotRef.current;
          if (submitting?.editGeneration !== editGeneration) {
            return;
          }
          clearComposerDraft(draftKey, { sentAttachmentIds });
          submittingSnapshotRef.current = null;
        })
        .catch((error: unknown) => restoreDraft(error));
    };

    // A retry ships the body its first attempt stored.
    if (logicalSend.canonicalContent !== undefined) {
      dispatch(logicalSend.canonicalContent);
      return;
    }
    // The textarea keeps `@Alice`; the stored body spells every resolvable
    // shorthand as `<silverhand://agent/Alice>`, the only form that addresses
    // anyone. Code spans, quotes and link labels stay as written.
    if (canResolveShorthandNow(content, strategy.mentionSource.sourceKnown)) {
      dispatch(rewriteShorthandReferences(content, strategy.mentionSource.resolveShorthand));
      return;
    }
    // The body names someone but the directory has not answered: settle it
    // first. If it cannot answer, send as authored; an unconfirmed `@name`
    // stays plain text and addresses nobody.
    void strategy
      .refetchMentionResolver()
      .catch(() => null)
      .then((resolver) => {
        dispatch(resolver ? rewriteShorthandReferences(content, resolver) : content);
      });
  }

  /** Holds a card for each file before its bytes arrive, so it shows at once;
   *  `fillPending` then uploads or stages into it. Returns the cards' keys, fewer
   *  than asked once the draft is full. */
  function reservePending(entries: { filename: string; contentType: string }[]): string[] {
    const slotsLeft = MAX_ATTACHMENTS - pendingRef.current.length;
    if (disabled || entries.length === 0 || slotsLeft <= 0) {
      return [];
    }
    // Detach before assigning labels, so new files number from #1 rather than
    // continuing the sent message's sequence.
    notifyEdit();
    const items = entries.slice(0, slotsLeft).map((entry): PendingAttachment => {
      const contentType = effectiveNativeContentType(entry.contentType, entry.filename);
      return {
        key: `att-${crypto.randomUUID()}`,
        filename: entry.filename,
        size: 0,
        contentType,
        state: "uploading",
        // The label is fixed the moment the file enters the draft, so the chip
        // is the reference the agent gets.
        label: assignAttachmentLabel(draftKey, contentType),
      };
    });
    setPendingValue((curr) => [...curr, ...items]);
    for (const item of items) {
      upsertComposerDraftAttachment(draftKey, item);
    }
    return items.map((item) => item.key);
  }

  function fillPending(key: string, file: File): void {
    const item = pendingRef.current.find((candidate) => candidate.key === key);
    if (!item) {
      return;
    }
    const contentType = effectiveContentType(file);
    const limit = maxBytesRef.current;
    if (limit !== null && file.size > limit) {
      upsertComposerDraftAttachment(draftKey, {
        ...item,
        filename: file.name,
        size: file.size,
        contentType,
        state: "error",
        error: t("messages.fileTooLarge", { limit: formatAttachmentLimit(limit) }),
      });
      return;
    }
    const finish = (previewUrl: string | undefined) => {
      if (!pendingRef.current.some((candidate) => candidate.key === key)) {
        if (previewUrl && previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(previewUrl);
        }
        return;
      }
      if (strategy.mode === "channel") {
        void startComposerDraftAttachmentUpload({
          conversationId: draftKey,
          uploadChannelId: strategy.conversationId,
          attachmentKey: key,
          file,
          previewUrl,
          label: item.label,
        });
      } else {
        upsertComposerDraftAttachment(draftKey, {
          ...item,
          filename: file.name,
          size: file.size,
          contentType,
          state: "done",
          file,
          previewUrl,
          error: undefined,
        });
      }
    };
    if (!contentType.startsWith("image/")) {
      finish(undefined);
    } else if (isTiff(contentType)) {
      void displayableObjectUrl(new Blob([file], { type: contentType })).then(finish);
    } else {
      finish(URL.createObjectURL(file));
    }
  }

  function fillPendingNative(key: string, nativeFile: NativeDraftFile): void {
    const item = pendingRef.current.find((candidate) => candidate.key === key);
    if (!item) {
      releaseNativeDraftFiles([nativeFile.nativeRef]);
      return;
    }
    const contentType = effectiveNativeContentType(nativeFile.contentType, nativeFile.filename);
    const limit = maxBytesRef.current;
    if (limit !== null && nativeFile.size > limit) {
      releaseNativeDraftFiles([nativeFile.nativeRef]);
      upsertComposerDraftAttachment(draftKey, {
        ...item,
        filename: nativeFile.filename,
        size: nativeFile.size,
        contentType,
        state: "error",
        error: t("messages.fileTooLarge", { limit: formatAttachmentLimit(limit) }),
      });
      return;
    }
    if (strategy.mode === "channel") {
      void startComposerDraftAttachmentUpload({
        conversationId: draftKey,
        uploadChannelId: strategy.conversationId,
        attachmentKey: key,
        nativeFile: { ...nativeFile, contentType },
        previewUrl: nativeFile.previewDataUrl,
        label: item.label,
      });
    } else {
      upsertComposerDraftAttachment(draftKey, {
        ...item,
        filename: nativeFile.filename,
        size: nativeFile.size,
        contentType,
        state: "done",
        nativeRef: nativeFile.nativeRef,
        previewUrl: nativeFile.previewDataUrl,
        error: undefined,
      });
    }
  }

  function failPending(key: string, reason?: "too_large"): void {
    const item = pendingRef.current.find((candidate) => candidate.key === key);
    if (!item) {
      return;
    }
    const limit = maxBytesRef.current;
    const error =
      reason === "too_large" && limit !== null
        ? t("messages.fileTooLarge", { limit: formatAttachmentLimit(limit) })
        : t("messages.couldntReadFile");
    upsertComposerDraftAttachment(draftKey, {
      ...item,
      state: "error",
      error,
    });
  }

  function addFiles(files: FileList | File[]): void {
    const list = Array.from(files);
    const keys = reservePending(
      list.map((file) => ({ filename: file.name, contentType: effectiveContentType(file) })),
    );
    keys.forEach((key, index) => fillPending(key, list[index]!));
  }

  function addNativeFiles(files: NativeDraftFile[]): void {
    const keys = reservePending(
      files.map((file) => ({
        filename: file.filename,
        contentType: effectiveNativeContentType(file.contentType, file.filename),
      })),
    );
    files.forEach((file, index) => {
      const key = keys[index];
      if (key) {
        fillPendingNative(key, file);
      } else {
        releaseNativeDraftFiles([file.nativeRef]);
      }
    });
  }

  function removePending(key: string): void {
    if (disabled) {
      return;
    }
    notifyEdit();
    setPendingValue((curr) => curr.filter((p) => p.key !== key));
    removeComposerDraftAttachment(draftKey, key);
  }

  return {
    draftKey,
    draft,
    caret,
    pending,
    sending: strategy.mode === "channel" ? send.isPending : strategy.sending,
    current: () => ({
      text: draftRef.current,
      caret: caretRef.current,
      pendingCount: pendingRef.current.length,
    }),
    updateDraft,
    updateCaret,
    submit,
    clear,
    addFiles,
    addNativeFiles,
    reservePending,
    fillPending,
    fillPendingNative,
    failPending,
    removePending,
  };
}

/** The attachment a send was refused for because it no longer exists (an
 *  upload left unsent long enough for the server to clean it up). */
function unavailableAttachmentId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null;
  }
  try {
    const body = JSON.parse(error.body) as { code?: unknown; attachment_id?: unknown };
    return body.code === "attachment_outside_channel" && typeof body.attachment_id === "string"
      ? body.attachment_id
      : null;
  } catch {
    return null;
  }
}
