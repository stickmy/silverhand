import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiPaths,
  type AgentDto,
  type ArtifactAnchor,
  type ArtifactCommentDto,
  type AttachmentDto,
  type UserDto,
} from "@silverhand/shared";
import type { ComposerQuotePreview } from "@silverhand/client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedTabs, type SegmentedTabItem } from "@/components/ui/segmented-tabs";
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
  useArtifactMentionDirectory,
  useWebMentionTextarea,
  type ArtifactMentionDirectory,
} from "@/features/artifacts/hooks/use-artifact-mentions";
import {
  formatArtifactAnchorPreview,
  useArtifactNativeComposer,
} from "@/features/artifacts/hooks/use-artifact-native-composer";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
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
import { COMPOSER_TOOL_CLASS, resizeTextarea } from "@/features/messages/components/composer";
import { Markdown } from "@/features/messages/components/markdown";
import { absoluteTime, RelativeTime } from "@/features/messages/components/relative-time";
import { useNativeComposerPlatform } from "@/features/messages/hooks/use-native-composer";
import { isCurrentUserId } from "@/features/session/current-user";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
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
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import { useCompactLayout } from "@/navigation/layout";
import { describeArtifactActionError } from "@/features/artifacts/model/artifact-errors";
import {
  ArtifactComposerShell,
  ArtifactMentionButton,
  ArtifactMentionPickerPortal,
  ArtifactPendingAttachments,
} from "./artifact-composer-primitives";

export type ArtifactCommentsTab = "open" | "resolved" | "drafts";

