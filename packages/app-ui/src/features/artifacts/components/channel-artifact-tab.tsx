import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Select from "@radix-ui/react-select";
import type { ArtifactAnchor, ArtifactDetailDto } from "@silverhand/shared";
import { attentionBadgesKey } from "@/features/attention/hooks";
import { artifactSource, postObserve } from "@/features/attention/observe";
import { DocumentSkeleton } from "@/components/layout/document-skeleton";
import { useResizableWidth } from "@/hooks/use-resizable-width";
import { useCompactLayout } from "@/navigation/layout";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { RangeInput } from "@/components/ui/range-input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_ITEM_CLASS,
} from "@/components/ui/filter-select";
import {
  AppDropdownMenu,
  AppDropdownMenuItem,
  AppDropdownMenuSeparator,
} from "@/components/menus/app-context-menu";
import {
  ArrowLeftIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  CollapseIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  FolderIcon,
  LockIcon,
  MoreIcon,
  SelectTextIcon,
  ThreadIcon,
  UnlockIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@/icons";
import {
  useArtifactComments,
  useArtifactDetail,
  useArtifactFileText,
  useArtifactPreviewTicket,
  useDiscardArtifactDrafts,
  useSetArtifactFollow,
  useSettleArtifact,
  useSubmitArtifactReview,
} from "@/features/artifacts/hooks/use-artifacts";
import {
  artifactAnchorDraftKey,
  artifactDrawerComposerDraftKey,
  getArtifactCommentDraft,
  getArtifactViewerUiState,
  patchArtifactCommentDraftAnchor,
  setArtifactViewerUiState,
} from "@/features/artifacts/model/comment-draft-cache";
import { saveArtifactToDisk } from "@/features/artifacts/model/save-artifact";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { Markdown } from "@/features/messages/components/markdown";
import { isNotFound } from "@/lib/by-id-selection";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { ArtifactCommentsDrawer, type ArtifactCommentsTab } from "./artifact-comments-drawer";
import {
  describeArtifactActionError,
  describeArtifactErrorDetail,
} from "@/features/artifacts/model/artifact-errors";
import { ArtifactFollowersStrip } from "./artifact-followers-strip";
import {
  FloatingCommentPopover,
  MobileSelectionCommentBar,
  type FloatingPopoverRect,
} from "./floating-comment-popover";
import { highlightMarkdownTextQuote, MarkdownSelectionComment } from "./markdown-selection-comment";
import { RenameArtifactDialog } from "./rename-artifact-dialog";

export type ArtifactViewMode = "preview" | "files";

const HTML_ZOOM_MIN = 0.5;
const HTML_ZOOM_MAX = 2;
const HTML_ZOOM_STEP = 1.25;
const clampZoom = (v: number): number => Math.min(HTML_ZOOM_MAX, Math.max(HTML_ZOOM_MIN, v));

interface IframeFloatingComment {
  rect: FloatingPopoverRect;
  anchor: ArtifactAnchor;
}

function makeBridgeToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const ARTIFACT_ACTION_BUTTON_CLASS =
  "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:opacity-40";

const VERSION_SELECT_TRIGGER_CLASS =
  "inline-flex h-7 max-w-[11rem] items-center justify-between gap-1.5 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-2 font-mono text-xs text-text-primary outline-none transition-colors hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-border-focus";

export function formatArtifactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isTextReadableFile(relPath: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.startsWith("text/") ||
    ct.includes("javascript") ||
    ct.includes("json") ||
    ct.includes("xml") ||
    ct.includes("svg")
  ) {
    return true;
  }
  return /\.(md|markdown|html|htm|css|js|mjs|ts|tsx|json|txt|csv|svg|yml|yaml|toml)$/i.test(
    relPath,
  );
}

export function deriveAnchorPinnedVersion(input: {
  selectedVersion: number | null;
  currentPinnedVersion: number | null;
  hasActiveAnchorSession: boolean;
  latestVersion: number | null;
}): number | null {
  if (!input.hasActiveAnchorSession || input.selectedVersion !== null) {
    return null;
  }
  return input.currentPinnedVersion ?? input.latestVersion;
}

