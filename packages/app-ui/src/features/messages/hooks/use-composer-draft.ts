import { useEffect, useRef, useState } from "react";
import { displayableObjectUrl, isTiff } from "@/lib/tiff";
import {
  rewriteShorthandReferences,
  type ShorthandResolver,
} from "@silverhand/shared/reference-markdown";
import {
  isGenericMimeHint,
  mimeFromFilename,
  type QuotedMessagePreviewDto,
} from "@silverhand/shared";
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
  patchComposerDraftAttachmentPreview,
  patchComposerDraftQuoteReply,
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
import { extractVideoPosterUrl } from "../model/video-poster";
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

export type ComposerSendPayload = {
  /** Trimmed draft text (may be empty when sending attachments only). */
  content: string;
  /** Ready attachments (`state === "done"`). */
  attachments: PendingAttachment[];
};

export type ComposerStageFileInput = {
  draftKey: string;
  item: PendingAttachment;
  contentType: string;
  previewUrl: string | undefined;
  file?: File;
  nativeFile?: NativeDraftFile;
};

export type ComposerSubmitContext = {
  draftKey: string;
  content: string;
  pending: PendingAttachment[];
  quoteReply: QuotedMessagePreviewDto | null;
  clearUi: () => void;
  restoreUi: (snapshot: ComposerDraftSnapshot) => void;
  isMounted: () => boolean;
};

/** Behavioral delivery contract injected into {@link useComposerDraft}. */
export interface ComposerDraftStrategy {
  draftKey: string;
  sending: boolean;
  onMountPending?: (pending: ReadonlyArray<PendingAttachment>) => void;
  stageFile: (input: ComposerStageFileInput) => void;
  submit: (context: ComposerSubmitContext) => void;
  onEdit?: (draft: { text: string; caret: number }) => void;
  getUnmountSnapshot?: () => ComposerDraftSnapshot | null;
  onClear?: () => void;
}

