import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { apiPaths, type ArtifactAnchor, type AttachmentDto } from "@silverhand/shared";
import { Button } from "@/components/ui/button";
import { AttachFileIcon, CloseIcon, QuoteSelectionIcon, SelectTextIcon } from "@/icons";
import { useCreateArtifactComment } from "@/features/artifacts/hooks/use-artifacts";
import {
  useArtifactMentionDirectory,
  useWebMentionTextarea,
} from "@/features/artifacts/hooks/use-artifact-mentions";
import {
  formatArtifactAnchorPreview,
  useArtifactNativeComposer,
} from "@/features/artifacts/hooks/use-artifact-native-composer";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import {
  artifactAnchorDraftKey,
  clearArtifactCommentDraft,
  getArtifactCommentDraft,
  setArtifactCommentDraft,
  type ArtifactPendingAttachment,
} from "@/features/artifacts/model/comment-draft-cache";
import { useNativeComposerPlatform } from "@/features/messages/hooks/use-native-composer";
import { apiUpload, deleteAttachmentBestEffort } from "@/lib/api";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useCompactLayout } from "@/navigation/layout";
import { describeArtifactActionError } from "@/features/artifacts/model/artifact-errors";
import {
  ArtifactMentionButton,
  ArtifactMentionPickerPortal,
  ArtifactPendingAttachments,
} from "./artifact-composer-primitives";

const GAP = 8;
const VIEWPORT_MARGIN = 8;

export interface FloatingPopoverRect {
  top: number;
  bottom: number;
  centerX: number;
}

function anchorPreviewText(anchor: ArtifactAnchor): string {
  return formatArtifactAnchorPreview(anchor, 64);
}

/**
 * Non-intrusive bottom pill shown on compact touch devices while text is
 * selected in an artifact, so iOS selection handles and the native callout bar
 * stay usable until the user explicitly chooses to comment.
 */
export function MobileSelectionCommentBar({
  anchor,
  onComment,
  onDismiss,
}: {
  anchor: ArtifactAnchor;
  onComment: () => void;
  onDismiss: () => void;
}): JSX.Element {
  return createPortal(
    <div
      data-artifact-selection-bar
      className="pointer-events-none fixed inset-x-0 bottom-0 z-(--z-popover) flex justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))]"
    >
      <div
        onPointerDown={(e) => e.preventDefault()}
        className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-(--floating-radius) border border-white/15 bg-(--bg-structure-dark) py-1.5 pl-3 pr-1.5 text-xs text-(--text-on-structure) shadow-popover"
      >
        <QuoteSelectionIcon className="size-3.5 shrink-0 opacity-75" aria-hidden />
        <span className="max-w-44 truncate text-(--text-on-structure)/85">
          {anchorPreviewText(anchor)}
        </span>
        <button
          type="button"
          onClick={onComment}
          className="inline-flex h-7 shrink-0 items-center justify-center rounded-(--control-radius) bg-(--bg-control-primary) px-3 text-xs font-medium text-(--text-on-control-primary) transition-colors hover:bg-(--bg-control-primary-hover) focus-outline"
        >
          {t("conversationShell.artifactComment")}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("common.close")}
          title={t("common.close")}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-(--text-on-structure)/70 transition-colors hover:bg-white/12 hover:text-(--text-on-structure) focus-outline"
        >
          <CloseIcon className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>,
    document.body,
  );
}