export function useArtifactViewer(artifactId: string) {
  const initialUi = getArtifactViewerUiState(artifactId);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(
    () => initialUi.selectedVersion,
  );
  const [anchorPinnedVersion, setAnchorPinnedVersion] = useState<number | null>(null);
  const [prevArtifactId, setPrevArtifactId] = useState(artifactId);
  const [mode, setMode] = useState<ArtifactViewMode>(() => initialUi.mode);
  const [selectedFile, setSelectedFile] = useState<string | null>(() => initialUi.selectedFile);
  const [zoom, setZoom] = useState(() => initialUi.zoom);
  const [commentsOpen, setCommentsOpen] = useState(() => initialUi.commentsOpen);
  const [commentsTab, setCommentsTab] = useState<ArtifactCommentsTab>(() => initialUi.commentsTab);
  const [discardDraftsConfirmOpen, setDiscardDraftsConfirmOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useState<ArtifactAnchor | null>(
    () => getArtifactCommentDraft(artifactDrawerComposerDraftKey(artifactId)).anchor ?? null,
  );
  const mobileLayout = useCompactLayout();
  const [pickElementMode, setPickElementMode] = useState(false);
  const [iframeComment, setIframeComment] = useState<IframeFloatingComment | null>(null);
  const [stagedIframeSelection, setStagedIframeSelection] = useState<IframeFloatingComment | null>(
    null,
  );
  const [markdownPopoverOpen, setMarkdownPopoverOpen] = useState(false);

  const markdownScrollRef = useRef<HTMLDivElement>(null);
  const markdownBoundaryRef = useRef<HTMLDivElement>(null);
  const markdownHighlightOverlayRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeReadyRef = useRef(false);
  const pendingHighlightRef = useRef<ArtifactAnchor | null>(null);
  const awaitingHighlightResultRef = useRef(false);
  const lastAnchorToastAtRef = useRef(0);
  const hasActiveAnchorSession = Boolean(
    iframeComment || stagedIframeSelection || pendingAnchor || markdownPopoverOpen,
  );
  const pickElementModeRef = useRef(pickElementMode);
  pickElementModeRef.current = pickElementMode;
  const bridgeTokenRef = useRef<string>(makeBridgeToken());

  const switchedArtifact = prevArtifactId !== artifactId;
  if (switchedArtifact) {
    const nextUi = getArtifactViewerUiState(artifactId);
    setPrevArtifactId(artifactId);
    setSelectedVersion(nextUi.selectedVersion);
    setMode(nextUi.mode);
    setSelectedFile(nextUi.selectedFile);
    setZoom(nextUi.zoom);
    setCommentsOpen(nextUi.commentsOpen);
    setCommentsTab(nextUi.commentsTab);
    setPickElementMode(false);
    setIframeComment(null);
    setStagedIframeSelection(null);
    setPendingAnchor(
      getArtifactCommentDraft(artifactDrawerComposerDraftKey(artifactId)).anchor ?? null,
    );
  }

  useEffect(() => {
    if (prevArtifactId !== artifactId) return;
    setArtifactViewerUiState(artifactId, {
      selectedVersion,
      mode,
      selectedFile,
      zoom,
      commentsOpen,
      commentsTab,
    });
  }, [
    artifactId,
    prevArtifactId,
    selectedVersion,
    mode,
    selectedFile,
    zoom,
    commentsOpen,
    commentsTab,
  ]);

  const setIframeElement = useCallback((node: HTMLIFrameElement | null) => {
    if (iframeRef.current !== node) {
      iframeRef.current = node;
      iframeReadyRef.current = false;
    }
  }, []);

  const detailQuery = useArtifactDetail(artifactId, selectedVersion);
  const detail = detailQuery.data ?? null;
  const queryClient = useQueryClient();
  const observedStampRef = useRef<string | null>(null);

  // Mark this artifact observed whenever it is open with unread activity and the
  // window is visible/focused. Re-checks on focus so updates arriving while
  // unfocused clear as soon as the viewer returns.
  useEffect(() => {
    if (!detail?.has_unread) return;
    const stamp = `${artifactId}:${detail.updated_at}:${detail.current_version}:${detail.open_comment_count}:${detail.unread_mention_count ?? 0}`;
    const triggerObserve = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (observedStampRef.current === stamp) return;
      observedStampRef.current = stamp;
      void postObserve([artifactSource(artifactId)])
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ["activity"] });
          void queryClient.invalidateQueries({ queryKey: ["artifacts"] });
          void queryClient.invalidateQueries({ queryKey: attentionBadgesKey() });
        })
        .catch(() => {
          observedStampRef.current = null;
        });
    };
    triggerObserve();
    window.addEventListener("focus", triggerObserve);
    document.addEventListener("visibilitychange", triggerObserve);
    return () => {
      window.removeEventListener("focus", triggerObserve);
      document.removeEventListener("visibilitychange", triggerObserve);
    };
  }, [
    artifactId,
    detail?.has_unread,
    detail?.updated_at,
    detail?.current_version,
    detail?.open_comment_count,
    detail?.unread_mention_count,
    queryClient,
  ]);

  // Derive anchor version pinning synchronously during render so a remote push
  // never renders a frame of the newer version while an anchor popover or pending
  // anchor is open, and releases back to latest immediately once both clear.
  const nextPinnedVersion = deriveAnchorPinnedVersion({
    selectedVersion,
    currentPinnedVersion: switchedArtifact ? null : anchorPinnedVersion,
    hasActiveAnchorSession,
    latestVersion: detail?.current_version ?? null,
  });
  if (nextPinnedVersion !== anchorPinnedVersion) {
    setAnchorPinnedVersion(nextPinnedVersion);
  }

  const commentsQuery = useArtifactComments(artifactId, Boolean(detail));
  const settleMutation = useSettleArtifact();
  const followMutation = useSetArtifactFollow(artifactId);
  const submitReviewMutation = useSubmitArtifactReview(
    artifactId,
    detail?.home_conversation_id ?? "",
  );
  const discardDraftsMutation = useDiscardArtifactDrafts(
    artifactId,
    detail?.home_conversation_id ?? "",
  );

  const activeVersion = selectedVersion ?? nextPinnedVersion ?? detail?.current_version ?? null;
  const activeVersionMeta = useMemo(
    () => detail?.versions.find((v) => v.version === activeVersion) ?? null,
    [detail, activeVersion],
  );
  const effectiveEntryPath = activeVersionMeta?.entry_path ?? detail?.entry_path ?? null;
  const effectiveKind = activeVersionMeta?.kind ?? detail?.kind ?? "markdown";

  const isMarkdownEntry =
    effectiveKind === "markdown" ||
    Boolean(effectiveEntryPath && /\.(md|markdown)$/i.test(effectiveEntryPath));
  const isHtmlSandbox =
    effectiveKind === "html" ||
    effectiveKind === "bundle" ||
    Boolean(effectiveEntryPath && /\.(html|htm)$/i.test(effectiveEntryPath));

  const entryTextQuery = useArtifactFileText(
    artifactId,
    activeVersion,
    effectiveEntryPath,
    Boolean(detail && mode === "preview" && isMarkdownEntry),
  );

  const inspectedFileMeta = useMemo(() => {
    if (!detail) return null;
    const target = selectedFile ?? effectiveEntryPath;
    return detail.files.find((f) => f.rel_path === target) ?? detail.files[0] ?? null;
  }, [detail, selectedFile, effectiveEntryPath]);

  const inspectedFileQuery = useArtifactFileText(
    artifactId,
    activeVersion,
    inspectedFileMeta?.rel_path,
    Boolean(
      detail &&
      mode === "files" &&
      inspectedFileMeta &&
      isTextReadableFile(inspectedFileMeta.rel_path, inspectedFileMeta.content_type),
    ),
  );

  const ticketQuery = useArtifactPreviewTicket(
    artifactId,
    activeVersion,
    Boolean(detail && mode === "preview" && isHtmlSandbox),
  );

  const iframeUrl = useMemo(() => {
    const raw = ticketQuery.data?.resolvedUrl;
    if (!raw) return null;
    const base = raw.split("#")[0] ?? raw;
    return `${base}#__sh_bridge=${bridgeTokenRef.current}`;
  }, [ticketQuery.data?.resolvedUrl]);

  const openCommentCount =
    commentsQuery.data?.open_comment_count ?? detail?.open_comment_count ?? 0;
  const draftIds = useMemo(
    () => (commentsQuery.data?.drafts ?? []).map((d) => d.id),
    [commentsQuery.data?.drafts],
  );
  const draftCount = draftIds.length;
  const following = commentsQuery.data?.following ?? false;

  const zoomTo = useCallback((raw: number) => {
    setZoom(clampZoom(raw));
    setIframeComment(null);
  }, []);

  const selectVersion = useCallback(
    (next: number) => {
      if (!detail) return;
      pendingHighlightRef.current = null;
      setAnchorPinnedVersion(null);
      setSelectedVersion(next === detail.current_version ? null : next);
      setPickElementMode(false);
      setIframeComment(null);
      setStagedIframeSelection(null);
    },
    [detail],
  );

  const toggleSettle = useCallback(() => {
    if (!detail || settleMutation.isPending) return;
    const nextStatus = detail.status === "settled" ? "working" : "settled";
    const actionLabel =
      nextStatus === "settled"
        ? t("conversationShell.artifactSettle")
        : t("conversationShell.artifactReopen");
    settleMutation.mutate(
      {
        artifactId: detail.id,
        status: nextStatus,
      },
      {
        onError: (err) => toast.error(describeArtifactActionError(err, actionLabel)),
      },
    );
  }, [detail, settleMutation]);

  const toggleFollow = useCallback(() => {
    if (followMutation.isPending) return;
    const actionLabel = following
      ? t("conversationShell.artifactFollowing")
      : t("conversationShell.artifactFollow");
    followMutation.mutate(!following, {
      onError: (err) => toast.error(describeArtifactActionError(err, actionLabel)),
    });
  }, [followMutation, following]);

  const submitDrafts = useCallback(() => {
    if (!detail || draftCount === 0 || submitReviewMutation.isPending) return;
    submitReviewMutation.mutate(undefined, {
      onError: (err) =>
        toast.error(
          describeArtifactActionError(
            err,
            t("conversationShell.artifactSendDrafts", { count: draftCount }),
          ),
        ),
    });
  }, [detail, draftCount, submitReviewMutation]);

  const confirmDiscardDrafts = useCallback(async () => {
    if (!detail || draftIds.length === 0) return;
    await discardDraftsMutation.mutateAsync(draftIds);
  }, [detail, discardDraftsMutation, draftIds]);

  const openDraftsView = useCallback(() => {
    setCommentsTab("drafts");
    setCommentsOpen(true);
  }, []);

  const downloadArtifact = useCallback(() => {
    if (!detail) return;
    void saveArtifactToDisk(detail, activeVersion ?? detail.current_version);
  }, [activeVersion, detail]);

  const toggleFilesView = useCallback(() => {
    setMode((prev) => (prev === "files" ? "preview" : "files"));
    setPickElementMode(false);
    setIframeComment(null);
    setStagedIframeSelection(null);
  }, []);

  const toggleComments = useCallback(() => {
    setCommentsOpen((prev) => !prev);
  }, []);

  const openRename = useCallback(() => {
    setRenameOpen(true);
  }, []);

  const startAnchoredComment = useCallback(
    (anchor: ArtifactAnchor) => {
      setPendingAnchor(anchor);
      patchArtifactCommentDraftAnchor(artifactDrawerComposerDraftKey(artifactId), anchor);
      setCommentsOpen(true);
      setIframeComment(null);
    },
    [artifactId],
  );

  const clearPendingAnchor = useCallback(() => {
    setPendingAnchor(null);
    patchArtifactCommentDraftAnchor(artifactDrawerComposerDraftKey(artifactId), null);
  }, [artifactId]);

  const togglePickElementMode = useCallback(() => {
    setPickElementMode((prev) => {
      const next = !prev;
      if (next) {
        setMode("preview");
        setIframeComment(null);
      }
      return next;
    });
  }, []);

  const postIframeHighlight = useCallback((anchor: ArtifactAnchor): boolean => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return false;
    const color = getComputedStyle(document.documentElement)
      .getPropertyValue("--search-hit-bg-active")
      .trim();
    awaitingHighlightResultRef.current = true;
    win.postMessage(
      {
        type: "sh:artifact:highlight",
        token: bridgeTokenRef.current,
        anchor,
        color,
      },
      "*",
    );
    return true;
  }, []);

  // Clear any queued highlight when switching artifacts or versions so a delayed
  // `ready` handshake never highlights on a different version.
  useEffect(() => {
    pendingHighlightRef.current = null;
    awaitingHighlightResultRef.current = false;
  }, [artifactId, activeVersion]);

  // Reset iframe bridge readiness whenever the iframe target URL or preview mode changes.
  useEffect(() => {
    iframeReadyRef.current = false;
  }, [iframeUrl, isHtmlSandbox, mode]);

  // Push pick-element mode state into the sandboxed HTML iframe whenever it toggles
  // and the bridge has completed its `ready` handshake.
  useEffect(() => {
    if (!iframeReadyRef.current || !isHtmlSandbox || mode !== "preview") return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "sh:artifact:pick-mode",
        token: bridgeTokenRef.current,
        enabled: pickElementMode,
      },
      "*",
    );
  }, [isHtmlSandbox, mode, pickElementMode]);

  // Esc in host window exits pick-element mode cleanly.
  useEffect(() => {
    if (!pickElementMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPickElementMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pickElementMode]);

  // Listen to read-only Host Bridge messages from our sandboxed HTML iframe.
  useEffect(() => {
    if (!isHtmlSandbox) return;
    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.token !== bridgeTokenRef.current) return;

      const msgType = data.type;
      if (msgType === "sh:artifact:ready") {
        // Bridge loaded — flush any queued pick-mode or highlight request.
        iframeReadyRef.current = true;
        if (pickElementModeRef.current) {
          iframe.contentWindow?.postMessage(
            {
              type: "sh:artifact:pick-mode",
              token: bridgeTokenRef.current,
              enabled: true,
            },
            "*",
          );
        }
        const queued = pendingHighlightRef.current;
        if (queued) {
          pendingHighlightRef.current = null;
          postIframeHighlight(queued);
        }
      } else if (msgType === "sh:artifact:selection") {
        const quote = typeof data.quote === "string" ? data.quote.trim() : "";
        const rect = data.rect as
          | { top?: number; bottom?: number; left?: number; right?: number }
          | undefined;
        if (!quote || !rect || typeof rect.top !== "number" || typeof rect.left !== "number") {
          return;
        }
        const frameRect = iframe.getBoundingClientRect();
        const top = frameRect.top + rect.top * zoom;
        const bottom = frameRect.top + (rect.bottom ?? rect.top) * zoom;
        const left = frameRect.left + rect.left * zoom;
        const right = frameRect.left + (rect.right ?? rect.left) * zoom;
        const nextSelection: IframeFloatingComment = {
          rect: { top, bottom, centerX: (left + right) / 2 },
          anchor: {
            kind: "text_quote",
            file: effectiveEntryPath ?? "index.html",
            quote,
            prefix: typeof data.prefix === "string" && data.prefix ? data.prefix : undefined,
            suffix: typeof data.suffix === "string" && data.suffix ? data.suffix : undefined,
          },
        };
        if (mobileLayout) {
          setStagedIframeSelection(nextSelection);
        } else {
          setIframeComment(nextSelection);
        }
      } else if (msgType === "sh:artifact:selection-clear") {
        setStagedIframeSelection(null);
        if (!mobileLayout) {
          setIframeComment((prev) => (prev?.anchor.kind === "text_quote" ? null : prev));
        }
      } else if (msgType === "sh:artifact:element-picked") {
        if (!pickElementModeRef.current) return;
        const selector = typeof data.selector === "string" ? data.selector.trim() : "";
        if (!selector) return;
        const rawPoint = data.point as { x?: number; y?: number } | undefined;
        const point =
          rawPoint && typeof rawPoint.x === "number" && typeof rawPoint.y === "number"
            ? { x: rawPoint.x, y: rawPoint.y }
            : undefined;
        const anchor: ArtifactAnchor = {
          kind: "element",
          file: effectiveEntryPath ?? "index.html",
          selector,
          label: typeof data.label === "string" && data.label ? data.label : undefined,
          text_excerpt:
            typeof data.text_excerpt === "string" && data.text_excerpt
              ? data.text_excerpt
              : undefined,
          point,
        };
        setPickElementMode(false);
        const frameRect = iframe.getBoundingClientRect();
        const rawRect = data.rect as
          | { top?: number; bottom?: number; left?: number; right?: number }
          | undefined;
        let rect: FloatingPopoverRect;
        if (rawRect && typeof rawRect.top === "number" && typeof rawRect.left === "number") {
          const top = frameRect.top + rawRect.top * zoom;
          const bottom = frameRect.top + (rawRect.bottom ?? rawRect.top) * zoom;
          const left = frameRect.left + rawRect.left * zoom;
          const right = frameRect.left + (rawRect.right ?? rawRect.left) * zoom;
          rect = { top, bottom, centerX: (left + right) / 2 };
        } else {
          const xFrac = point ? Math.min(0.95, Math.max(0.05, point.x)) : 0.5;
          const yFrac = point ? Math.min(0.85, Math.max(0.1, point.y)) : 0.35;
          const cy = frameRect.top + yFrac * frameRect.height;
          rect = {
            top: cy - 12,
            bottom: cy + 12,
            centerX: frameRect.left + xFrac * frameRect.width,
          };
        }
        setStagedIframeSelection(null);
        setIframeComment({ rect, anchor });
      } else if (msgType === "sh:artifact:pick-mode-ended") {
        setPickElementMode(false);
      } else if (msgType === "sh:artifact:highlight-result") {
        if (!awaitingHighlightResultRef.current) return;
        awaitingHighlightResultRef.current = false;
        if (data.found === false) {
          const now = Date.now();
          if (now - lastAnchorToastAtRef.current >= 1500) {
            lastAnchorToastAtRef.current = now;
            toast(t("conversationShell.artifactAnchorNotFound"));
          }
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    effectiveEntryPath,
    isHtmlSandbox,
    mobileLayout,
    postIframeHighlight,
    startAnchoredComment,
    zoom,
  ]);

  const highlightAnchor = useCallback(
    (anchor: ArtifactAnchor, closeDrawerIfCompact = false) => {
      const switchingToPreview = mode !== "preview";
      if (switchingToPreview) {
        setMode("preview");
      }
      if (closeDrawerIfCompact) {
        setCommentsOpen(false);
      }
      if (isMarkdownEntry && anchor.kind === "text_quote") {
        window.requestAnimationFrame(() => {
          const container = markdownBoundaryRef.current;
          if (!container) return;
          const found = highlightMarkdownTextQuote(
            container,
            anchor,
            markdownHighlightOverlayRef.current,
          );
          if (!found) {
            toast(t("conversationShell.artifactAnchorNotFound"));
          }
        });
        return;
      }
      if (isHtmlSandbox) {
        // Only post immediately when the iframe stays mounted and has already
        // completed its `sh:artifact:ready` handshake; otherwise queue for `ready`.
        if (!switchingToPreview && !closeDrawerIfCompact && iframeReadyRef.current) {
          if (postIframeHighlight(anchor)) return;
        }
        pendingHighlightRef.current = anchor;
      }
    },
    [isHtmlSandbox, isMarkdownEntry, mode, postIframeHighlight],
  );

  return {
    artifactId,
    detail,
    isLoading: detailQuery.isLoading,
    isError: detailQuery.isError,
    error: detailQuery.error,
    refetch: detailQuery.refetch,
    activeVersion,
    effectiveEntryPath,
    mode,
    setMode,
    inspectedFileMeta,
    setSelectedFile,
    zoom,
    zoomTo,
    atMinZoom: zoom <= HTML_ZOOM_MIN + 1e-3,
    atMaxZoom: zoom >= HTML_ZOOM_MAX - 1e-3,
    isMarkdownEntry,
    isHtmlSandbox,
    entryTextQuery,
    inspectedFileQuery,
    ticketQuery,
    iframeUrl,
    settlePending: settleMutation.isPending,
    followPending: followMutation.isPending,
    submitDraftsPending: submitReviewMutation.isPending,
    discardDraftsPending: discardDraftsMutation.isPending,
    discardDraftsConfirmOpen,
    setDiscardDraftsConfirmOpen,
    following,
    openCommentCount,
    draftCount,
    commentsOpen,
    setCommentsOpen,
    commentsTab,
    setCommentsTab,
    openDraftsView,
    toggleComments,
    renameOpen,
    setRenameOpen,
    openRename,
    pendingAnchor,
    startAnchoredComment,
    clearPendingAnchor,
    highlightAnchor,
    pickElementMode,
    setPickElementMode,
    togglePickElementMode,
    iframeComment,
    setIframeComment,
    stagedIframeSelection,
    setStagedIframeSelection,
    markdownPopoverOpen,
    setMarkdownPopoverOpen,
    markdownScrollRef,
    markdownBoundaryRef,
    markdownHighlightOverlayRef,
    iframeRef,
    setIframeElement,
    selectVersion,
    toggleSettle,
    toggleFollow,
    submitDrafts,
    confirmDiscardDrafts,
    downloadArtifact,
    toggleFilesView,
  };
}

export type ArtifactViewerState = ReturnType<typeof useArtifactViewer>;

/**
 * Overflow menu for secondary artifact actions: Files inspection, Download,
 * Follow / Unfollow, and Settle / Reopen.
 */
export function ArtifactMoreMenu({
  detail,
  mode,
  following,
  followPending,
  settlePending,
  onRename,
  onToggleFiles,
  onDownload,
  onToggleFollow,
  onToggleSettle,
  flat = false,
}: {
  detail: ArtifactDetailDto;
  mode: ArtifactViewMode;
  following: boolean;
  followPending: boolean;
  settlePending: boolean;
  onRename: () => void;
  onToggleFiles: () => void;
  onDownload: () => void;
  onToggleFollow: () => void;
  onToggleSettle: () => void;
  flat?: boolean;
}): JSX.Element {
  const isSettled = detail.status === "settled";
  return (
    <AppDropdownMenu
      align="end"
      trigger={
        <button
          type="button"
          data-sticker
          data-sticker-size="md"
          data-sticker-tone="neutral"
          data-sticker-flat={flat ? "" : undefined}
          className={ARTIFACT_ACTION_BUTTON_CLASS}
          aria-label={t("conversationShell.moreActions")}
          title={t("conversationShell.moreActions")}
        >
          <MoreIcon className="size-3.5" aria-hidden />
        </button>
      }
    >
      <AppDropdownMenuItem icon={<EditIcon className="size-3.5" aria-hidden />} onSelect={onRename}>
        {t("conversationShell.artifactRename")}
      </AppDropdownMenuItem>
      <AppDropdownMenuItem
        icon={<DownloadIcon className="size-3.5" aria-hidden />}
        onSelect={onDownload}
      >
        {t("messages.download")}
      </AppDropdownMenuItem>
      <AppDropdownMenuItem
        icon={<FolderIcon className="size-3.5" aria-hidden />}
        trailing={
          mode === "files" ? <CheckIcon className="size-3.5 text-text-primary" /> : undefined
        }
        onSelect={onToggleFiles}
      >
        {t("conversationShell.artifactFilesCount", { count: detail.files.length })}
      </AppDropdownMenuItem>
      <AppDropdownMenuItem
        icon={
          following ? (
            <BellIcon className="size-3.5" aria-hidden />
          ) : (
            <BellOffIcon className="size-3.5" aria-hidden />
          )
        }
        trailing={following ? <CheckIcon className="size-3.5 text-text-primary" /> : undefined}
        disabled={followPending}
        onSelect={onToggleFollow}
      >
        {following
          ? t("conversationShell.artifactFollowing")
          : t("conversationShell.artifactFollow")}
      </AppDropdownMenuItem>
      <AppDropdownMenuSeparator />
      <AppDropdownMenuItem
        icon={
          isSettled ? (
            <UnlockIcon className="size-3.5" aria-hidden />
          ) : (
            <LockIcon className="size-3.5" aria-hidden />
          )
        }
        disabled={settlePending}
        onSelect={onToggleSettle}
      >
        {isSettled ? t("conversationShell.artifactReopen") : t("conversationShell.artifactSettle")}
      </AppDropdownMenuItem>
    </AppDropdownMenu>
  );
}

function ArtifactVersionSelect({
  detail,
  activeVersion,
  onSelectVersion,
}: {
  detail: ArtifactDetailDto;
  activeVersion: number;
  onSelectVersion: (version: number) => void;
}): JSX.Element {
  return (
    <Select.Root
      value={String(activeVersion)}
      onValueChange={(val) => onSelectVersion(Number(val))}
    >
      <Select.Trigger
        aria-label={t("conversationShell.artifactVersion")}
        className={VERSION_SELECT_TRIGGER_CLASS}
      >
        <Select.Value>
          <span className="tabular-nums">v{activeVersion}</span>
        </Select.Value>
        <Select.Icon className="shrink-0 text-text-muted">
          <ChevronDownIcon className="size-3" aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          align="start"
          className={cn(FILTER_SELECT_CONTENT_CLASS, "min-w-[200px] max-w-[300px]")}
        >
          <Select.Viewport className="p-1">
            {detail.versions.map((v) => {
              const isLatest = v.version === detail.current_version;
              return (
                <Select.Item
                  key={v.version}
                  value={String(v.version)}
                  className={cn(FILTER_SELECT_ITEM_CLASS, "w-full min-w-0 overflow-hidden")}
                >
                  <Select.ItemText asChild>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                      <span className="shrink-0 font-mono tabular-nums">v{v.version}</span>
                      {v.note ? (
                        <span className="min-w-0 flex-1 truncate font-sans text-text-muted">
                          {v.note}
                        </span>
                      ) : null}
                    </span>
                  </Select.ItemText>
                  {isLatest ? (
                    <span className="shrink-0 text-(length:--text-badge) text-text-muted">
                      {t("conversationShell.artifactLatest")}
                    </span>
                  ) : null}
                  <Select.ItemIndicator className="absolute right-2 inline-flex items-center">
                    <CheckIcon className="size-3.5 text-text-primary" />
                  </Select.ItemIndicator>
                </Select.Item>
              );
            })}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

export function ArtifactControlsStrip({
  viewer,
  compact = false,
  hideMoreMenu = false,
  trailingAction,
}: {
  viewer: ArtifactViewerState;
  compact?: boolean;
  /** Omit the overflow menu when the native compact navigation bar already owns it. */
  hideMoreMenu?: boolean;
  /** Optional rightmost action button (e.g. collapse wide tab back into side panel). */
  trailingAction?: ReactNode;
}): JSX.Element | null {
  const mobileLayout = useCompactLayout();
  const { detail, activeVersion, mode, setMode, isHtmlSandbox } = viewer;
  if (!detail || !activeVersion) return null;

  const showHtmlControls = mode === "preview" && isHtmlSandbox;
  const showZoomControls = showHtmlControls && !mobileLayout;
  const commentBadge = viewer.openCommentCount + viewer.draftCount;

  return (
    <div
      data-artifact-controls
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-(--space-item) border-b border-border-subtle",
        compact ? "px-3 py-1.5" : "px-4 py-2",
      )}
    >
      <div className="flex min-w-0 items-center gap-(--space-item)">
        {mode === "files" ? (
          <Button
            type="button"
            variant="neutral"
            size="sm"
            onClick={() => setMode("preview")}
            className="gap-1 px-2 text-xs font-semibold"
            title={t("conversationShell.artifactBackToPreview")}
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            {t("common.back")}
          </Button>
        ) : null}
        <ArtifactVersionSelect
          detail={detail}
          activeVersion={activeVersion}
          onSelectVersion={viewer.selectVersion}
        />
        {showZoomControls ? (
          <div
            className="flex shrink-0 items-center gap-1.5"
            role="group"
            aria-label={t("conversationShell.zoom")}
          >
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-sticker
                data-sticker-size="md"
                data-sticker-tone="neutral"
                data-sticker-flat
                className={ARTIFACT_ACTION_BUTTON_CLASS}
                onClick={() => viewer.zoomTo(viewer.zoom / HTML_ZOOM_STEP)}
                disabled={viewer.atMinZoom}
                aria-label={t("conversationShell.zoomOut")}
                title={t("conversationShell.zoomOut")}
              >
                <ZoomOutIcon className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                data-sticker
                data-sticker-size="md"
                data-sticker-tone="neutral"
                data-sticker-flat
                className={ARTIFACT_ACTION_BUTTON_CLASS}
                onClick={() => viewer.zoomTo(viewer.zoom * HTML_ZOOM_STEP)}
                disabled={viewer.atMaxZoom}
                aria-label={t("conversationShell.zoomIn")}
                title={t("conversationShell.zoomIn")}
              >
                <ZoomInIcon className="size-3.5" aria-hidden />
              </button>
            </div>
            {!compact ? (
              <RangeInput
                className="w-20"
                min={HTML_ZOOM_MIN * 100}
                max={HTML_ZOOM_MAX * 100}
                step="any"
                value={viewer.zoom * 100}
                aria-label={t("conversationShell.zoomLevel")}
                onChange={(e) => viewer.zoomTo(Number(e.target.value) / 100)}
              />
            ) : null}
            <button
              type="button"
              onClick={() => viewer.zoomTo(1)}
              className="min-w-10 rounded-(--chip-radius) px-1 py-0.5 font-mono text-(length:--text-meta) tabular-nums text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
              title={t("conversationShell.zoomLevel")}
            >
              {Math.round(viewer.zoom * 100)}%
            </button>
          </div>
        ) : null}
        {detail.status === "settled" ? (
          <span
            data-panel-pill
            className="inline-flex shrink-0 items-center gap-1 bg-success-soft px-1.5 py-0.5 text-(length:--text-meta) font-medium text-success"
          >
            <CheckIcon className="size-3" aria-hidden />
            {t("conversationShell.artifactSettled")}
          </span>
        ) : null}
      </div>

      <TooltipProvider>
        <div className="flex shrink-0 items-center gap-(--space-item)">
          <ArtifactFollowersStrip
            followers={detail.followers}
            conversationId={detail.home_conversation_id}
            maxVisible={mobileLayout ? 2 : 3}
          />

          {showHtmlControls ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-sticker
                  data-sticker-size="md"
                  data-sticker-tone="neutral"
                  data-sticker-flat
                  onClick={viewer.togglePickElementMode}
                  aria-pressed={viewer.pickElementMode}
                  aria-label={t("conversationShell.artifactPickElement")}
                  className={cn(
                    ARTIFACT_ACTION_BUTTON_CLASS,
                    viewer.pickElementMode &&
                      "bg-chip-selected text-text-chip-selected hover:bg-chip-selected hover:text-text-chip-selected",
                  )}
                >
                  <SelectTextIcon className="size-3.5" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {viewer.pickElementMode
                  ? t("conversationShell.artifactPickElementActive")
                  : t("conversationShell.artifactPickElement")}
              </TooltipContent>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-sticker
                data-sticker-size="md"
                data-sticker-tone="neutral"
                data-sticker-flat
                onClick={viewer.toggleComments}
                aria-pressed={viewer.commentsOpen}
                aria-label={t("conversationShell.artifactComments")}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-(--control-radius) text-xs transition-colors focus-outline",
                  commentBadge > 0 ? "px-2" : "w-7",
                  viewer.commentsOpen
                    ? "bg-chip-selected font-medium text-text-chip-selected"
                    : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                )}
              >
                <ThreadIcon className="size-3.5" aria-hidden />
                {commentBadge > 0 ? <span className="tabular-nums">{commentBadge}</span> : null}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t("conversationShell.artifactComments")}</TooltipContent>
          </Tooltip>

          {!hideMoreMenu ? (
            <ArtifactMoreMenu
              detail={detail}
              mode={viewer.mode}
              following={viewer.following}
              followPending={viewer.followPending}
              settlePending={viewer.settlePending}
              onRename={viewer.openRename}
              onToggleFiles={viewer.toggleFilesView}
              onDownload={viewer.downloadArtifact}
              onToggleFollow={viewer.toggleFollow}
              onToggleSettle={viewer.toggleSettle}
              flat
            />
          ) : null}
          {trailingAction}
        </div>
      </TooltipProvider>
    </div>
  );
}

