import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { apiPaths, type ArtifactAnchor, type AttachmentDto } from "@silverhand/shared";
import { Button } from "@/components/ui/button";
import {
  AttachFileIcon,
  AttachmentIcon,
  CloseIcon,
  QuoteSelectionIcon,
  SelectTextIcon,
} from "@/icons";
import { useCreateArtifactComment } from "@/features/artifacts/hooks/use-artifacts";
import {
  artifactAnchorDraftKey,
  clearArtifactCommentDraft,
  getArtifactCommentDraft,
  setArtifactCommentDraft,
  type ArtifactPendingAttachment,
} from "@/features/artifacts/model/comment-draft-cache";
import { apiUpload, deleteAttachmentBestEffort } from "@/lib/api";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";

const GAP = 8;
const VIEWPORT_MARGIN = 8;

export interface FloatingPopoverRect {
  top: number;
  bottom: number;
  centerX: number;
}

function anchorPreviewText(anchor: ArtifactAnchor): string {
  if (anchor.kind === "text_quote") {
    const q = anchor.quote.replace(/\s+/g, " ").trim();
    return q.length > 64 ? `${q.slice(0, 64)}…` : q;
  }
  const base = anchor.label?.trim() || anchor.text_excerpt?.trim() || anchor.selector;
  return base.length > 64 ? `${base.slice(0, 64)}…` : base;
}

/**
 * Floating anchored comment composer opened directly after selecting text (in
 * Markdown or HTML preview) or picking an element in the HTML sandbox.
 *
 * Keeps `Cmd/Ctrl+C` working on the selected quote when the textarea has no
 * internal selection, so drag-select + copy never regresses.
 */
export function FloatingCommentPopover({
  rect,
  anchor,
  artifactId,
  conversationId,
  activeVersion,
  scrollContainerRef,
  onClose,
}: {
  rect: FloatingPopoverRect;
  anchor: ArtifactAnchor;
  artifactId: string;
  conversationId: string;
  activeVersion: number;
  /** Scroll container holding the anchored content; scrolling elsewhere (e.g. sibling chat) must NOT close the popover. */
  scrollContainerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}): JSX.Element {
  const draftKey = artifactAnchorDraftKey(artifactId, anchor);
  const [body, setBody] = useState(() => getArtifactCommentDraft(draftKey).body);
  const [pendingAttachments, setPendingAttachments] = useState<ArtifactPendingAttachment[]>(
    () => getArtifactCommentDraft(draftKey).attachments,
  );
  const [uploadingFile, setUploadingFile] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedDraftKeyRef = useRef(draftKey);
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 320,
    height: 148,
  });

  const createMutation = useCreateArtifactComment(artifactId, conversationId);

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
      if (popoverRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onScroll = (): void => {
      onClose();
    };
    const scrollEl = scrollContainerRef?.current ?? null;
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    if (scrollEl) {
      scrollEl.addEventListener("scroll", onScroll, { passive: true });
    }
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      if (scrollEl) {
        scrollEl.removeEventListener("scroll", onScroll);
      }
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, scrollContainerRef]);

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
            { id: uploaded.id, filename: uploaded.filename, previewUrl },
          ]);
        }
      } catch (err) {
        if (mountedRef.current) {
          toast.error(err instanceof Error ? err.message : String(err));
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
      createMutation.mutate(
        {
          body: trimmed,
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
            toast.error(err instanceof Error ? err.message : String(err));
          },
        },
      );
    },
    [activeVersion, anchor, body, createMutation, draftKey, onClose, pendingAttachments],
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

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t("conversationShell.artifactComment")}
      data-popover-frame="toolbar"
      style={{ position: "fixed", top, left }}
      className="z-(--z-popover) flex w-80 max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-(--floating-radius) bg-bg-floating text-xs text-text-primary shadow-popover"
    >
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

      {pendingAttachments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
          {pendingAttachments.map((att) =>
            att.previewUrl ? (
              <div
                key={att.id}
                className="relative overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-inset"
              >
                <img src={att.previewUrl} alt={att.filename} className="size-11 object-cover" />
                <button
                  type="button"
                  onClick={() => removePendingAttachment(att.id)}
                  className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-bg-floating/90 text-text-primary shadow-xs hover:bg-bg-hover"
                  aria-label={t("conversationShell.artifactDeleteComment")}
                >
                  <CloseIcon className="size-2.5" aria-hidden />
                </button>
              </div>
            ) : (
              <div
                key={att.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-(--chip-radius) border border-border-subtle bg-bg-inset py-1 pl-2 pr-1 text-(length:--text-meta) text-text-secondary"
                title={att.filename}
              >
                <AttachmentIcon className="size-3 shrink-0 text-text-muted" aria-hidden />
                <span className="max-w-36 truncate">{att.filename}</span>
                <button
                  type="button"
                  onClick={() => removePendingAttachment(att.id)}
                  className="flex size-4 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-bg-hover hover:text-text-primary"
                  aria-label={t("conversationShell.artifactDeleteComment")}
                >
                  <CloseIcon className="size-2.5" aria-hidden />
                </button>
              </div>
            ),
          )}
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length > 0) {
            e.preventDefault();
            void uploadFiles(e.clipboardData.files);
          }
        }}
        onKeyDown={(e) => {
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
        rows={3}
        placeholder={t("conversationShell.artifactCommentPlaceholder")}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-xs leading-relaxed text-text-primary placeholder:text-text-muted focus:outline-none"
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
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="neutral"
            size="xs"
            disabled={!canSubmit}
            onClick={() => submit(true)}
          >
            {t("conversationShell.artifactSaveDraft")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            disabled={!canSubmit}
            onClick={() => submit(false)}
          >
            {t("conversationShell.artifactComment")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