interface FloatingCommentPopoverProps {
  rect: FloatingPopoverRect;
  anchor: ArtifactAnchor;
  artifactId: string;
  conversationId: string;
  workspaceId?: string | null;
  composerDirectory?: ComposerDirectory;
  activeVersion: number;
  /** Scroll container holding the anchored content; scrolling elsewhere (e.g. sibling chat) must NOT close the popover. */
  scrollContainerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * iOS native Liquid Glass anchored comment composer. Mounted in-tree so
 * `useNativeComposer` resolves the enclosing `[data-panel]` on both iPhone and
 * iPad, while a dismiss scrim covers the preview (including sandboxed iframes).
 */
function NativeFloatingCommentComposer({
  anchor,
  artifactId,
  conversationId,
  workspaceId,
  composerDirectory,
  activeVersion,
  onClose,
}: Omit<FloatingCommentPopoverProps, "rect" | "scrollContainerRef">): JSX.Element {
  const compact = useCompactLayout();
  const draftKey = artifactAnchorDraftKey(artifactId, anchor);
  const [body, setBody] = useState(() => getArtifactCommentDraft(draftKey).body);
  const [caret, setCaret] = useState(body.length);
  const [pendingAttachments, setPendingAttachments] = useState<ArtifactPendingAttachment[]>(
    () => getArtifactCommentDraft(draftKey).attachments,
  );
  const composerHostRef = useRef<HTMLDivElement>(null);
  const mountedDraftKeyRef = useRef(draftKey);
  const mountedRef = useRef(true);
  const resolvingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const mention = useArtifactMentionDirectory({
    conversationId,
    workspaceId,
    directory: composerDirectory,
  });
  const createMutation = useCreateArtifactComment(artifactId, conversationId);

  useEffect(() => {
    if (mountedDraftKeyRef.current !== draftKey) return;
    setArtifactCommentDraft(draftKey, { body, attachments: pendingAttachments });
  }, [draftKey, body, pendingAttachments]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const addPendingAttachment = useCallback((attachment: ArtifactPendingAttachment) => {
    setPendingAttachments((prev) => [...prev, attachment]);
  }, []);

  const removePendingAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const handleChange = useCallback((nextText: string, nextCaret: number) => {
    setBody(nextText);
    setCaret(nextCaret);
  }, []);

  const submit = useCallback(
    (asDraft: boolean, overrideBody?: string) => {
      const trimmed = (overrideBody ?? body).trim();
      if ((!trimmed && pendingAttachments.length === 0) || createMutation.isPending) return;
      const attIds = pendingAttachments.map((a) => a.id);
      const dispatch = (resolvedBody: string) => {
        createMutation.mutate(
          {
            body: resolvedBody,
            version: activeVersion,
            anchor,
            attachmentIds: attIds,
            draft: asDraft,
          },
          {
            onSuccess: () => {
              clearArtifactCommentDraft(draftKey, { sentAttachmentIds: attIds });
              for (const att of pendingAttachments) {
                if (att.previewUrl?.startsWith("blob:")) {
                  URL.revokeObjectURL(att.previewUrl);
                }
              }
              setBody("");
              setCaret(0);
              setPendingAttachments([]);
              onClose();
            },
            onError: (err) => {
              toast.error(describeArtifactActionError(err, t("conversationShell.artifactComment")));
            },
          },
        );
      };
      const resolved = mention.resolveBodySyncOrAsync(trimmed);
      if (typeof resolved === "string") {
        dispatch(resolved);
        return;
      }
      if (resolvingRef.current) return;
      resolvingRef.current = true;
      void resolved
        .then((finalBody) => {
          if (mountedRef.current) dispatch(finalBody);
        })
        .finally(() => {
          resolvingRef.current = false;
        });
    },
    [activeVersion, anchor, body, createMutation, draftKey, mention, onClose, pendingAttachments],
  );

  const canSubmit =
    (Boolean(body.trim()) || pendingAttachments.length > 0) && !createMutation.isPending;

  useArtifactNativeComposer({
    host: composerHostRef,
    shown: true,
    draftKey: `artifact-anchor:${draftKey}`,
    conversationId,
    anchor,
    anchorCancelLabel: t("common.close"),
    onCancelAnchor: onClose,
    body,
    caret,
    onChange: handleChange,
    pendingAttachments,
    onAddAttachment: addPendingAttachment,
    onRemoveAttachment: removePendingAttachment,
    submitting: createMutation.isPending,
    canSubmit,
    autoFocus: true,
    mention,
    onSubmit: submit,
  });

  return (
    <>
      <div ref={composerHostRef} data-native-composer className="sr-only" />
      {compact ? (
        createPortal(
          <div
            aria-hidden
            onClick={onClose}
            className="fixed inset-0 z-(--z-popover) bg-black/15"
          />,
          document.body,
        )
      ) : (
        <div
          aria-hidden
          onClick={onClose}
          className="absolute inset-0 z-(--z-popover) bg-black/10"
        />
      )}
    </>
  );
}

/**
 * Floating anchored comment composer opened directly after selecting text (in
 * Markdown or HTML preview) or picking an element in the HTML sandbox.
 *
 * Uses the native Liquid Glass composer on iOS, and keeps `Cmd/Ctrl+C` working
 * on the selected quote on Desktop/Web when the textarea has no internal
 * selection.
 */
export function FloatingCommentPopover(props: FloatingCommentPopoverProps): JSX.Element {
  const nativeComposer = useNativeComposerPlatform();
  if (nativeComposer) {
    return (
      <NativeFloatingCommentComposer
        anchor={props.anchor}
        artifactId={props.artifactId}
        conversationId={props.conversationId}
        workspaceId={props.workspaceId}
        composerDirectory={props.composerDirectory}
        activeVersion={props.activeVersion}
        onClose={props.onClose}
      />
    );
  }
  return <WebFloatingCommentPopover {...props} />;
}

function WebFloatingCommentPopover({
  rect,
  anchor,
  artifactId,
  conversationId,
  workspaceId,
  composerDirectory,
  activeVersion,
  scrollContainerRef,
  onClose,
}: FloatingCommentPopoverProps): JSX.Element {
  const compact = useCompactLayout();
  const draftKey = artifactAnchorDraftKey(artifactId, anchor);
  const [body, setBody] = useState(() => getArtifactCommentDraft(draftKey).body);
  const [pendingAttachments, setPendingAttachments] = useState<ArtifactPendingAttachment[]>(
    () => getArtifactCommentDraft(draftKey).attachments,
  );
  const [uploadingFile, setUploadingFile] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedDraftKeyRef = useRef(draftKey);
  const resolvingRef = useRef(false);
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 320,
    height: 148,
  });

