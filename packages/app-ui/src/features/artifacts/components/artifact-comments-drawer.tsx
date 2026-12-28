import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiPaths,
  type AgentDto,
  type ArtifactAnchor,
  type ArtifactCommentDto,
  type AttachmentDto,
  type UserDto,
} from "@silverhand/shared";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  AttachFileIcon,
  AttachmentIcon,
  CheckIcon,
  CloseIcon,
  DeleteIcon,
  EditIcon,
  QuoteSelectionIcon,
  SelectTextIcon,
  UndoIcon,
} from "@/icons";
import {
  useArtifactComments,
  useCreateArtifactComment,
  useDeleteArtifactComment,
  useDiscardArtifactDrafts,
  useResolveArtifactComment,
  useSubmitArtifactReview,
  useUpdateArtifactComment,
} from "@/features/artifacts/hooks/use-artifacts";
import {
  artifactDrawerComposerDraftKey,
  artifactReplyDraftKey,
  clearArtifactCommentDraft,
  getArtifactActiveReplyTarget,
  getArtifactCommentDraft,
  setArtifactActiveReplyTarget,
  setArtifactCommentDraft,
  type ArtifactPendingAttachment,
} from "@/features/artifacts/model/comment-draft-cache";
import { Markdown } from "@/features/messages/components/markdown";
import { absoluteTime, RelativeTime } from "@/features/messages/components/relative-time";
import { isCurrentUserId } from "@/features/session/current-user";
import {
  PersonAvatar,
  usePersonDirectory,
  type PersonDirectory,
} from "@/features/tasks/components/person-avatar";
import { useUsersById } from "@/features/users/hooks";
import { apiUpload, deleteAttachmentBestEffort, fetchAttachmentBlob } from "@/lib/api";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";

export type ArtifactCommentsTab = "open" | "resolved" | "drafts";

function formatAnchorLabel(anchor: ArtifactAnchor): string {
  if (anchor.kind === "text_quote") {
    const q = anchor.quote.replace(/\s+/g, " ").trim();
    return q.length > 68 ? `${q.slice(0, 68)}…` : q;
  }
  const base = anchor.label?.trim() || anchor.text_excerpt?.trim() || anchor.selector;
  return base.length > 68 ? `${base.slice(0, 68)}…` : base;
}

function CommentAnchorQuote({
  anchor,
  version,
  activeVersion,
  onClick,
}: {
  anchor: ArtifactAnchor;
  version: number;
  activeVersion: number;
  onClick?: () => void;
}): JSX.Element {
  const label = formatAnchorLabel(anchor);
  const fullText =
    anchor.kind === "text_quote"
      ? anchor.quote
      : anchor.text_excerpt?.trim() || anchor.label?.trim() || anchor.selector;
  const Icon = anchor.kind === "text_quote" ? QuoteSelectionIcon : SelectTextIcon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          className="group/anchor flex max-w-full cursor-pointer items-center gap-1.5 rounded-r-(--chip-radius) border-l-2 border-border py-1 pl-2.5 pr-1.5 text-left text-(length:--text-meta) text-text-muted transition-colors hover:border-text-primary hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          <Icon className="size-3 shrink-0 opacity-75 group-hover/anchor:opacity-100" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {version !== activeVersion ? (
            <span className="shrink-0 font-mono text-(length:--text-badge) tabular-nums opacity-75">
              v{version}
            </span>
          ) : null}
          <ArrowUpRightIcon
            className="size-3 shrink-0 opacity-45 transition-opacity group-hover/anchor:opacity-100"
            aria-hidden
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{fullText}</TooltipContent>
    </Tooltip>
  );
}