function ArtifactDraftsFloatingBar({
  draftCount,
  pending,
  discardPending,
  onDiscardDrafts,
  onViewDrafts,
  onSubmitDrafts,
}: {
  draftCount: number;
  pending: boolean;
  discardPending: boolean;
  onDiscardDrafts: () => void;
  onViewDrafts: () => void;
  onSubmitDrafts: () => void;
}): JSX.Element {
  return (
    <div
      data-artifact-drafts-bar
      className="pointer-events-none absolute inset-x-0 bottom-[max(16px,env(safe-area-inset-bottom))] z-20 flex justify-center px-4"
    >
      <TooltipProvider>
        <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-(--floating-radius) border border-white/15 bg-(--bg-structure-dark) p-1.5 text-(--text-on-structure) shadow-popover">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={pending || discardPending}
                onClick={onDiscardDrafts}
                aria-label={t("conversationShell.artifactDiscardDrafts")}
                className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-(--text-on-structure)/70 transition-colors hover:bg-white/12 hover:text-danger focus-outline disabled:pointer-events-none disabled:opacity-50"
              >
                <DeleteIcon className="size-3.5" aria-hidden />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">
              {t("conversationShell.artifactDiscardDrafts")}
            </TooltipContent>
          </Tooltip>
          <button
            type="button"
            onClick={onViewDrafts}
            className="inline-flex h-7 items-center justify-center rounded-(--control-radius) px-2.5 text-xs font-medium text-(--text-on-structure)/85 transition-colors hover:bg-white/12 hover:text-(--text-on-structure) focus-outline"
          >
            {t("conversationShell.artifactViewDrafts")}
          </button>
          <button
            type="button"
            disabled={pending || discardPending}
            onClick={onSubmitDrafts}
            className="inline-flex h-7 items-center justify-center rounded-(--control-radius) bg-(--bg-control-primary) px-3 text-xs font-medium text-(--text-on-control-primary) transition-colors hover:bg-(--bg-control-primary-hover) focus-outline disabled:pointer-events-none disabled:opacity-50"
          >
            {t("conversationShell.artifactSendDrafts", { count: draftCount })}
          </button>
        </div>
      </TooltipProvider>
    </div>
  );
}