  const mention = useArtifactMentionDirectory({
    conversationId,
    workspaceId,
    directory: composerDirectory,
  });
  const webMention = useWebMentionTextarea({
    value: body,
    onChange: setBody,
    textareaRef,
    mention,
  });
  const createMutation = useCreateArtifactComment(artifactId, conversationId);

  // Track visual viewport keyboard height on compact mobile web so the
  // bottom-docked composer rides cleanly above the software keyboard.
  useEffect(() => {
    if (!compact) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      setKeyboardInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [compact]);

  // Persist draft text + pending attachments for this mounted key only.
  // Callers mount with `key={artifactAnchorDraftKey(...)}` so switching anchors
  // remounts cleanly; guarding against key drift also guarantees stale state
  // can never overwrite another draft's attachments.
  useEffect(() => {
    if (mountedDraftKeyRef.current !== draftKey) return;
    setArtifactCommentDraft(draftKey, { body, attachments: pendingAttachments });
  }, [draftKey, body, pendingAttachments]);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [anchor]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null;
      if (popoverRef.current?.contains(target)) return;
      if (target?.closest?.("[data-composer-picker]")) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onScroll = (): void => {
      onClose();
    };
    const scrollEl = compact ? null : (scrollContainerRef?.current ?? null);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    if (scrollEl) {
      scrollEl.addEventListener("scroll", onScroll, { passive: true });
    }
    if (!compact) {
      window.addEventListener("resize", onClose);
    }
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      if (scrollEl) {
        scrollEl.removeEventListener("scroll", onScroll);
      }
      if (!compact) {
        window.removeEventListener("resize", onClose);
      }
    };
  }, [compact, onClose, scrollContainerRef]);

  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    setSize((prev) =>
      Math.abs(prev.width - box.width) < 1 && Math.abs(prev.height - box.height) < 1
        ? prev
        : { width: box.width, height: box.height },
    );
  }, [pendingAttachments.length, body]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const fileList = Array.from(files);
      if (fileList.length === 0) return;
      setUploadingFile(true);
      try {
        for (const file of fileList) {
          const form = new FormData();
          form.append("file", file, file.name || "attachment");
          const uploaded = await apiUpload<AttachmentDto>(
            apiPaths.channelAttachments(conversationId),
            form,
          );
          if (!mountedRef.current) {
            void deleteAttachmentBestEffort(uploaded.id);
            return;
          }
          const previewUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
          setPendingAttachments((prev) => [
            ...prev,
            {
              id: uploaded.id,
              filename: uploaded.filename,
              previewUrl,
              size: uploaded.size,
              contentType: uploaded.content_type,
            },
          ]);
        }
      } catch (err) {
        if (mountedRef.current) {
          toast.error(describeArtifactActionError(err, t("conversationShell.artifactAttachImage")));
        }
      } finally {
        if (mountedRef.current) {
          setUploadingFile(false);
        }
      }
    },
    [conversationId],
  );

  const removePendingAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const submit = useCallback(
    (asDraft: boolean) => {
      const trimmed = body.trim();
      if ((!trimmed && pendingAttachments.length === 0) || createMutation.isPending) return;
      const attIds = pendingAttachments.map((a) => a.id);
      const dispatch = (resolvedBody: string) => {
        createMutation.mutate(
          {
            body: resolvedBody,
            version: activeVersion,
            anchor,
            attachmentIds: attIds,
            draft: asDraft,
          },
          {
            onSuccess: () => {
              clearArtifactCommentDraft(draftKey, { sentAttachmentIds: attIds });
              for (const att of pendingAttachments) {
                if (att.previewUrl?.startsWith("blob:")) {
                  URL.revokeObjectURL(att.previewUrl);
                }
              }
              setBody("");
              setPendingAttachments([]);
              onClose();
            },
            onError: (err) => {
              toast.error(describeArtifactActionError(err, t("conversationShell.artifactComment")));
            },
          },
        );
      };
      const resolved = mention.resolveBodySyncOrAsync(trimmed);
      if (typeof resolved === "string") {
        dispatch(resolved);
        return;
      }
      if (resolvingRef.current) return;
      resolvingRef.current = true;
      void resolved
        .then((finalBody) => {
          if (mountedRef.current) dispatch(finalBody);
        })
        .finally(() => {
          resolvingRef.current = false;
        });
    },
    [activeVersion, anchor, body, createMutation, draftKey, mention, onClose, pendingAttachments],
  );

  const copySelectedQuote = useCallback(() => {
    if (anchor.kind !== "text_quote") return;
    void navigator.clipboard.writeText(anchor.quote).then(() => {
      toast.success(t("messages.copied"));
    });
    onClose();
  }, [anchor, onClose]);

  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - size.width - VIEWPORT_MARGIN);
  const left = Math.min(maxLeft, Math.max(VIEWPORT_MARGIN, rect.centerX - size.width / 2));

  const spaceBelow = window.innerHeight - rect.bottom - GAP - VIEWPORT_MARGIN;
  const placeBelow = spaceBelow >= size.height || rect.top < size.height + GAP + VIEWPORT_MARGIN;
  const rawTop = placeBelow ? rect.bottom + GAP : rect.top - GAP - size.height;
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - size.height - VIEWPORT_MARGIN);
  const top = Math.min(maxTop, Math.max(VIEWPORT_MARGIN, rawTop));

  const AnchorIcon = anchor.kind === "text_quote" ? QuoteSelectionIcon : SelectTextIcon;
  const canSubmit =
    (Boolean(body.trim()) || pendingAttachments.length > 0) &&
    !createMutation.isPending &&
    !uploadingFile;

  const composerInner = (
    <>
      {/* Subtle anchor context bar */}
      <div className="flex items-center gap-1.5 border-b border-border-subtle px-3 py-2 text-(length:--text-meta) text-text-muted">
        <AnchorIcon className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{anchorPreviewText(anchor)}</span>
        <button
          type="button"
          onClick={onClose}
          className="flex size-5 shrink-0 items-center justify-center rounded-(--chip-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
          aria-label={t("common.close")}
          title={t("common.close")}
        >
          <CloseIcon className="size-3" aria-hidden />
        </button>
      </div>

      <ArtifactPendingAttachments
        attachments={pendingAttachments}
        onRemove={removePendingAttachment}
      />

      <textarea
        ref={textareaRef}
        value={body}
        {...webMention.textareaHandlers}
        onPaste={(e) => {
          if (e.clipboardData.files.length > 0) {
            e.preventDefault();
            void uploadFiles(e.clipboardData.files);
          }
        }}
        onKeyDown={(e) => {
          if (webMention.picker.handleKeyDown(e)) return;
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            submit(false);
          } else if (
            (e.metaKey || e.ctrlKey) &&
            e.key.toLowerCase() === "c" &&
            anchor.kind === "text_quote" &&
            e.currentTarget.selectionStart === e.currentTarget.selectionEnd
          ) {
            e.preventDefault();
            copySelectedQuote();
          }
        }}
        rows={compact ? 2 : 3}
        placeholder={t("conversationShell.artifactCommentPlaceholder")}
        className={cn(
          "w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 leading-relaxed text-text-primary placeholder:text-text-muted focus:outline-none",
          compact ? "text-base" : "text-xs",
        )}
      />

      <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-1">
        <div className="flex items-center gap-0.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) {
                void uploadFiles(e.target.files);
                e.target.value = "";
              }
            }}
          />
          <button
            type="button"
            disabled={uploadingFile}
            onClick={() => fileInputRef.current?.click()}
            className="flex size-7 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:opacity-40"
            aria-label={t("conversationShell.artifactAttachImage")}
            title={t("conversationShell.artifactAttachImage")}
          >
            <AttachFileIcon className="size-3.5" aria-hidden />
          </button>
          {mention.offersMentions ? (
            <ArtifactMentionButton
              onClick={webMention.triggerMention}
              disabled={createMutation.isPending}
              iconClassName="size-3.5"
            />
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="neutral"
            size={compact ? "sm" : "xs"}
            disabled={!canSubmit}
            onClick={() => submit(true)}
          >
            {t("conversationShell.artifactSaveDraft")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size={compact ? "sm" : "xs"}
            disabled={!canSubmit}
            onClick={() => submit(false)}
          >
            {t("conversationShell.artifactComment")}
          </Button>
        </div>
      </div>
      <ArtifactMentionPickerPortal
        open={webMention.picker.pickerShown}
        anchorRef={popoverRef}
        view={webMention.picker.pickerView}
        active={webMention.picker.active}
        onPick={webMention.picker.insertPick}
        onHover={webMention.picker.setActive}
        agentAvatarUrls={mention.agentAvatarUrls}
        humanAvatarUrls={mention.humanAvatarUrls}
      />
    </>
  );

  if (compact) {
    return createPortal(
      <>
        <div aria-hidden onClick={onClose} className="fixed inset-0 z-(--z-popover) bg-black/20" />
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={t("conversationShell.artifactComment")}
          data-popover-frame="toolbar"
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: keyboardInset,
            paddingBottom: keyboardInset > 0 ? 4 : "max(8px, env(safe-area-inset-bottom))",
          }}
          className="z-(--z-popover) flex flex-col overflow-hidden rounded-t-2xl border-t border-border bg-bg-floating text-text-primary shadow-popover"
        >
          {composerInner}
        </div>
      </>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t("conversationShell.artifactComment")}
      data-popover-frame="toolbar"
      style={{ position: "fixed", top, left }}
      className="z-(--z-popover) flex w-80 max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-(--floating-radius) bg-bg-floating text-xs text-text-primary shadow-popover"
    >
      {composerInner}
    </div>,
    document.body,
  );
}