export interface ComposerDraft {
  draftKey: string;
  draft: string;
  caret: number;
  pending: PendingAttachment[];
  quoteReply: QuotedMessagePreviewDto | null;
  sending: boolean;
  /** The latest draft, for edits made outside a render. */
  current: () => { text: string; caret: number; pendingCount: number };
  updateDraft: (text: string, caret: number) => void;
  updateCaret: (caret: number) => void;
  setQuoteReply: (next: QuotedMessagePreviewDto | null) => void;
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
 * Shared composer draft and attachment lifecycle.
 *
 * Persists in `composer-draft-cache` across unmount and owns attachment
 * reservation, per-file size pre-check, labels, previews, and iOS `nativeRef`
 * cleanup once. Delivery behavior (eager channel upload vs deferred first-send)
 * is injected via `strategy`.
 */
export function useComposerDraft({
  strategy,
  disabled,
}: {
  strategy: ComposerDraftStrategy;
  disabled: boolean;
}): ComposerDraft {
  const { draftKey } = strategy;
  const strategyRef = useRef(strategy);
  strategyRef.current = strategy;
  const pageLive = usePageLive();
  const [initialDraft] = useState(() => readComposerDraft(draftKey));
  const [draft, setDraftState] = useState(initialDraft?.text ?? "");
  const [caret, setCaretState] = useState(initialDraft?.caret ?? 0);
  const [pending, setPendingState] = useState<PendingAttachment[]>(
    () => initialDraft?.pending ?? [],
  );
  const [quoteReply, setQuoteReplyState] = useState<QuotedMessagePreviewDto | null>(
    () => initialDraft?.quoteReply ?? null,
  );
  // Async callbacks and the unmount write read these, not stale render state.
  const draftRef = useRef(draft);
  const caretRef = useRef(caret);
  const pendingRef = useRef<PendingAttachment[]>(pending);
  const quoteReplyRef = useRef<QuotedMessagePreviewDto | null>(quoteReply);
  const pageLiveRef = useRef(pageLive);
  pageLiveRef.current = pageLive;
  const wasPageLiveRef = useRef(pageLive);
  const mountedRef = useRef(true);
  const maxAttachmentBytes = useMaxAttachmentBytes();
  const maxBytesRef = useRef(maxAttachmentBytes);
  maxBytesRef.current = maxAttachmentBytes;

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    strategyRef.current.onMountPending?.(pendingRef.current);
  }, [draftKey]);

  useEffect(() => {
    return subscribeComposerDraft(draftKey, (event) => {
      if (event.type === "clear") {
        strategyRef.current.onClear?.();
        draftRef.current = "";
        caretRef.current = 0;
        pendingRef.current = [];
        quoteReplyRef.current = null;
        setDraftState("");
        setCaretState(0);
        setPendingState([]);
        setQuoteReplyState(null);
        return;
      }
      if (event.type === "quote-patch") {
        quoteReplyRef.current = event.quoteReply;
        setQuoteReplyState(event.quoteReply);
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
    if (!becameLive || strategyRef.current.getUnmountSnapshot?.()) {
      return;
    }
    const cached = readComposerDraft(draftKey);
    const nextText = cached?.text ?? "";
    const nextCaret = cached?.caret ?? 0;
    const nextPending = cached?.pending ?? [];
    const nextQuote = cached?.quoteReply ?? null;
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
    quoteReplyRef.current = nextQuote;
    setQuoteReplyState(nextQuote);
  }, [pageLive, draftKey]);

  // A buried non-live stack frame without an active strategy override skips
  // writing so simultaneous stack teardown never overwrites a foreground draft.
  useEffect(() => {
    return () => {
      const override = strategyRef.current.getUnmountSnapshot?.() ?? null;
      if (!pageLiveRef.current && !override) {
        return;
      }
      const snapshot: ComposerDraftSnapshot = override ?? {
        conversationId: draftKey,
        text: draftRef.current,
        caret: caretRef.current,
        pending: pendingRef.current,
        quoteReply: quoteReplyRef.current,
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

  function updateDraft(nextDraft: string, nextCaret: number): void {
    strategyRef.current.onEdit?.({ text: draftRef.current, caret: caretRef.current });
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

  function setQuoteReply(next: QuotedMessagePreviewDto | null): void {
    strategyRef.current.onEdit?.({ text: draftRef.current, caret: caretRef.current });
    quoteReplyRef.current = next;
    setQuoteReplyState(next);
    patchComposerDraftQuoteReply(draftKey, next);
  }

  function clear(): void {
    strategyRef.current.onClear?.();
    clearComposerDraft(draftKey);
  }

  function submit(): void {
    // Refs, not state: a native composer sets the text it sends in the same
    // turn as the send.
    const content = draftRef.current.trim();
    const currentPending = pendingRef.current;
    const currentQuote = quoteReplyRef.current;
    if (disabled || pendingAttachmentsBlockSend(currentPending)) {
      return;
    }
    strategyRef.current.submit({
      draftKey,
      content,
      pending: currentPending,
      quoteReply: currentQuote,
      clearUi: () => {
        draftRef.current = "";
        caretRef.current = 0;
        pendingRef.current = [];
        quoteReplyRef.current = null;
        setDraftState("");
        setCaretState(0);
        setPendingState([]);
        setQuoteReplyState(null);
      },
      restoreUi: (snapshot) => {
        draftRef.current = snapshot.text;
        caretRef.current = snapshot.caret;
        pendingRef.current = snapshot.pending;
        quoteReplyRef.current = snapshot.quoteReply ?? null;
        setDraftState(snapshot.text);
        setCaretState(snapshot.caret);
        setPendingState(snapshot.pending);
        setQuoteReplyState(snapshot.quoteReply ?? null);
      },
      isMounted: () => mountedRef.current,
    });
  }

  /** Holds a card for each file before its bytes arrive, so it shows at once;
   *  `fillPending` then stages or uploads into it. Returns the cards' keys,
   *  fewer than asked once the draft is full. */
  function reservePending(entries: { filename: string; contentType: string }[]): string[] {
    const slotsLeft = MAX_ATTACHMENTS - pendingRef.current.length;
    if (disabled || entries.length === 0 || slotsLeft <= 0) {
      return [];
    }
    strategyRef.current.onEdit?.({ text: draftRef.current, caret: caretRef.current });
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
      strategyRef.current.stageFile({
        draftKey,
        item,
        contentType,
        previewUrl,
        file,
      });
    };
    if (contentType.startsWith("image/")) {
      if (isTiff(contentType)) {
        void displayableObjectUrl(new Blob([file], { type: contentType })).then(finish);
      } else {
        finish(URL.createObjectURL(file));
      }
      return;
    }
    finish(undefined);
    if (contentType.startsWith("video/")) {
      void extractVideoPosterUrl(file).then((posterUrl) => {
        if (!posterUrl) {
          return;
        }
        if (!patchComposerDraftAttachmentPreview(draftKey, key, posterUrl)) {
          URL.revokeObjectURL(posterUrl);
        }
      });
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
    strategyRef.current.stageFile({
      draftKey,
      item,
      contentType,
      previewUrl: nativeFile.previewDataUrl,
      nativeFile: { ...nativeFile, contentType },
    });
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
    strategyRef.current.onEdit?.({ text: draftRef.current, caret: caretRef.current });
    setPendingValue((curr) => curr.filter((p) => p.key !== key));
    removeComposerDraftAttachment(draftKey, key);
  }

  return {
    draftKey,
    draft,
    caret,
    pending,
    quoteReply,
    sending: strategy.sending,
    current: () => ({
      text: draftRef.current,
      caret: caretRef.current,
      pendingCount: pendingRef.current.length,
    }),
    updateDraft,
    updateCaret,
    setQuoteReply,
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

type SubmittingSnapshot = {
  snapshot: ComposerDraftSnapshot;
  editGeneration: number;
  sentAttachmentIds: string[];
};

interface ChannelComposerDraftOptions {
  conversationId: string;
  threadRootId?: string;
  disabled: boolean;
  mentionSource: ComposerMentionSource;
  refetchMentionResolver: () => Promise<ShorthandResolver | null>;
}

/** Channel & thread composer strategy: eager per-file upload + optimistic send with retry. */
export function useChannelComposerDraft({
  conversationId,
  threadRootId,
  disabled,
  mentionSource,
  refetchMentionResolver,
}: ChannelComposerDraftOptions): ComposerDraft {
  const draftKey = threadRootId ? threadDraftKey(conversationId, threadRootId) : conversationId;
  const pageLive = usePageLive();
  const send = useSendMessage(conversationId, threadRootId);
  const retrySendRef = useRef<LogicalSend | undefined>(readComposerDraft(draftKey)?.sendAttempt);
  const editGenerationRef = useRef(0);
  const submittingSnapshotRef = useRef<SubmittingSnapshot | null>(null);

  useEffect(() => {
    if (pageLive && !submittingSnapshotRef.current) {
      retrySendRef.current = readComposerDraft(draftKey)?.sendAttempt;
    }
  }, [pageLive, draftKey]);

  const strategy: ComposerDraftStrategy = {
    draftKey,
    sending: send.isPending,
    onMountPending: (pending) => {
      for (const item of pending) {
        if (
          item.state === "uploading" &&
          item.file &&
          !hasComposerDraftInFlightUpload(draftKey, item.key)
        ) {
          void startComposerDraftAttachmentUpload({
            conversationId: draftKey,
            uploadChannelId: conversationId,
            attachmentKey: item.key,
            file: item.file,
            previewUrl: item.previewUrl,
          });
        }
      }
    },
    stageFile: ({ item, previewUrl, file, nativeFile }) => {
      void startComposerDraftAttachmentUpload({
        conversationId: draftKey,
        uploadChannelId: conversationId,
        attachmentKey: item.key,
        file,
        nativeFile,
        previewUrl,
        label: item.label,
      });
    },
    onEdit: ({ text, caret }) => {
      retrySendRef.current = undefined;
      clearComposerSendAttempt(draftKey);
      const submitting = submittingSnapshotRef.current;
      if (submitting) {
        dropSentAttachmentsFromDraft(
          draftKey,
          submitting.snapshot.pending.map((item) => item.key),
        );
        submittingSnapshotRef.current = null;
        patchComposerDraftText(draftKey, text, caret);
      }
      editGenerationRef.current += 1;
    },
    onClear: () => {
      retrySendRef.current = undefined;
      submittingSnapshotRef.current = null;
    },
    getUnmountSnapshot: () => {
      const submitting = submittingSnapshotRef.current;
      if (submitting && editGenerationRef.current === submitting.editGeneration) {
        return submitting.snapshot;
      }
      return null;
    },
    submit: ({ content, pending, quoteReply, clearUi, restoreUi, isMounted }) => {
      const ready = pending
        .filter((p) => p.state === "done" && p.attachment)
        .map((p) => ({ ...p.attachment!, label: p.label }));
      if (!content && ready.length === 0) {
        return;
      }
      const submittedPending = pending.filter((p) => p.state === "done" && p.attachment);
      const sentAttachmentIds = ready.map((item) => item.id);
      const logicalSend =
        retrySendRef.current ?? createLogicalSend(conversationId, threadRootId ?? null);
      retrySendRef.current = undefined;
      const submittedSnapshot: ComposerDraftSnapshot = {
        sendAttempt: logicalSend,
        conversationId: draftKey,
        text: content,
        caret: content.length,
        pending: submittedPending,
        quoteReply,
        updatedAt: Date.now(),
      };
      const editGeneration = editGenerationRef.current;
      submittingSnapshotRef.current = {
        snapshot: submittedSnapshot,
        editGeneration,
        sentAttachmentIds,
      };
      clearUi();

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
        if (isMounted()) {
          restoreUi(submittedSnapshot);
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
          .mutateAsync({
            content: logicalSend.canonicalContent,
            attachments: ready,
            logicalSend,
            ...(quoteReply ? { quoteMessageId: quoteReply.id, quotedMessage: quoteReply } : {}),
          })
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

      if (logicalSend.canonicalContent !== undefined) {
        dispatch(logicalSend.canonicalContent);
        return;
      }
      if (canResolveShorthandNow(content, mentionSource.sourceKnown)) {
        dispatch(rewriteShorthandReferences(content, mentionSource.resolveShorthand));
        return;
      }
      void refetchMentionResolver()
        .catch(() => null)
        .then((resolver) => {
          dispatch(resolver ? rewriteShorthandReferences(content, resolver) : content);
        });
    },
  };

  return useComposerDraft({ strategy, disabled });
}

interface DeferredComposerDraftOptions {
  draftKey: string;
  disabled: boolean;
  sending: boolean;
  send: (payload: ComposerSendPayload) => void;
  onEdit?: () => void;
}

/** Deferred-upload strategy (e.g. direct-pair first-send): keep validated files on-device until send. */
export function useDeferredComposerDraft({
  draftKey,
  disabled,
  sending,
  send,
  onEdit,
}: DeferredComposerDraftOptions): ComposerDraft {
  const strategy: ComposerDraftStrategy = {
    draftKey,
    sending,
    stageFile: ({ item, contentType, previewUrl, file, nativeFile }) => {
      upsertComposerDraftAttachment(draftKey, {
        ...item,
        filename: nativeFile?.filename ?? file?.name ?? item.filename,
        size: nativeFile?.size ?? file?.size ?? item.size,
        contentType,
        state: "done",
        file,
        nativeRef: nativeFile?.nativeRef,
        previewUrl,
        error: undefined,
      });
    },
    onEdit: () => onEdit?.(),
    submit: ({ content, pending }) => {
      const ready = pending.filter(
        (item) =>
          item.state === "done" && (item.file !== undefined || item.nativeRef !== undefined),
      );
      if (!content && ready.length === 0) {
        return;
      }
      send({ content, attachments: ready });
    },
  };

  return useComposerDraft({ strategy, disabled });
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