export function ArtifactViewerBody({
  viewer,
  compact = false,
  pointerEventsDisabled = false,
  composerDirectory,
}: {
  viewer: ArtifactViewerState;
  compact?: boolean;
  /** Disables iframe pointer capture while resizing the adjacent comments drawer. */
  pointerEventsDisabled?: boolean;
  composerDirectory?: ComposerDirectory;
}): JSX.Element {
  const {
    artifactId,
    detail,
    isLoading,
    isError,
    error,
    refetch,
    activeVersion,
    effectiveEntryPath,
    mode,
    isMarkdownEntry,
    isHtmlSandbox,
    entryTextQuery,
    ticketQuery,
    iframeUrl,
    zoom,
    inspectedFileMeta,
    setSelectedFile,
    inspectedFileQuery,
    markdownScrollRef,
    markdownBoundaryRef,
    markdownHighlightOverlayRef,
    setIframeElement,
    iframeComment,
    setIframeComment,
    stagedIframeSelection,
    setStagedIframeSelection,
    markdownPopoverOpen,
    setMarkdownPopoverOpen,
    pickElementMode,
    draftCount,
    commentsOpen,
    openDraftsView,
    submitDrafts,
    submitDraftsPending,
    discardDraftsPending,
    discardDraftsConfirmOpen,
    setDiscardDraftsConfirmOpen,
    confirmDiscardDrafts,
  } = viewer;

  if (isLoading) {
    return <DocumentSkeleton label={t("conversationShell.artifactLoading")} />;
  }

  if (isError && !isNotFound(error)) {
    return (
      <EmptyState
        size="compact"
        fill
        title={t("conversationShell.couldntLoadArtifact")}
        description={describeArtifactErrorDetail(error)}
        action={{
          label: t("common.retry"),
          onClick: () => void refetch(),
        }}
      />
    );
  }

  if (isError || !detail || !activeVersion) {
    return <EmptyState size="compact" fill title={t("conversationShell.artifactNotFound")} />;
  }

  const showDraftsBar =
    draftCount > 0 &&
    !commentsOpen &&
    !iframeComment &&
    !stagedIframeSelection &&
    !markdownPopoverOpen;

  let content: JSX.Element;
  if (mode === "preview" && isMarkdownEntry) {
    content = (
      <div
        ref={markdownScrollRef}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          compact ? "px-4 py-3" : "px-(--space-section) py-(--space-surface)",
          showDraftsBar && "pb-16",
        )}
      >
        <div className={cn("relative", !compact && "mx-auto max-w-3xl")}>
          <div ref={markdownBoundaryRef}>
            {entryTextQuery.isLoading ? (
              <DocumentSkeleton label={t("conversationShell.artifactLoading")} />
            ) : entryTextQuery.isError ? (
              <div className="py-6 text-center text-xs text-text-muted">
                {t("conversationShell.artifactDocumentError")}
              </div>
            ) : (
              <Markdown content={entryTextQuery.data ?? ""} renderBudget="unbounded" />
            )}
          </div>
          <div ref={markdownHighlightOverlayRef} className="pointer-events-none absolute inset-0" />
        </div>
        <MarkdownSelectionComment
          boundaryRef={markdownBoundaryRef}
          scrollContainerRef={markdownScrollRef}
          entryPath={effectiveEntryPath ?? detail.entry_path}
          artifactId={detail.id}
          conversationId={detail.home_conversation_id}
          workspaceId={detail.workspace_id}
          composerDirectory={composerDirectory}
          activeVersion={activeVersion}
          onOpenChange={setMarkdownPopoverOpen}
        />
      </div>
    );
  } else if (mode === "preview" && isHtmlSandbox) {
    if (ticketQuery.isLoading) {
      content = <DocumentSkeleton label={t("conversationShell.artifactPreparingSandbox")} />;
    } else if (ticketQuery.isError || !ticketQuery.data || !iframeUrl) {
      content = (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-text-muted">
          {t("conversationShell.artifactSandboxError")}
        </div>
      );
    } else {
      content = (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-(--pane-bg)">
          {pickElementMode ? (
            <div className="pointer-events-none absolute top-2 left-1/2 z-10 -translate-x-1/2 rounded-(--floating-radius) border border-border bg-bg-floating px-2.5 py-1 text-(length:--text-meta) font-medium text-text-primary shadow-popover">
              {t("conversationShell.artifactPickElementActive")}
            </div>
          ) : null}
          <iframe
            ref={setIframeElement}
            key={`${artifactId}:${activeVersion}:${ticketQuery.data.ticket}`}
            title={`${detail.title} v${activeVersion}`}
            src={iframeUrl}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className={cn(
              "absolute inset-0 block border-0 bg-white",
              pointerEventsDisabled && "pointer-events-none",
            )}
            style={{
              width: `${100 / zoom}%`,
              height: `${100 / zoom}%`,
              transform: zoom === 1 ? undefined : `scale(${zoom})`,
              transformOrigin: "top left",
            }}
          />
          {iframeComment ? (
            <FloatingCommentPopover
              key={artifactAnchorDraftKey(detail.id, iframeComment.anchor)}
              rect={iframeComment.rect}
              anchor={iframeComment.anchor}
              artifactId={detail.id}
              conversationId={detail.home_conversation_id}
              workspaceId={detail.workspace_id}
              composerDirectory={composerDirectory}
              activeVersion={activeVersion}
              onClose={() => setIframeComment(null)}
            />
          ) : stagedIframeSelection ? (
            <MobileSelectionCommentBar
              anchor={stagedIframeSelection.anchor}
              onComment={() => {
                setIframeComment(stagedIframeSelection);
                setStagedIframeSelection(null);
              }}
              onDismiss={() => setStagedIframeSelection(null)}
            />
          ) : null}
        </div>
      );
    }
  } else {
    /* Files view (entered via the More menu, or fallback for non-MD/non-HTML files) */
    content = (
      <div className={cn("flex min-h-0 flex-1", compact ? "flex-col" : "flex-row")}>
        <div
          className={cn(
            "shrink-0 overflow-y-auto p-2",
            compact
              ? "max-h-44 border-b border-border-subtle"
              : "w-56 border-r border-border-subtle",
          )}
        >
          <div className="flex flex-col gap-0.5">
            {detail.files.map((file) => {
              const active = inspectedFileMeta?.rel_path === file.rel_path;
              return (
                <button
                  key={file.rel_path}
                  type="button"
                  onClick={() => setSelectedFile(file.rel_path)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-(--chip-radius) px-2 py-1.5 text-left text-xs transition-colors focus-outline",
                    active
                      ? "bg-bg-selected font-medium text-text-selected"
                      : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                  )}
                >
                  <span className="truncate font-mono">{file.rel_path}</span>
                  <span className="shrink-0 font-mono text-(length:--text-badge) tabular-nums text-text-muted">
                    {formatArtifactBytes(file.size)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-auto bg-bg-island p-(--space-surface)",
            showDraftsBar && "pb-16",
          )}
        >
          {!inspectedFileMeta ? null : isTextReadableFile(
              inspectedFileMeta.rel_path,
              inspectedFileMeta.content_type,
            ) ? (
            inspectedFileQuery.isLoading ? (
              <div className="text-xs text-text-muted">
                {t("conversationShell.artifactLoadingFile")}
              </div>
            ) : (
              <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs leading-relaxed text-text-island">
                {inspectedFileQuery.data ?? ""}
              </pre>
            )
          ) : (
            <div className="text-xs text-text-muted">
              {t("conversationShell.artifactBinaryFile", {
                type: inspectedFileMeta.content_type,
                size: formatArtifactBytes(inspectedFileMeta.size),
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {content}
      {showDraftsBar ? (
        <ArtifactDraftsFloatingBar
          draftCount={draftCount}
          pending={submitDraftsPending}
          discardPending={discardDraftsPending}
          onDiscardDrafts={() => setDiscardDraftsConfirmOpen(true)}
          onViewDrafts={openDraftsView}
          onSubmitDrafts={submitDrafts}
        />
      ) : null}
      <ConfirmDialog
        open={discardDraftsConfirmOpen}
        onOpenChange={setDiscardDraftsConfirmOpen}
        title={t("conversationShell.artifactDiscardDraftsTitle")}
        confirmLabel={t("conversationShell.artifactDiscardDrafts")}
        variant="destructive"
        pending={discardDraftsPending}
        onConfirm={confirmDiscardDrafts}
      />
    </div>
  );
}

const ARTIFACT_COMMENTS_WIDTH_STORAGE_KEY = "silverhand.layout.artifact-comments-width";
const ARTIFACT_COMMENTS_DEFAULT_WIDTH = 352;
const ARTIFACT_COMMENTS_MIN_WIDTH = 280;
const ARTIFACT_COMMENTS_MAX_WIDTH = 640;
const ARTIFACT_PREVIEW_MIN_WIDTH = 320;

export function ChannelArtifactTab({
  artifactId,
  directory,
  onCollapse,
}: {
  artifactId: string;
  directory?: ComposerDirectory;
  /** Moves this artifact to the right side panel beside the conversation. */
  onCollapse?: () => void;
}): JSX.Element {
  const compact = useCompactLayout();
  const viewer = useArtifactViewer(artifactId);
  const { detail, activeVersion } = viewer;
  const splitRowRef = useRef<HTMLDivElement>(null);
  const commentsWidth = useResizableWidth({
    storageKey: ARTIFACT_COMMENTS_WIDTH_STORAGE_KEY,
    defaultWidth: ARTIFACT_COMMENTS_DEFAULT_WIDTH,
    min: ARTIFACT_COMMENTS_MIN_WIDTH,
    max: ARTIFACT_COMMENTS_MAX_WIDTH,
    edge: "left",
    bounds: () => {
      const rowWidth = splitRowRef.current?.getBoundingClientRect().width ?? 0;
      if (rowWidth <= 0) return null;
      const drawerEl = splitRowRef.current?.querySelector<HTMLElement>(
        "[data-artifact-comments-drawer]",
      );
      const currentWidth = drawerEl?.getBoundingClientRect().width ?? commentsWidth.width;
      const maxForRow = Math.max(
        ARTIFACT_COMMENTS_MIN_WIDTH,
        Math.min(ARTIFACT_COMMENTS_MAX_WIDTH, Math.floor(rowWidth - ARTIFACT_PREVIEW_MIN_WIDTH)),
      );
      return { width: currentWidth, min: ARTIFACT_COMMENTS_MIN_WIDTH, max: maxForRow };
    },
  });

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--pane-bg)">
      {compact ? (
        viewer.commentsOpen && detail && activeVersion ? (
          <ArtifactCommentsDrawer
            key={detail.id}
            artifactId={detail.id}
            conversationId={detail.home_conversation_id}
            workspaceId={detail.workspace_id}
            composerDirectory={directory}
            activeVersion={activeVersion}
            pendingAnchor={viewer.pendingAnchor}
            onClearPendingAnchor={viewer.clearPendingAnchor}
            onSelectAnchor={(anchor) => viewer.highlightAnchor(anchor, true)}
            activeTab={viewer.commentsTab}
            onTabChange={viewer.setCommentsTab}
            onBack={() => viewer.setCommentsOpen(false)}
            compact
          />
        ) : (
          <>
            <ArtifactControlsStrip viewer={viewer} compact />
            <ArtifactViewerBody viewer={viewer} compact composerDirectory={directory} />
          </>
        )
      ) : (
        <>
          <ArtifactControlsStrip
            viewer={viewer}
            trailingAction={
              onCollapse ? (
                <button
                  type="button"
                  onClick={onCollapse}
                  data-sticker
                  data-sticker-size="md"
                  data-sticker-tone="neutral"
                  data-sticker-flat
                  className={ARTIFACT_ACTION_BUTTON_CLASS}
                  aria-label={t("conversationShell.openInSidePanel")}
                  title={t("conversationShell.openInSidePanel")}
                >
                  <CollapseIcon className="size-3.5" aria-hidden />
                </button>
              ) : undefined
            }
          />

          <div ref={splitRowRef} className="relative flex min-h-0 flex-1 overflow-hidden">
            <ArtifactViewerBody
              viewer={viewer}
              pointerEventsDisabled={commentsWidth.isDragging}
              composerDirectory={directory}
            />
            {viewer.commentsOpen && detail && activeVersion ? (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  data-active={commentsWidth.isDragging ? "true" : undefined}
                  onPointerDown={commentsWidth.startResize}
                  className="group relative z-10 -mx-0.5 w-1 shrink-0 cursor-col-resize touch-none select-none [-webkit-touch-callout:none]"
                >
                  <div className="absolute -inset-x-1.5 inset-y-0" />
                  <div
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-(--splitter-hover-bg) opacity-0 transition-opacity group-hover:opacity-100 group-data-[active=true]:opacity-100"
                  />
                </div>
                <ArtifactCommentsDrawer
                  key={detail.id}
                  artifactId={detail.id}
                  conversationId={detail.home_conversation_id}
                  workspaceId={detail.workspace_id}
                  composerDirectory={directory}
                  activeVersion={activeVersion}
                  pendingAnchor={viewer.pendingAnchor}
                  onClearPendingAnchor={viewer.clearPendingAnchor}
                  onSelectAnchor={(anchor) => viewer.highlightAnchor(anchor, false)}
                  activeTab={viewer.commentsTab}
                  onTabChange={viewer.setCommentsTab}
                  onClose={() => viewer.setCommentsOpen(false)}
                  width={commentsWidth.width}
                />
              </>
            ) : null}
          </div>
        </>
      )}

      {detail ? (
        <RenameArtifactDialog
          open={viewer.renameOpen}
          onOpenChange={viewer.setRenameOpen}
          artifactId={detail.id}
          currentTitle={detail.title}
        />
      ) : null}
    </div>
  );
}