function formatAnchorLabel(anchor: ArtifactAnchor): string {
  return formatArtifactAnchorPreview(anchor, 68);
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
  mention,
  isReply,
  canDelete,
  isExternallyEditing,
  onStartExternalEdit,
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
  mention: ArtifactMentionDirectory;
  isReply?: boolean;
  canDelete: boolean;
  isExternallyEditing?: boolean;
  onStartExternalEdit?: (comment: ArtifactCommentDto) => void;
  trailingAction?: React.ReactNode;
  onSelectAnchor?: (anchor: ArtifactAnchor) => void;
  onEdit: (commentId: string, body: string) => void;
  onDelete: (commentId: string) => void;
  editPending: boolean;
  deletePending: boolean;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [editBody, setEditBody] = useState(comment.body);
  const editContainerRef = useRef<HTMLDivElement>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const editMention = useWebMentionTextarea({
    value: editBody,
    onChange: setEditBody,
    textareaRef: editTextareaRef,
    mention,
  });
  const isMine = comment.author.kind === "user" && isCurrentUserId(comment.author.id);

  useEffect(() => {
    if (!editing) return;
    const raf = window.requestAnimationFrame(() => {
      editContainerRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editing]);

  const commitEdit = () => {
    const trimmed = editBody.trim();
    if (!trimmed) return;
    if (trimmed !== comment.body) {
      onEdit(comment.id, trimmed);
    }
    setEditing(false);
  };

  return (
    <div
      className={cn(
        "group space-y-1.5 transition-colors",
        isExternallyEditing && "-mx-2 rounded-xl bg-bg-selected/60 px-2 py-2",
      )}
    >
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
          {isMine && !editing && !isExternallyEditing ? (
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => {
                      if (onStartExternalEdit) {
                        onStartExternalEdit(comment);
                        return;
                      }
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
          <div ref={editContainerRef} className="scroll-mb-4">
            <ArtifactComposerShell>
              <div data-composer-editor>
                <textarea
                  ref={editTextareaRef}
                  value={editBody}
                  {...editMention.textareaHandlers}
                  onKeyDown={(e) => {
                    if (editMention.picker.handleKeyDown(e)) return;
                    if (e.key === "Escape") {
                      setEditing(false);
                      setEditBody(comment.body);
                    } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      commitEdit();
                    }
                  }}
                  rows={2}
                  className="block w-full resize-none bg-transparent px-3 py-2 text-sm text-text-primary focus:outline-none"
                  autoFocus
                />
              </div>
              <div
                data-composer-toolbar
                className="flex items-center justify-between gap-2 px-2 py-1.5"
              >
                <div className="flex items-center gap-0.5">
                  {mention.offersMentions ? (
                    <ArtifactMentionButton
                      onClick={editMention.triggerMention}
                      disabled={editPending}
                    />
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="cancel"
                    size="sm"
                    className="h-7"
                    onClick={() => {
                      setEditing(false);
                      setEditBody(comment.body);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    data-composer-action="send"
                    data-sticker
                    data-sticker-size="md"
                    className="h-7"
                    disabled={editPending || !editBody.trim()}
                    onClick={commitEdit}
                  >
                    {t("common.save")}
                  </Button>
                </div>
              </div>
            </ArtifactComposerShell>
            <ArtifactMentionPickerPortal
              open={editMention.picker.pickerShown}
              anchorRef={editContainerRef}
              view={editMention.picker.pickerView}
              active={editMention.picker.active}
              onPick={editMention.picker.insertPick}
              onHover={editMention.picker.setActive}
              agentAvatarUrls={mention.agentAvatarUrls}
              humanAvatarUrls={mention.humanAvatarUrls}
            />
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
  workspaceId,
  composerDirectory,
  activeVersion,
  pendingAnchor,
  onClearPendingAnchor,
  onSelectAnchor,
  activeTab,
  onTabChange,
  onBack,
  onClose,
  compact = false,
  width,
}: {
  artifactId: string;
  conversationId: string;
  workspaceId?: string | null;
  composerDirectory?: ComposerDirectory;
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
  /** Resizable drawer width (px) in desktop side-by-side mode; defaults to 352px (`w-88`). */
  width?: number;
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
  const mobileLayout = useCompactLayout();
  const nativeComposer = useNativeComposerPlatform() && compact;
  const [body, setBody] = useState(() => getArtifactCommentDraft(composerDraftKey).body);
  const [caret, setCaret] = useState(body.length);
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
  const [replyCaret, setReplyCaret] = useState(replyBody.length);
  const [editingComment, setEditingComment] = useState<ArtifactCommentDto | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editCaret, setEditCaret] = useState(0);
  const mountedComposerKeyRef = useRef(composerDraftKey);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerFrameRef = useRef<HTMLDivElement>(null);
  const composerHostRef = useRef<HTMLDivElement>(null);
  const replyContainerRef = useRef<HTMLDivElement>(null);
  const replyFrameRef = useRef<HTMLDivElement>(null);
  const replyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resolvingMentionRef = useRef(false);

  const setReplyTargetId = useCallback(
    (next: string | null) => {
      setReplyTargetIdState(next);
      setArtifactActiveReplyTarget(artifactId, next);
      if (next) {
        const nextDraft = getArtifactCommentDraft(artifactReplyDraftKey(artifactId, next)).body;
        setReplyBody(nextDraft);
        setReplyCaret(nextDraft.length);
      } else {
        setReplyBody("");
        setReplyCaret(0);
      }
    },
    [artifactId],
  );

  const startNativeEdit = useCallback(
    (comment: ArtifactCommentDto) => {
      setReplyTargetId(null);
      setEditingComment(comment);
      setEditDraft(comment.body);
      setEditCaret(comment.body.length);
    },
    [setReplyTargetId],
  );

  const cancelNativeEdit = useCallback(() => {
    setEditingComment(null);
    setEditDraft("");
    setEditCaret(0);
  }, []);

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

  const mention = useArtifactMentionDirectory({
    conversationId,
    workspaceId,
    directory: composerDirectory,
  });
  const mainWebMention = useWebMentionTextarea({
    value: body,
    onChange: setBody,
    textareaRef: composerRef,
    mention,
  });
  const replyWebMention = useWebMentionTextarea({
    value: replyBody,
    onChange: handleReplyBodyChange,
    textareaRef: replyTextareaRef,
    mention,
  });

  const directory = usePersonDirectory();
  const usersById = useUsersById();
  const viewerQuery = useViewerUser();
  const viewer =
    viewerQuery.data &&
    !isRegistrationRequired(viewerQuery.data) &&
    !isBackendUnreachable(viewerQuery.data) &&
    !isUpdateRequired(viewerQuery.data)
      ? viewerQuery.data
      : null;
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

  const addPendingAttachment = useCallback((attachment: ArtifactPendingAttachment) => {
    setPendingAttachments((prev) => [...prev, attachment]);
  }, []);

  const removePendingAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const runWithResolvedMentions = useCallback(
    (raw: string, dispatch: (resolvedBody: string) => void) => {
      const resolved = mention.resolveBodySyncOrAsync(raw);
      if (typeof resolved === "string") {
        dispatch(resolved);
        return;
      }
      if (resolvingMentionRef.current) return;
      resolvingMentionRef.current = true;
      void resolved
        .then((finalBody) => {
          if (mountedRef.current) dispatch(finalBody);
        })
        .finally(() => {
          resolvingMentionRef.current = false;
        });
    },
    [mention],
  );

  const submitMainComment = useCallback(
    (asDraft: boolean, overrideBody?: string) => {
      const trimmed = (overrideBody ?? body).trim();
      if ((!trimmed && pendingAttachments.length === 0) || createMutation.isPending) return;
      const attIds = pendingAttachments.map((a) => a.id);
      runWithResolvedMentions(trimmed, (resolvedBody) => {
        createMutation.mutate(
          {
            body: resolvedBody,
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
              setCaret(0);
              setPendingAttachments([]);
              onClearPendingAnchor();
              if (!asDraft) setTab("open");
            },
            onError: (err) => {
              toast.error(describeArtifactActionError(err, t("conversationShell.artifactComment")));
            },
          },
        );
      });
    },
    [
      activeVersion,
      body,
      composerDraftKey,
      createMutation,
      onClearPendingAnchor,
      pendingAnchor,
      pendingAttachments,
      runWithResolvedMentions,
      setTab,
    ],
  );

  const submitReply = useCallback(
    (rootId: string, overrideBody?: string) => {
      const trimmed = (overrideBody ?? replyBody).trim();
      if (!trimmed || createMutation.isPending) return;
      runWithResolvedMentions(trimmed, (resolvedBody) => {
        createMutation.mutate(
          {
            body: resolvedBody,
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
              toast.error(describeArtifactActionError(err, t("conversationShell.artifactReply")));
            },
          },
        );
      });
    },
    [
      activeVersion,
      artifactId,
      createMutation,
      replyBody,
      runWithResolvedMentions,
      setReplyTargetId,
    ],
  );

  const handleEdit = useCallback(
    (commentId: string, nextBody: string, onDone?: () => void) => {
      runWithResolvedMentions(nextBody, (resolvedBody) => {
        updateMutation.mutate(
          { commentId, body: resolvedBody },
          {
            onSuccess: () => {
              onDone?.();
            },
            onError: (err) =>
              toast.error(
                describeArtifactActionError(err, t("conversationShell.artifactEditComment")),
              ),
          },
        );
      });
    },
    [runWithResolvedMentions, updateMutation],
  );

  const handleDelete = useCallback(
    (commentId: string) => {
      deleteMutation.mutate(commentId, {
        onError: (err) =>
          toast.error(
            describeArtifactActionError(err, t("conversationShell.artifactDeleteComment")),
          ),
      });
    },
    [deleteMutation],
  );

  const tabItems = useMemo<SegmentedTabItem<ArtifactCommentsTab>[]>(() => {
    const base: SegmentedTabItem<ArtifactCommentsTab>[] = [
      {
        value: "open",
        label: t("conversationShell.artifactCommentsOpen"),
        count: openThreads.length,
      },
      {
        value: "resolved",
        label: t("conversationShell.artifactCommentsResolved"),
        count: resolvedThreads.length,
      },
    ];
    if (drafts.length > 0) {
      base.push({
        value: "drafts",
        label: t("conversationShell.artifactDraftsLabel"),
        count: drafts.length,
      });
    }
    return base;
  }, [drafts.length, openThreads.length, resolvedThreads.length]);

  const canSubmit =
    (Boolean(body.trim()) || pendingAttachments.length > 0) &&
    !createMutation.isPending &&
    !uploadingFile;

  const activeReplyRoot = useMemo(() => {
    if (!replyTargetId) return null;
    const found = visibleThreads.find((thread) => thread.root.id === replyTargetId)?.root ?? null;
    return found && found.status !== "resolved" ? found : null;
  }, [replyTargetId, visibleThreads]);

  const nativeMode: "edit" | "reply" | "compose" | "none" = !nativeComposer
    ? "none"
    : editingComment
      ? "edit"
      : activeReplyRoot
        ? "reply"
        : effectiveTab === "open"
          ? "compose"
          : "none";

  const nativeShown = nativeMode !== "none" && !discardConfirmOpen;

  const nativeQuoteOverride = useMemo<ComposerQuotePreview | null | undefined>(() => {
    if (nativeMode === "edit" && editingComment) {
      const snippet = plainTextFromMarkdown(editingComment.body).replace(/\s+/g, " ").trim();
      const shortSnippet = snippet.length > 48 ? `${snippet.slice(0, 48)}…` : snippet;
      return {
        messageId: "artifact-edit",
        authorName: "",
        authorInitial: "",
        excerpt: shortSnippet
          ? `${t("conversationShell.artifactEditComment")} · ${shortSnippet}`
          : t("conversationShell.artifactEditComment"),
        cancelLabel: t("common.cancel"),
      };
    }
    if (nativeMode === "reply" && activeReplyRoot) {
      return {
        messageId: "artifact-reply",
        authorName: "",
        authorInitial: "",
        excerpt: `${t("conversationShell.artifactReply")} · ${activeReplyRoot.author.name}`,
        cancelLabel: t("common.cancel"),
      };
    }
    return undefined;
  }, [activeReplyRoot, editingComment, nativeMode]);

  const handleNativeChange = useCallback(
    (nextText: string, nextCaret: number) => {
      if (nativeMode === "edit") {
        setEditDraft(nextText);
        setEditCaret(nextCaret);
      } else if (nativeMode === "reply") {
        handleReplyBodyChange(nextText);
        setReplyCaret(nextCaret);
      } else {
        setBody(nextText);
        setCaret(nextCaret);
      }
    },
    [handleReplyBodyChange, nativeMode],
  );

  const handleNativeSubmit = useCallback(
    (asDraft: boolean, text: string) => {
      if (nativeMode === "edit" && editingComment) {
        const trimmed = text.trim();
        if (!trimmed || updateMutation.isPending) return;
        if (trimmed === editingComment.body) {
          cancelNativeEdit();
          return;
        }
        handleEdit(editingComment.id, trimmed, cancelNativeEdit);
        return;
      }
      if (nativeMode === "reply" && activeReplyRoot) {
        submitReply(activeReplyRoot.id, text);
        return;
      }
      submitMainComment(asDraft, text);
    },
    [
      activeReplyRoot,
      cancelNativeEdit,
      editingComment,
      handleEdit,
      nativeMode,
      submitMainComment,
      submitReply,
      updateMutation.isPending,
    ],
  );

  const handleNativeCancelQuote = useCallback(() => {
    if (nativeMode === "edit") {
      cancelNativeEdit();
      return;
    }
    if (nativeMode === "reply" && activeReplyRoot) {
      clearArtifactCommentDraft(artifactReplyDraftKey(artifactId, activeReplyRoot.id));
      setReplyTargetId(null);
      return;
    }
    onClearPendingAnchor();
  }, [
    activeReplyRoot,
    artifactId,
    cancelNativeEdit,
    nativeMode,
    onClearPendingAnchor,
    setReplyTargetId,
  ]);

  const nativeDraftKey =
    nativeMode === "edit" && editingComment
      ? `artifact-edit:${editingComment.id}`
      : nativeMode === "reply" && activeReplyRoot
        ? `artifact-reply:${artifactId}:${activeReplyRoot.id}`
        : `artifact-comment:${artifactId}`;

  const nativeBody = nativeMode === "edit" ? editDraft : nativeMode === "reply" ? replyBody : body;
  const nativeCaret =
    nativeMode === "edit" ? editCaret : nativeMode === "reply" ? replyCaret : caret;
  const nativeSubmitting =
    nativeMode === "edit" ? updateMutation.isPending : createMutation.isPending;
  const nativeCanSubmit =
    nativeMode === "edit"
      ? Boolean(editDraft.trim()) && !updateMutation.isPending
      : nativeMode === "reply"
        ? Boolean(replyBody.trim()) && !createMutation.isPending
        : canSubmit;

  const { focusText: focusNativeComposer } = useArtifactNativeComposer({
    host: composerHostRef,
    shown: nativeShown,
    draftKey: nativeDraftKey,
    conversationId,
    anchor: nativeMode === "compose" ? pendingAnchor : null,
    anchorCancelLabel: t("conversationShell.artifactClearAnchor"),
    customQuoteOverride: nativeQuoteOverride,
    onCancelAnchor: handleNativeCancelQuote,
    placeholder:
      nativeMode === "reply"
        ? t("conversationShell.artifactReplyPlaceholder")
        : t("conversationShell.artifactCommentPlaceholder"),
    sendLabel:
      nativeMode === "edit"
        ? t("common.save")
        : nativeMode === "reply"
          ? t("conversationShell.artifactReply")
          : t("conversationShell.artifactComment"),
    offersAttachments: nativeMode === "compose",
    showSecondaryAction: nativeMode === "compose",
    body: nativeBody,
    caret: nativeCaret,
    onChange: handleNativeChange,
    pendingAttachments: nativeMode === "compose" ? pendingAttachments : [],
    onAddAttachment: addPendingAttachment,
    onRemoveAttachment: removePendingAttachment,
    submitting: nativeSubmitting,
    canSubmit: nativeCanSubmit,
    autoFocus: nativeMode === "edit" || nativeMode === "reply",
    mention,
    onSubmit: handleNativeSubmit,
  });

  useEffect(() => {
    if (!nativeComposer || nativeMode !== "compose" || !pendingAnchor) return;
    focusNativeComposer(body, body.length);
  }, [nativeComposer, nativeMode, pendingAnchor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    resizeTextarea(composerRef.current);
  }, [body, effectiveTab, nativeComposer]);

  useEffect(() => {
    if (!replyTargetId || nativeComposer) return;
    const raf = window.requestAnimationFrame(() => {
      replyContainerRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [replyTargetId, nativeComposer]);

  return (
    <section
      data-artifact-comments-drawer
      style={!compact && width !== undefined ? { width } : undefined}
      className={cn(
        "flex min-h-0 flex-col bg-(--pane-bg)",
        compact
          ? "flex-1"
          : width !== undefined
            ? "shrink-0 border-l border-border-subtle"
            : "w-88 shrink-0 border-l border-border-subtle",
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
          <Button
            type="button"
            variant="neutral"
            size="sm"
            onClick={onBack}
            title={t("conversationShell.artifactBackToPreview")}
            className="gap-1 px-2 text-xs font-semibold"
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            {t("common.back")}
          </Button>
        ) : null}

        <SegmentedTabs
          ariaLabel={t("conversationShell.artifactComments")}
          items={tabItems}
          value={effectiveTab}
          onValueChange={(next) => {
            cancelNativeEdit();
            setTab(next);
          }}
        />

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
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3.5"
          style={
            nativeShown
              ? { paddingBottom: "calc(var(--native-composer-reserve, 0px) + 12px)" }
              : undefined
          }
        >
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
                    mention={mention}
                    canDelete={true}
                    isExternallyEditing={editingComment?.id === draft.id}
                    onStartExternalEdit={nativeComposer ? startNativeEdit : undefined}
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
                      mention={mention}
                      canDelete={replies.length === 0}
                      isExternallyEditing={editingComment?.id === root.id}
                      onStartExternalEdit={nativeComposer ? startNativeEdit : undefined}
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
                                      toast.error(describeArtifactActionError(err, resolveLabel)),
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
                            mention={mention}
                            isReply
                            canDelete={true}
                            isExternallyEditing={editingComment?.id === reply.id}
                            onStartExternalEdit={nativeComposer ? startNativeEdit : undefined}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                            editPending={updateMutation.isPending}
                            deletePending={deleteMutation.isPending}
                          />
                        ))}
                      </div>
                    ) : null}

                    {!isResolved ? (
                      isReplying && !nativeComposer ? (
                        <div
                          ref={replyContainerRef}
                          className={cn(
                            "mt-3 flex items-start gap-2 scroll-mb-4",
                            !viewer && "pl-7",
                          )}
                        >
                          {viewer ? (
                            <PersonAvatar
                              person={{ type: "user", id: viewer.id }}
                              name={viewer.display_name || viewer.name}
                              size={20}
                              {...directory}
                            />
                          ) : null}
                          <div ref={replyFrameRef} className="min-w-0 flex-1">
                            <ArtifactComposerShell>
                              <div data-composer-editor>
                                <textarea
                                  ref={replyTextareaRef}
                                  value={replyBody}
                                  {...replyWebMention.textareaHandlers}
                                  onKeyDown={(e) => {
                                    if (replyWebMention.picker.handleKeyDown(e)) return;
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
                                  className="block w-full resize-none bg-transparent px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
                                  autoFocus
                                />
                              </div>
                              <div
                                data-composer-toolbar
                                className="flex items-center justify-between gap-2 px-2 py-1.5"
                              >
                                <div className="flex items-center gap-0.5">
                                  {mention.offersMentions ? (
                                    <ArtifactMentionButton
                                      onClick={replyWebMention.triggerMention}
                                      disabled={createMutation.isPending}
                                    />
                                  ) : null}
                                </div>
                                <div className="flex items-center gap-2">
                                  <Button
                                    type="button"
                                    variant="cancel"
                                    size="sm"
                                    className="h-7"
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
                                    variant="default"
                                    size="sm"
                                    data-composer-action="send"
                                    data-sticker
                                    data-sticker-size="md"
                                    className="h-7"
                                    disabled={createMutation.isPending || !replyBody.trim()}
                                    onClick={() => submitReply(root.id)}
                                  >
                                    {t("conversationShell.artifactReply")}
                                  </Button>
                                </div>
                              </div>
                            </ArtifactComposerShell>
                            <ArtifactMentionPickerPortal
                              open={replyWebMention.picker.pickerShown}
                              anchorRef={replyFrameRef}
                              view={replyWebMention.picker.pickerView}
                              active={replyWebMention.picker.active}
                              onPick={replyWebMention.picker.insertPick}
                              onHover={replyWebMention.picker.setActive}
                              agentAvatarUrls={mention.agentAvatarUrls}
                              humanAvatarUrls={mention.humanAvatarUrls}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className={cn("mt-3 flex items-center gap-2", !viewer && "pl-7")}>
                          {viewer ? (
                            <PersonAvatar
                              person={{ type: "user", id: viewer.id }}
                              name={viewer.display_name || viewer.name}
                              size={20}
                              {...directory}
                            />
                          ) : null}
                          <button
                            type="button"
                            onClick={() => {
                              cancelNativeEdit();
                              setReplyTargetId(root.id);
                            }}
                            className={cn(
                              "flex h-8 flex-1 cursor-text items-center rounded-(--control-radius) border-(length:--control-border-width) px-3 text-left text-xs transition-colors focus-outline",
                              isReplying
                                ? "border-border-focus bg-bg-selected/50 font-medium text-text-primary"
                                : "border-(--border-control) bg-bg-floating text-text-muted hover:border-border-focus hover:text-text-secondary",
                            )}
                          >
                            {t("conversationShell.artifactReplyPlaceholder")}
                          </button>
                        </div>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </TooltipProvider>

      {nativeComposer ? (
        <div ref={composerHostRef} data-native-composer className="sr-only" />
      ) : null}

      {effectiveTab === "drafts" && !nativeShown ? (
        <div
          className={cn(
            "flex shrink-0 items-center border-t border-border-subtle",
            mobileLayout
              ? "gap-3 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]"
              : "justify-end gap-2 px-4 py-3",
          )}
        >
          <Button
            type="button"
            variant="cancel"
            size={mobileLayout ? "lg" : "sm"}
            className={mobileLayout ? "flex-1" : undefined}
            disabled={discardDraftsMutation.isPending || submitReviewMutation.isPending}
            onClick={() => setDiscardConfirmOpen(true)}
          >
            {t("conversationShell.artifactDiscardDrafts")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size={mobileLayout ? "lg" : "sm"}
            className={mobileLayout ? "flex-1" : undefined}
            disabled={submitReviewMutation.isPending || discardDraftsMutation.isPending}
            onClick={() => {
              submitReviewMutation.mutate(undefined, {
                onSuccess: () => setTab("open"),
                onError: (err) =>
                  toast.error(
                    describeArtifactActionError(
                      err,
                      t("conversationShell.artifactSendDrafts", { count: drafts.length }),
                    ),
                  ),
              });
            }}
          >
            {t("conversationShell.artifactSendDrafts", { count: drafts.length })}
          </Button>
        </div>
      ) : effectiveTab === "open" && !nativeComposer ? (
        /* Desktop/web composer shell aligned with main chat Composer */
        <div
          data-composer
          className="relative z-1 shrink-0 border-t border-border-subtle bg-(--pane-bg) px-3 py-3"
        >
          <div ref={composerFrameRef} data-composer-frame className="relative">
            <ArtifactComposerShell>
              {pendingAnchor ? (
                <div className="flex items-center gap-1.5 border-b border-border-subtle px-3 py-1.5 text-(length:--text-meta) text-text-muted">
                  {pendingAnchor.kind === "text_quote" ? (
                    <QuoteSelectionIcon className="size-3 shrink-0" aria-hidden />
                  ) : (
                    <SelectTextIcon className="size-3 shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {formatAnchorLabel(pendingAnchor)}
                  </span>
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

              <ArtifactPendingAttachments
                attachments={pendingAttachments}
                onRemove={removePendingAttachment}
              />

              <div data-composer-editor>
                <textarea
                  ref={composerRef}
                  value={body}
                  data-composer-input
                  {...mainWebMention.textareaHandlers}
                  onPaste={(e) => {
                    if (e.clipboardData.files.length > 0) {
                      e.preventDefault();
                      void uploadFiles(e.clipboardData.files);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (mainWebMention.picker.handleKeyDown(e)) return;
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      submitMainComment(false);
                    }
                  }}
                  placeholder={t("conversationShell.artifactCommentPlaceholder")}
                  className="block max-h-48 min-h-15 w-full resize-none bg-transparent px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
                />
              </div>

              <div
                data-composer-toolbar
                className="flex items-center justify-between gap-2 px-2 py-1.5"
              >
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
                    className={COMPOSER_TOOL_CLASS}
                    aria-label={t("conversationShell.artifactAttachImage")}
                    title={t("conversationShell.artifactAttachImage")}
                  >
                    <AttachFileIcon className="size-4" aria-hidden />
                  </button>
                  {mention.offersMentions ? (
                    <ArtifactMentionButton
                      onClick={mainWebMention.triggerMention}
                      disabled={createMutation.isPending}
                    />
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="neutral"
                    size="sm"
                    disabled={!canSubmit}
                    onClick={() => submitMainComment(true)}
                    className="h-7"
                  >
                    {t("conversationShell.artifactSaveDraft")}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={!canSubmit}
                    onClick={() => submitMainComment(false)}
                    data-composer-action="send"
                    data-sticker
                    data-sticker-size="md"
                    className="h-7"
                  >
                    {t("conversationShell.artifactComment")}
                  </Button>
                </div>
              </div>
            </ArtifactComposerShell>
            <ArtifactMentionPickerPortal
              open={mainWebMention.picker.pickerShown}
              anchorRef={composerFrameRef}
              view={mainWebMention.picker.pickerView}
              active={mainWebMention.picker.active}
              onPick={mainWebMention.picker.insertPick}
              onHover={mainWebMention.picker.setActive}
              agentAvatarUrls={mention.agentAvatarUrls}
              humanAvatarUrls={mention.humanAvatarUrls}
            />
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title={t("conversationShell.artifactDiscardDraftsTitle")}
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