function CommentAttachmentItem({ attachmentId }: { attachmentId: string }): JSX.Element | null {
  const [blob, setBlob] = useState<{
    url: string;
    contentType: string;
    filename: string | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    void fetchAttachmentBlob(attachmentId)
      .then((res) => {
        if (!active) {
          if (res.url.startsWith("blob:")) URL.revokeObjectURL(res.url);
          return;
        }
        createdUrl = res.url;
        setBlob(res);
      })
      .catch(() => {
        // Ignore broken/deleted reference attachment silently.
      });
    return () => {
      active = false;
      if (createdUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [attachmentId]);

  if (!blob) return null;
  if (blob.contentType.startsWith("image/")) {
    return (
      <a
        href={blob.url}
        target="_blank"
        rel="noreferrer"
        className="block overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-inset"
      >
        <img
          src={blob.url}
          alt={blob.filename ?? ""}
          className="max-h-36 max-w-full object-contain"
          loading="lazy"
        />
      </a>
    );
  }
  return (
    <a
      href={blob.url}
      download={blob.filename ?? undefined}
      target="_blank"
      rel="noreferrer"
      className="inline-flex max-w-full items-center gap-1.5 rounded-(--chip-radius) border border-border-subtle bg-bg-inset px-2.5 py-1.5 text-(length:--text-meta) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
      title={blob.filename ?? attachmentId}
    >
      <AttachmentIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />
      <span className="truncate">{blob.filename ?? attachmentId}</span>
    </a>
  );
}

function CommentItemRow({
  comment,
  conversationId,
  activeVersion,
  directory,
  agentsByName,
  humansByName,
  isReply,
  canDelete,
  trailingAction,
  onSelectAnchor,
  onEdit,
  onDelete,
  editPending,
  deletePending,
}: {
  comment: ArtifactCommentDto;
  conversationId: string;
  activeVersion: number;
  directory: PersonDirectory;
  agentsByName: Map<string, AgentDto>;
  humansByName: Map<string, UserDto>;
  isReply?: boolean;
  canDelete: boolean;
  trailingAction?: React.ReactNode;
  onSelectAnchor?: (anchor: ArtifactAnchor) => void;
  onEdit: (commentId: string, body: string) => void;
  onDelete: (commentId: string) => void;
  editPending: boolean;
  deletePending: boolean;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [editBody, setEditBody] = useState(comment.body);
  const isMine = comment.author.kind === "user" && isCurrentUserId(comment.author.id);

  const commitEdit = () => {
    const trimmed = editBody.trim();
    if (!trimmed) return;
    if (trimmed !== comment.body) {
      onEdit(comment.id, trimmed);
    }
    setEditing(false);
  };

  return (
    <div className="group space-y-1.5">
      {!isReply && comment.anchor ? (
        <CommentAnchorQuote
          anchor={comment.anchor}
          version={comment.version}
          activeVersion={activeVersion}
          onClick={() => onSelectAnchor?.(comment.anchor!)}
        />
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <PersonAvatar
            person={{
              type: comment.author.kind === "agent" ? "agent" : "user",
              id: comment.author.id,
            }}
            name={comment.author.name}
            size={20}
            {...directory}
          />
          <span className="truncate text-xs font-medium text-text-primary">
            {comment.author.name}
          </span>
          <span
            className="shrink-0 text-(length:--text-meta) text-text-muted"
            title={absoluteTime(comment.created_at)}
          >
            <RelativeTime epochMs={comment.created_at} />
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {isMine && !editing ? (
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => {
                      setEditBody(comment.body);
                      setEditing(true);
                    }}
                    className="flex size-6 items-center justify-center rounded-(--chip-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
                    aria-label={t("conversationShell.artifactEditComment")}
                  >
                    <EditIcon className="size-3" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t("conversationShell.artifactEditComment")}
                </TooltipContent>
              </Tooltip>
              {canDelete ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={deletePending}
                      onClick={() => onDelete(comment.id)}
                      className="flex size-6 items-center justify-center rounded-(--chip-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-danger focus-outline disabled:opacity-40"
                      aria-label={t("conversationShell.artifactDeleteComment")}
                    >
                      <DeleteIcon className="size-3" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {t("conversationShell.artifactDeleteComment")}
                  </TooltipContent>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
          {trailingAction}
        </div>
      </div>

      <div className="pl-7 space-y-2">
        {editing ? (
          <div
            data-composer-shell
            className="flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-(--composer-bg) focus-within:border-border-focus"
          >
            <textarea
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setEditing(false);
                  setEditBody(comment.body);
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  commitEdit();
                }
              }}
              rows={2}
              className="w-full resize-none bg-transparent px-2.5 pt-2 pb-1 text-xs text-text-primary focus:outline-none"
              autoFocus
            />
            <div className="flex items-center justify-end gap-2 px-2 pb-2 pt-1">
              <Button
                type="button"
                variant="cancel"
                size="xs"
                onClick={() => {
                  setEditing(false);
                  setEditBody(comment.body);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={editPending || !editBody.trim()}
                onClick={commitEdit}
              >
                {t("common.save")}
              </Button>
            </div>
          </div>
        ) : comment.body.trim() ? (
          <div className="min-w-0 text-text-primary [&_.markdown-body]:max-w-none [&_.markdown-body]:text-[13px] [&_.markdown-body]:leading-relaxed">
            <Markdown
              content={comment.body}
              conversationId={conversationId}
              agentsByName={agentsByName}
              agentAvatarUrls={directory.agentAvatarUrls as Map<string, string | null>}
              humansByName={humansByName}
            />
          </div>
        ) : null}

        {comment.attachment_ids.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {comment.attachment_ids.map((attId) => (
              <CommentAttachmentItem key={attId} attachmentId={attId} />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ArtifactCommentsDrawer({
  artifactId,
  conversationId,
  activeVersion,
  pendingAnchor,
  onClearPendingAnchor,
  onSelectAnchor,
  activeTab,
  onTabChange,
  onBack,
  onClose,
  compact = false,
}: {
  artifactId: string;
  conversationId: string;
  activeVersion: number;
  pendingAnchor: ArtifactAnchor | null;
  onClearPendingAnchor: () => void;
  onSelectAnchor?: (anchor: ArtifactAnchor) => void;
  activeTab?: ArtifactCommentsTab;
  onTabChange?: (tab: ArtifactCommentsTab) => void;
  /** Compact side-panel mode: renders a bold `← Back` button on the left of the header. */
  onBack?: () => void;
  onClose?: () => void;
  compact?: boolean;
}): JSX.Element {
  const [uncontrolledTab, setUncontrolledTab] = useState<ArtifactCommentsTab>("open");
  const tab = activeTab ?? uncontrolledTab;
  const setTab = useCallback(
    (next: ArtifactCommentsTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange],
  );
  const composerDraftKey = artifactDrawerComposerDraftKey(artifactId);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [body, setBody] = useState(() => getArtifactCommentDraft(composerDraftKey).body);
  const [pendingAttachments, setPendingAttachments] = useState<ArtifactPendingAttachment[]>(
    () => getArtifactCommentDraft(composerDraftKey).attachments,
  );
  const [uploadingFile, setUploadingFile] = useState(false);
  const [replyTargetId, setReplyTargetIdState] = useState<string | null>(() =>
    getArtifactActiveReplyTarget(artifactId),
  );
  const [replyBody, setReplyBody] = useState(() => {
    const initialTarget = getArtifactActiveReplyTarget(artifactId);
    return initialTarget
      ? getArtifactCommentDraft(artifactReplyDraftKey(artifactId, initialTarget)).body
      : "";
  });
  const mountedComposerKeyRef = useRef(composerDraftKey);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const setReplyTargetId = useCallback(
    (next: string | null) => {
      setReplyTargetIdState(next);
      setArtifactActiveReplyTarget(artifactId, next);
      if (next) {
        setReplyBody(getArtifactCommentDraft(artifactReplyDraftKey(artifactId, next)).body);
      } else {
        setReplyBody("");
      }
    },
    [artifactId],
  );

  const handleReplyBodyChange = useCallback(
    (nextBody: string) => {
      setReplyBody(nextBody);
      if (replyTargetId) {
        setArtifactCommentDraft(artifactReplyDraftKey(artifactId, replyTargetId), {
          body: nextBody,
          attachments: [],
        });
      }
    },
    [artifactId, replyTargetId],
  );

  // Persist drawer composer draft (body, attachments, and anchor together) for
  // this mounted artifact key only; callers mount with `key={artifactId}`.
  useEffect(() => {
    if (mountedComposerKeyRef.current !== composerDraftKey) return;
    setArtifactCommentDraft(composerDraftKey, {
      body,
      attachments: pendingAttachments,
      anchor: pendingAnchor,
    });
  }, [composerDraftKey, body, pendingAttachments, pendingAnchor]);

  const directory = usePersonDirectory();
  const usersById = useUsersById();
  const agentsByName = useMemo(() => {
    const map = new Map<string, AgentDto>();
    for (const agent of directory.agentsById.values()) {
      map.set(agent.name, agent);
    }
    return map;
  }, [directory.agentsById]);
  const humansByName = useMemo(() => {
    const map = new Map<string, UserDto>();
    for (const user of usersById.values()) {
      map.set(user.name, user);
    }
    return map;
  }, [usersById]);
  const commentsQuery = useArtifactComments(artifactId);
  const createMutation = useCreateArtifactComment(artifactId, conversationId);
  const updateMutation = useUpdateArtifactComment(artifactId);
  const deleteMutation = useDeleteArtifactComment(artifactId, conversationId);
  const discardDraftsMutation = useDiscardArtifactDrafts(artifactId, conversationId);
  const submitReviewMutation = useSubmitArtifactReview(artifactId, conversationId);
  const resolveMutation = useResolveArtifactComment(artifactId, conversationId);

  useEffect(() => {
    if (pendingAnchor) {
      setTab("open");
      composerRef.current?.focus();
    }
  }, [pendingAnchor, setTab]);

  const { openThreads, resolvedThreads, drafts } = useMemo(() => {
    const page = commentsQuery.data;
    if (!page) {
      return {
        openThreads: [] as { root: ArtifactCommentDto; replies: ArtifactCommentDto[] }[],
        resolvedThreads: [] as { root: ArtifactCommentDto; replies: ArtifactCommentDto[] }[],
        drafts: [] as ArtifactCommentDto[],
      };
    }
    const repliesByRoot = new Map<string, ArtifactCommentDto[]>();
    const roots: ArtifactCommentDto[] = [];
    for (const c of page.comments) {
      if (c.parent_comment_id) {
        const list = repliesByRoot.get(c.parent_comment_id) ?? [];
        list.push(c);
        repliesByRoot.set(c.parent_comment_id, list);
      } else {
        roots.push(c);
      }
    }
    const open: { root: ArtifactCommentDto; replies: ArtifactCommentDto[] }[] = [];
    const resolved: { root: ArtifactCommentDto; replies: ArtifactCommentDto[] }[] = [];
    for (const root of roots) {
      const thread = { root, replies: repliesByRoot.get(root.id) ?? [] };
      if (root.status === "resolved") {
        resolved.push(thread);
      } else {
        open.push(thread);
      }
    }
    return { openThreads: open, resolvedThreads: resolved, drafts: page.drafts };
  }, [commentsQuery.data]);

  const effectiveTab: ArtifactCommentsTab = tab === "drafts" && drafts.length === 0 ? "open" : tab;

  useEffect(() => {
    if (tab === "drafts" && commentsQuery.data && drafts.length === 0) {
      setTab("open");
    }
  }, [commentsQuery.data, drafts.length, setTab, tab]);

  const visibleThreads = effectiveTab === "open" ? openThreads : resolvedThreads;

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

  const submitMainComment = useCallback(
    (asDraft: boolean) => {
      const trimmed = body.trim();
      if ((!trimmed && pendingAttachments.length === 0) || createMutation.isPending) return;
      const attIds = pendingAttachments.map((a) => a.id);
      createMutation.mutate(
        {
          body: trimmed,
          version: activeVersion,
          anchor: pendingAnchor,
          attachmentIds: attIds,
          draft: asDraft,
        },
        {
          onSuccess: () => {
            clearArtifactCommentDraft(composerDraftKey, { sentAttachmentIds: attIds });
            for (const att of pendingAttachments) {
              if (att.previewUrl?.startsWith("blob:")) {
                URL.revokeObjectURL(att.previewUrl);
              }
            }
            setBody("");
            setPendingAttachments([]);
            onClearPendingAnchor();
            if (!asDraft) setTab("open");
          },
          onError: (err) => {
            toast.error(err instanceof Error ? err.message : String(err));
          },
        },
      );
    },
    [
      activeVersion,
      body,
      composerDraftKey,
      createMutation,
      onClearPendingAnchor,
      pendingAnchor,
      pendingAttachments,
      setTab,
    ],
  );

  const submitReply = useCallback(
    (rootId: string) => {
      const trimmed = replyBody.trim();
      if (!trimmed || createMutation.isPending) return;
      createMutation.mutate(
        {
          body: trimmed,
          version: activeVersion,
          parentCommentId: rootId,
          draft: false,
        },
        {
          onSuccess: () => {
            clearArtifactCommentDraft(artifactReplyDraftKey(artifactId, rootId));
            setReplyTargetId(null);
          },
          onError: (err) => {
            toast.error(err instanceof Error ? err.message : String(err));
          },
        },
      );
    },
    [activeVersion, artifactId, createMutation, replyBody, setReplyTargetId],
  );

  const handleEdit = useCallback(
    (commentId: string, nextBody: string) => {
      updateMutation.mutate(
        { commentId, body: nextBody },
        {
          onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
        },
      );
    },
    [updateMutation],
  );

  const handleDelete = useCallback(
    (commentId: string) => {
      deleteMutation.mutate(commentId, {
        onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
      });
    },
    [deleteMutation],
  );

  const canSubmit =
    (Boolean(body.trim()) || pendingAttachments.length > 0) &&
    !createMutation.isPending &&
    !uploadingFile;

  return (
    <section
      data-artifact-comments-drawer
      className={cn(
        "flex min-h-0 flex-col bg-(--pane-bg)",
        compact ? "flex-1" : "w-88 shrink-0 border-l border-border-subtle",
      )}
    >
      {/* Header: compact mode shows bold `← Back` on the left + Open/Resolved on the right;
          wide side-by-side mode shows Open/Resolved on the left + close on the right. */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle",
          compact ? "px-3 py-1.5" : "px-4 py-2",
        )}
      >
        {onBack ? (
          <button
            type="button"
            data-sticker
            data-sticker-size="md"
            data-sticker-tone="neutral"
            data-sticker-flat
            onClick={onBack}
            title={t("conversationShell.artifactBackToPreview")}
            className="inline-flex h-8 items-center gap-1 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-2.5 text-xs font-semibold text-text-primary transition-colors hover:bg-bg-hover focus-outline"
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            {t("common.back")}
          </button>
        ) : null}

        <div
          data-panel-tabs
          role="tablist"
          aria-label={t("conversationShell.artifactComments")}
          className="inline-flex h-8 shrink-0 items-stretch gap-0.5 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === "open"}
            onClick={() => setTab("open")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-[max(0px,calc(var(--control-radius)-2px))] px-2.5 transition-colors focus-outline",
              effectiveTab === "open"
                ? "bg-chip-selected font-medium text-text-chip-selected"
                : "text-text-secondary hover:text-text-primary",
            )}
          >
            <span>{t("conversationShell.artifactCommentsOpen")}</span>
            {openThreads.length > 0 ? (
              <span className="tabular-nums opacity-70">{openThreads.length}</span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === "resolved"}
            onClick={() => setTab("resolved")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-[max(0px,calc(var(--control-radius)-2px))] px-2.5 transition-colors focus-outline",
              effectiveTab === "resolved"
                ? "bg-chip-selected font-medium text-text-chip-selected"
                : "text-text-secondary hover:text-text-primary",
            )}
          >
            <span>{t("conversationShell.artifactCommentsResolved")}</span>
            {resolvedThreads.length > 0 ? (
              <span className="tabular-nums opacity-70">{resolvedThreads.length}</span>
            ) : null}
          </button>
          {drafts.length > 0 ? (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "drafts"}
              onClick={() => setTab("drafts")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-[max(0px,calc(var(--control-radius)-2px))] px-2.5 transition-colors focus-outline",
                effectiveTab === "drafts"
                  ? "bg-chip-selected font-medium text-text-chip-selected"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              <span>{t("conversationShell.artifactDraftsLabel")}</span>
              <span className="tabular-nums opacity-70">{drafts.length}</span>
            </button>
          ) : null}
        </div>

        {!onBack && onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="flex size-6 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
            aria-label={t("common.close")}
            title={t("common.close")}
          >
            <CloseIcon className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      {/* Comments / Drafts full-height scrollable list */}
      <TooltipProvider>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3.5">
          {commentsQuery.isLoading ? (
            <div className="py-10 text-center text-xs text-text-muted">{t("common.loading")}</div>
          ) : effectiveTab === "drafts" ? (
            <div className="divide-y divide-border-subtle">
              {drafts.map((draft) => (
                <div key={draft.id} className="py-4 first:pt-0 last:pb-0">
                  <CommentItemRow
                    comment={draft}
                    conversationId={conversationId}
                    activeVersion={activeVersion}
                    directory={directory}
                    agentsByName={agentsByName}
                    humansByName={humansByName}
                    canDelete={true}
                    onSelectAnchor={onSelectAnchor}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    editPending={updateMutation.isPending}
                    deletePending={deleteMutation.isPending}
                  />
                </div>
              ))}
            </div>
          ) : visibleThreads.length === 0 ? (
            <EmptyState
              size="compact"
              fill
              title={
                effectiveTab === "open"
                  ? t("conversationShell.artifactNoOpenComments")
                  : t("conversationShell.artifactNoResolvedComments")
              }
            />
          ) : (
            <div className="divide-y divide-border-subtle">
              {visibleThreads.map(({ root, replies }) => {
                const isResolved = root.status === "resolved";
                const isReplying = replyTargetId === root.id;
                const resolveLabel = isResolved
                  ? t("conversationShell.artifactReopenComment")
                  : t("conversationShell.artifactResolve");
                return (
                  <div key={root.id} className="py-4 first:pt-0 last:pb-0">
                    <CommentItemRow
                      comment={root}
                      conversationId={conversationId}
                      activeVersion={activeVersion}
                      directory={directory}
                      agentsByName={agentsByName}
                      humansByName={humansByName}
                      canDelete={replies.length === 0}
                      onSelectAnchor={onSelectAnchor}
                      onEdit={handleEdit}
                      onDelete={handleDelete}
                      editPending={updateMutation.isPending}
                      deletePending={deleteMutation.isPending}
                      trailingAction={
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              disabled={resolveMutation.isPending}
                              onClick={() => {
                                resolveMutation.mutate(
                                  { commentId: root.id, status: isResolved ? "open" : "resolved" },
                                  {
                                    onError: (err) =>
                                      toast.error(err instanceof Error ? err.message : String(err)),
                                  },
                                );
                              }}
                              className="flex size-6 items-center justify-center rounded-(--chip-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:opacity-40"
                              aria-label={resolveLabel}
                            >
                              {isResolved ? (
                                <UndoIcon className="size-3.5" aria-hidden />
                              ) : (
                                <CheckIcon className="size-3.5" aria-hidden />
                              )}
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="bottom">{resolveLabel}</TooltipContent>
                        </Tooltip>
                      }
                    />

                    {replies.length > 0 ? (
                      <div className="ml-2.5 mt-3 space-y-3 border-l border-border-subtle pl-4">
                        {replies.map((reply) => (
                          <CommentItemRow
                            key={reply.id}
                            comment={reply}
                            conversationId={conversationId}
                            activeVersion={activeVersion}
                            directory={directory}
                            agentsByName={agentsByName}
                            humansByName={humansByName}
                            isReply
                            canDelete={true}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                            editPending={updateMutation.isPending}
                            deletePending={deleteMutation.isPending}
                          />
                        ))}
                      </div>
                    ) : null}

                    <div className="pl-7 pt-2">
                      {isReplying ? (
                        <div
                          data-composer-shell
                          className="flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-(--composer-bg) focus-within:border-border-focus"
                        >
                          <textarea
                            value={replyBody}
                            onChange={(e) => handleReplyBodyChange(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                clearArtifactCommentDraft(
                                  artifactReplyDraftKey(artifactId, root.id),
                                );
                                setReplyTargetId(null);
                              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                e.preventDefault();
                                submitReply(root.id);
                              }
                            }}
                            rows={2}
                            placeholder={t("conversationShell.artifactReplyPlaceholder")}
                            className="w-full resize-none bg-transparent px-2.5 pt-2 pb-1 text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
                            autoFocus
                          />
                          <div className="flex items-center justify-end gap-2 px-2 pb-2 pt-1">
                            <Button
                              type="button"
                              variant="cancel"
                              size="xs"
                              onClick={() => {
                                clearArtifactCommentDraft(
                                  artifactReplyDraftKey(artifactId, root.id),
                                );
                                setReplyTargetId(null);
                              }}
                            >
                              {t("common.cancel")}
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              size="xs"
                              disabled={createMutation.isPending || !replyBody.trim()}
                              onClick={() => submitReply(root.id)}
                            >
                              {t("conversationShell.artifactReply")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTargetId(root.id);
                            setReplyBody("");
                          }}
                          className="text-(length:--text-meta) text-text-muted transition-colors hover:text-text-primary focus-outline"
                        >
                          {t("conversationShell.artifactReply")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </TooltipProvider>

      {effectiveTab === "drafts" ? (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <Button
            type="button"
            variant="cancel"
            size="xs"
            disabled={discardDraftsMutation.isPending || submitReviewMutation.isPending}
            onClick={() => setDiscardConfirmOpen(true)}
          >
            {t("conversationShell.artifactDiscardDrafts")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            disabled={submitReviewMutation.isPending || discardDraftsMutation.isPending}
            onClick={() => {
              submitReviewMutation.mutate(undefined, {
                onSuccess: () => setTab("open"),
                onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
              });
            }}
          >
            {t("conversationShell.artifactSendDrafts", { count: drafts.length })}
          </Button>
        </div>
      ) : effectiveTab === "open" ? (
        /* Unified native composer shell (no willNotify hint per user decision) */
        <div className="shrink-0 border-t border-border-subtle p-3">
          <div
            data-composer-shell
            className="flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-(--composer-bg) focus-within:border-border-focus"
          >
            {pendingAnchor ? (
              <div className="flex items-center gap-1.5 border-b border-border-subtle px-3 py-1.5 text-(length:--text-meta) text-text-muted">
                {pendingAnchor.kind === "text_quote" ? (
                  <QuoteSelectionIcon className="size-3 shrink-0" aria-hidden />
                ) : (
                  <SelectTextIcon className="size-3 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate">{formatAnchorLabel(pendingAnchor)}</span>
                <button
                  type="button"
                  onClick={onClearPendingAnchor}
                  className="flex size-4 shrink-0 items-center justify-center rounded-(--chip-radius) text-text-muted hover:bg-bg-hover hover:text-text-primary"
                  aria-label={t("conversationShell.artifactClearAnchor")}
                  title={t("conversationShell.artifactClearAnchor")}
                >
                  <CloseIcon className="size-2.5" aria-hidden />
                </button>
              </div>
            ) : null}

            {pendingAttachments.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
                {pendingAttachments.map((att) =>
                  att.previewUrl ? (
                    <div
                      key={att.id}
                      className="relative overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-inset"
                    >
                      <img
                        src={att.previewUrl}
                        alt={att.filename}
                        className="size-11 object-cover"
                      />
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
              ref={composerRef}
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
                  submitMainComment(false);
                }
              }}
              rows={2}
              placeholder={t("conversationShell.artifactCommentPlaceholder")}
              className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-xs leading-relaxed text-text-primary placeholder:text-text-muted focus:outline-none"
            />

            <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-1">
              <div className="flex items-center">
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
                  onClick={() => submitMainComment(true)}
                >
                  {t("conversationShell.artifactSaveDraft")}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={!canSubmit}
                  onClick={() => submitMainComment(false)}
                >
                  {t("conversationShell.artifactComment")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title={t("conversationShell.artifactDiscardDraftsTitle")}
        description={t("conversationShell.artifactDiscardDraftsDescription", {
          count: drafts.length,
        })}
        confirmLabel={t("conversationShell.artifactDiscardDrafts")}
        variant="destructive"
        pending={discardDraftsMutation.isPending}
        onConfirm={async () => {
          await discardDraftsMutation.mutateAsync(drafts.map((d) => d.id));
          setTab("open");
        }}
      />
    </section>
  );
}
