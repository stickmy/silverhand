import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  MessageStreamCapability,
  MessageStreamEvent,
  MessageStreamSync,
  StreamFrame,
  StreamLocatorRef,
  StreamScrollCommand,
} from "@silverhand/client";
import {
  apiPaths,
  type AgentDto,
  type AttachmentSnapshot,
  type MessageAnswerAck,
  type MessageAnswerWithdrawAck,
  type ReplyBadgeSummary,
  type StreamUnreadDto,
  type TaskStatus,
  type ThreadReplyPreviewRow,
  type UserDto,
} from "@silverhand/shared";
import { api, fetchBackendBytes } from "@/lib/api";
import { t, useLocale } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useStreamCovered } from "@/lib/stream-cover-scope";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { useCompactLayout } from "@/navigation/layout";
import { usePageLive, usePageUnder } from "@/navigation/page-stack";
import { getPlatform } from "@/platform";
import { buildLocatorTargetUrl, useNavActions } from "@/router";
import { useAppearance } from "@/features/appearance/use-appearance";
import { htmlPreviewSrcDoc } from "@/features/attachments/html-preview-csp";
import { type CachedMessage, isCommittedMessage } from "@/features/channels/pending-message";
import { invalidateMessageRowInActiveProjections } from "@/features/channels/projection-cache";
import { useToggleReaction } from "@/features/channels/reaction-hooks";
import {
  locatorChannelListWorkspaceId,
  resolveLocatorWorkspaceId,
  type LocatorChannelRow,
} from "@/features/conversations/locator-target";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import type { ChannelReference } from "@/features/messages/components/channel-ref";
import type { WorkspaceChannelReference } from "@/features/messages/components/conversation-ref";
import { menuSections } from "@/features/messages/components/message-context-menu";
import { isDarkTheme } from "@/features/messages/components/mermaid-diagram";
import { QUICK_REACTIONS } from "@/features/messages/components/reaction-picker";
import type { StaticTaskRefSummary } from "@/features/messages/components/task-ref";
import type { MessageActionSurface } from "@/features/messages/hooks/use-message-action-surface";
import { useMessageLayoutMode } from "@/features/messages/hooks/use-message-layout-mode";
import { requestMentionInComposer } from "@/features/messages/mention-to-composer";
import type { StreamItem } from "@/features/messages/model/group-messages";
import type { UserNameResolver } from "@/features/session/current-user";
import { useTaskRefContext } from "@/features/tasks/components/task-ref-context";
import { useUpdateTaskStatus } from "@/features/tasks/hooks/hooks";
import {
  canLookupTaskByNumber,
  fetchTaskByNumber,
  taskBoardCacheScope,
  taskByNumberKey,
} from "@/features/tasks/hooks/use-task-by-number";
import {
  useArchivedChannelsAcrossWorkspaces,
  useChannelsAcrossWorkspaces,
  useWorkspaces,
} from "@/features/workspaces/hooks";
import {
  collectReferencedLocators,
  collectReferencedTaskNumbers,
  diffStreamRows,
  projectStreamRows,
  resolveStreamLocators,
  sampleStreamPalette,
  type ResolvedTaskRef,
} from "../../model/native-message-stream-projector";
import type { InitialListAnchor } from "../../model/message-list-window";
import type { MessageScrollerHandle } from "./message-scroller";

function measureFrame(el: HTMLElement | null): StreamFrame | null {
  if (!el) {
    return null;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function framesEqual(a: StreamFrame | null, b: StreamFrame | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

export interface NativeMessageStreamProps {
  stream: MessageStreamCapability;
  streamKey: string;
  channelId: string;
  workspaceId: string | null;
  viewportRef: RefObject<HTMLDivElement | null>;
  controlRef: Ref<MessageScrollerHandle>;
  surfaceActive: boolean;
  isLoading: boolean;
  leadingMessage: CachedMessage | null;
  items: readonly StreamItem[];
  dayLabels: ReadonlyMap<string, string>;
  authorContinuations: ReadonlySet<string>;
  agentsById: Map<string, AgentDto>;
  agentsByName: Map<string, AgentDto>;
  humansByName: Map<string, UserDto>;
  channelsByName: Map<string, ChannelReference | null>;
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  taskRefsByNumber?: Map<number, StaticTaskRefSummary>;
  replyCountsByRoot?: Record<string, number>;
  replySummariesByRoot?: Record<string, ReplyBadgeSummary>;
  threadUnreadByRoot?: Record<string, StreamUnreadDto>;
  replyPreviewsByRoot?: Record<string, ThreadReplyPreviewRow[]>;
  viewer?: UserDto | null;
  userResolver?: UserNameResolver;
  actions: MessageActionSurface;
  hasMoreBefore: boolean;
  isFetchingEarlier: boolean;
  hasMoreAfter: boolean;
  isFetchingLater: boolean;
  isAtTail: boolean;
  hasNewerLiveGap: boolean;
  canReact: boolean;
  canParticipate: boolean;
  canMutateLinkedTask: boolean;
  flashedMessageId: string | null;
  initialAnchor?: InitialListAnchor;
  onLoadEarlier: () => void;
  onLoadLater: () => void;
  onAtBottomChange: (atBottom: boolean) => void;
  onTopItemChange: (key: string) => void;
  onResetToLatest?: () => void;
  onOpenThread?: (rootMessageId: string, jumpToMessageId?: string) => void;
  onOpenChannelRef?: (channelId: string) => void;
  onOpenConversationRef?: (conversationId: string) => void;
  onLocateMessage: (messageId: string) => void;
  onOpenAttachment?: (att: AttachmentSnapshot) => void;
  emptyTitle: string;
  emptyDescription?: string;
}

/**
 * Bridges `MessageList` to the native UIKit `MessageStreamView` on iOS/iPadOS/Duo.
 * Web remains single source of truth for data, pagination, permissions, and i18n;
 * native owns Markdown parsing, CoreText layout, scrolling, and keyboard clearance.
 */
export function NativeMessageStream(props: NativeMessageStreamProps): JSX.Element {
  const {
    stream,
    streamKey,
    channelId,
    workspaceId,
    viewportRef,
    controlRef,
    surfaceActive,
    isLoading,
    leadingMessage,
    items,
    dayLabels,
    authorContinuations,
    agentsById,
    agentsByName,
    humansByName,
    channelsByName,
    conversationRefsById,
    taskRefsByNumber,
    replyCountsByRoot,
    replySummariesByRoot,
    threadUnreadByRoot,
    replyPreviewsByRoot,
    viewer,
    userResolver,
    actions,
    hasMoreBefore,
    isFetchingEarlier,
    hasMoreAfter,
    isFetchingLater,
    isAtTail,
    hasNewerLiveGap,
    canReact,
    canParticipate,
    canMutateLinkedTask,
    flashedMessageId,
    initialAnchor,
    onLoadEarlier,
    onLoadLater,
    onAtBottomChange,
    onTopItemChange,
    onResetToLatest,
    onOpenThread,
    onOpenChannelRef,
    onOpenConversationRef,
    onLocateMessage,
    onOpenAttachment,
    emptyTitle,
    emptyDescription,
  } = props;

  const locale = useLocale();
  const compact = useCompactLayout();
  const pageLive = usePageLive();
  const pageUnder = usePageUnder();
  const covered = useStreamCovered();
  const { appearance } = useAppearance();
  const layoutMode = useMessageLayoutMode();
  const qc = useQueryClient();
  const toggleReaction = useToggleReaction();
  const updateTaskStatus = useUpdateTaskStatus();
  const onOpenTask = useTaskRefContext()?.onOpenTask;
  const { go, openAgentPanel, openHumanPanel } = useNavActions();
  const workspacesQuery = useWorkspaces();
  const workspaces = workspacesQuery.data;
  const directPairs = useDirectPairs();

  const [wideFrame, setWideFrame] = useState<StreamFrame | null>(null);
  const [pendingScroll, setPendingScroll] = useState<StreamScrollCommand | null>(null);

  const referencedLocators = useMemo(
    () => collectReferencedLocators(leadingMessage, items),
    [leadingMessage, items],
  );
  const locatorWorkspaceIds = useMemo(() => {
    if (!workspaces || referencedLocators.size === 0) {
      return [];
    }
    const ids = new Set<string>();
    for (const locator of referencedLocators.values()) {
      const wid = resolveLocatorWorkspaceId(locator, workspaces);
      const listId = locatorChannelListWorkspaceId(locator, wid);
      if (listId) {
        ids.add(listId);
      }
    }
    return Array.from(ids).sort();
  }, [referencedLocators, workspaces]);
  const locatorLiveChannelQueries = useChannelsAcrossWorkspaces(locatorWorkspaceIds);
  const locatorArchivedChannelQueries = useArchivedChannelsAcrossWorkspaces(locatorWorkspaceIds);
  const locatorChannelQueriesRef = useRef({
    live: locatorLiveChannelQueries,
    archived: locatorArchivedChannelQueries,
  });
  locatorChannelQueriesRef.current = {
    live: locatorLiveChannelQueries,
    archived: locatorArchivedChannelQueries,
  };
  const locatorChannelsSignature = locatorWorkspaceIds
    .map((wid, idx) => {
      const liveRows = locatorLiveChannelQueries[idx]?.data;
      const archivedRows = locatorArchivedChannelQueries[idx]?.data;
      const liveSig = liveRows
        ? liveRows
            .map((c) => `${c.id}:${c.title}:${c.closed_at ?? ""}:${c.archived_at ?? ""}`)
            .join(",")
        : "";
      const archivedSig = archivedRows
        ? archivedRows
            .map((c) => `${c.id}:${c.title}:${c.closed_at ?? ""}:${c.archived_at ?? ""}`)
            .join(",")
        : "";
      return `${wid}|${liveSig}|${archivedSig}`;
    })
    .join(";");
  const resolvedLocators = useMemo(() => {
    void locatorChannelsSignature;
    void locale;
    if (referencedLocators.size === 0) {
      return new Map<
        string,
        ReturnType<typeof resolveStreamLocators> extends Map<string, infer V> ? V : never
      >();
    }
    const channelsByWorkspaceId = new Map<string, LocatorChannelRow[]>();
    locatorWorkspaceIds.forEach((wid, idx) => {
      const liveRows = locatorChannelQueriesRef.current.live[idx]?.data ?? [];
      const archivedRows = locatorChannelQueriesRef.current.archived[idx]?.data ?? [];
      channelsByWorkspaceId.set(wid, [...liveRows, ...archivedRows]);
    });
    return resolveStreamLocators(referencedLocators, {
      workspaces: workspaces ?? [],
      channelsByWorkspaceId,
      viewerHandle: viewer?.name ?? null,
      pairs: directPairs,
    });
  }, [
    referencedLocators,
    locatorWorkspaceIds,
    locatorChannelsSignature,
    workspaces,
    viewer?.name,
    directPairs,
    locale,
  ]);
  const locatorsByHref = useMemo(() => {
    const map = new Map<string, StreamLocatorRef>();
    for (const [href, entry] of resolvedLocators) {
      map.set(href, entry.ref);
    }
    return map;
  }, [resolvedLocators]);

  const taskNumbers = useMemo(
    () => collectReferencedTaskNumbers(leadingMessage, items),
    [leadingMessage, items],
  );
  const taskBoardScope = useMemo(
    () => taskBoardCacheScope({ workspaceId, conversationId: channelId }),
    [workspaceId, channelId],
  );
  const taskQueries = useQueries({
    queries: taskNumbers.map((taskNumber) => ({
      queryKey: taskByNumberKey(taskBoardScope, taskNumber),
      queryFn: () => fetchTaskByNumber(channelId, taskNumber),
      enabled: canLookupTaskByNumber(channelId, taskNumber),
      staleTime: 30 * 1000,
      gcTime: 5 * 60 * 1000,
    })),
  });
  const resolvedTasksRef = useRef(taskQueries);
  resolvedTasksRef.current = taskQueries;
  const taskQueriesSignature = taskQueries
    .map((q) =>
      q.data ? `${q.data.task_number}:${q.data.id}:${q.data.status}:${q.data.title}` : "",
    )
    .join("|");
  const resolvedTaskRefsByNumber = useMemo(() => {
    void taskQueriesSignature;
    const map = new Map<number, ResolvedTaskRef>();
    if (taskRefsByNumber) {
      for (const [num, summary] of taskRefsByNumber) {
        map.set(num, summary);
      }
    }
    for (const q of resolvedTasksRef.current) {
      const task = q.data;
      if (task) {
        map.set(task.task_number, {
          id: task.id,
          task_number: task.task_number,
          title: task.title,
          status: task.status,
        });
      }
    }
    return map;
  }, [taskRefsByNumber, taskQueriesSignature]);

  const revisionRef = useRef(0);
  const prevKeyRef = useRef<string | null>(null);
  const prevOrderRef = useRef<string[]>([]);
  const prevHashesRef = useRef<Map<string, string>>(new Map());
  const appliedAnchorKeyRef = useRef<string | null>(null);

  // Measure pane slot in wide layout; compact spans full `pageArea` (`frame = null`).
  useEffect(() => {
    if (compact) {
      setWideFrame(null);
      return undefined;
    }
    const el = viewportRef.current;
    if (!el) {
      return undefined;
    }

    const update = () => {
      const next = measureFrame(el);
      setWideFrame((prev) => (framesEqual(prev, next) ? prev : next));
    };

    return observePaneGeometry(el, update);
  }, [compact, viewportRef]);

  const rows = useMemo(() => {
    void locale;
    return projectStreamRows({
      leadingMessage,
      items,
      dayLabels,
      authorContinuations,
      agentsById,
      agentsByName,
      humansByName,
      channelsByName,
      conversationRefsById,
      taskRefsByNumber: resolvedTaskRefsByNumber,
      locatorsByHref,
      replyCountsByRoot,
      replySummariesByRoot,
      threadUnreadByRoot,
      replyPreviewsByRoot,
      viewer,
      userResolver,
      alignOwnRight: layoutMode === "user-right",
      canParticipate,
      canMutateLinkedTask,
    });
  }, [
    leadingMessage,
    items,
    dayLabels,
    authorContinuations,
    agentsById,
    agentsByName,
    humansByName,
    channelsByName,
    conversationRefsById,
    resolvedTaskRefsByNumber,
    locatorsByHref,
    replyCountsByRoot,
    replySummariesByRoot,
    threadUnreadByRoot,
    replyPreviewsByRoot,
    viewer,
    userResolver,
    layoutMode,
    canParticipate,
    canMutateLinkedTask,
    locale,
  ]);

  // Map messageId -> CachedMessage for event handling without duplicating payloads.
  const messagesById = useMemo(() => {
    const map = new Map<string, CachedMessage>();
    if (leadingMessage) {
      map.set(leadingMessage.id, leadingMessage);
    }
    for (const item of items) {
      if (item.kind === "message") {
        map.set(item.message.id, item.message);
      }
    }
    return map;
  }, [leadingMessage, items]);

  const rowIdsRef = useRef<Set<string>>(new Set());
  rowIdsRef.current = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);

  useImperativeHandle(
    controlRef,
    () => ({
      scrollToBottom: () => {
        setPendingScroll({ kind: "bottom", animated: true });
      },
      scrollToKey: (key: string, align: "start" | "center") => {
        if (!rowIdsRef.current.has(key)) {
          return false;
        }
        setPendingScroll({
          kind: "row",
          id: key,
          align,
          flash: flashedMessageId === key,
        });
        return true;
      },
    }),
    [flashedMessageId],
  );

  const visible = surfaceActive && pageLive && !covered && (compact || wideFrame !== null);
  const underlay = compact && surfaceActive && pageUnder && !pageLive && !covered;

  // Push incremental sync patch to native.
  useEffect(() => {
    void appearance.theme;
    void locale;
    if (prevKeyRef.current !== null && prevKeyRef.current !== streamKey) {
      void stream.remove(prevKeyRef.current);
      prevOrderRef.current = [];
      prevHashesRef.current = new Map();
      appliedAnchorKeyRef.current = null;
    }
    prevKeyRef.current = streamKey;

    const diff = diffStreamRows(prevOrderRef.current, prevHashesRef.current, rows);
    const nextHashes = new Map<string, string>();
    for (const row of rows) {
      nextHashes.set(row.id, row.rowHash ?? `${row.kind}:${row.id}:${row.label ?? ""}`);
    }
    prevOrderRef.current = diff.order;
    prevHashesRef.current = nextHashes;

    let scrollCommand = pendingScroll ?? undefined;
    if (!scrollCommand && appliedAnchorKeyRef.current !== streamKey && rows.length > 0) {
      appliedAnchorKeyRef.current = streamKey;
      if (initialAnchor?.kind === "key" && rowIdsRef.current.has(initialAnchor.key)) {
        scrollCommand = {
          kind: "row",
          id: initialAnchor.key,
          align: initialAnchor.align,
          animated: false,
          flash: flashedMessageId === initialAnchor.key,
        };
      }
    }

    revisionRef.current += 1;
    const palette = sampleStreamPalette(isDarkTheme());
    const patch: MessageStreamSync = {
      key: streamKey,
      revision: revisionRef.current,
      frame: compact ? null : wideFrame,
      visible,
      underlay,
      restAt: leadingMessage ? "top" : "bottom",
      palette,
      order: diff.hasChanges ? diff.order : undefined,
      upserts: diff.upserts.length > 0 ? diff.upserts : undefined,
      removes: diff.removes.length > 0 ? diff.removes : undefined,
      scroll: scrollCommand,
      edges: {
        hasMoreBefore,
        loadingBefore: isFetchingEarlier,
        hasMoreAfter,
        loadingAfter: isFetchingLater,
        isAtTail,
        hasNewerLiveGap,
        jumpToLatestLabel:
          !isAtTail || hasNewerLiveGap
            ? t("conversationShell.jumpToLatest")
            : t("conversationShell.scrollToBottom"),
      },
      selection: {
        active: actions.selection.active,
        selectedIds: actions.selection.active
          ? actions.selection.selectedSorted().map((m) => m.id)
          : [],
      },
      loading: isLoading,
      empty:
        !isLoading && rows.length === 0
          ? { title: emptyTitle, description: emptyDescription }
          : undefined,
    };

    void stream.sync(patch);
    if (pendingScroll) {
      setPendingScroll(null);
    }
  }, [
    stream,
    streamKey,
    compact,
    wideFrame,
    visible,
    underlay,
    leadingMessage,
    rows,
    pendingScroll,
    hasMoreBefore,
    isFetchingEarlier,
    hasMoreAfter,
    isFetchingLater,
    isAtTail,
    hasNewerLiveGap,
    actions.selection,
    isLoading,
    emptyTitle,
    emptyDescription,
    initialAnchor,
    flashedMessageId,
    appearance.theme,
    locale,
  ]);

  // Clean up native stream on unmount.
  useEffect(() => {
    return () => {
      if (prevKeyRef.current) {
        void stream.remove(prevKeyRef.current);
      }
    };
  }, [stream]);

  // Show native system context menu for a long-pressed message (reusing `menuSections`).
  const openMessageMenu = useCallback(
    async (messageId: string, x: number, y: number) => {
      const msg = messagesById.get(messageId);
      if (!msg || !isCommittedMessage(msg)) {
        return;
      }
      const nativeMenu = getPlatform().contextMenu;
      if (!nativeMenu) {
        return;
      }
      const rowActions = actions.rowActionProps(msg);
      const sections = menuSections({
        replyInThread: onOpenThread && !leadingMessage ? () => onOpenThread(msg.id) : undefined,
        selectText:
          msg.content.trim() && stream.presentTextSelection
            ? () => {
                void stream.presentTextSelection?.({
                  text: msg.content,
                  title: t("messages.selectText"),
                  closeLabel: t("common.close"),
                });
              }
            : undefined,
        saved: rowActions.saved,
        onCopyMarkdown: msg.content.trim()
          ? () => {
              void rowActions.onCopyMarkdown(msg);
            }
          : undefined,
        onToggleSave: rowActions.onSave ? () => rowActions.onSave?.(msg) : undefined,
        onShare: () => rowActions.onShare(msg),
      });

      const reactions = canReact
        ? QUICK_REACTIONS.slice(0, 4).map((emoji) => ({
            emoji,
            label: t("messages.reactWith", { emoji }),
          }))
        : [];
      if (reactions.length === 0 && sections.length === 0) {
        return;
      }

      const choice = await nativeMenu.show({
        point: { x, y },
        reactions,
        sections: sections.map((section) =>
          section.map(({ id, label, Icon }) => ({ id, label, icon: iconMarkup(Icon) })),
        ),
      });
      if (!choice) {
        return;
      }
      if (choice.kind === "react") {
        const existing = msg.reactions?.find((r) => r.emoji === choice.emoji);
        toggleReaction.mutate({
          target: {
            channelId: msg.conversation_id,
            messageId: msg.id,
            threadRootId: msg.thread_root_id,
          },
          emoji: choice.emoji,
          remove: existing?.viewer_reacted ?? false,
        });
        return;
      }
      sections
        .flat()
        .find((action) => action.id === choice.id)
        ?.run();
    },
    [messagesById, actions, onOpenThread, leadingMessage, stream, canReact, toggleReaction],
  );

  // Route events coming back from native UICollectionView.
  const handleEvent = useCallback(
    async (event: MessageStreamEvent) => {
      if (event.key !== streamKey) {
        return;
      }
      switch (event.kind) {
        case "reachTop":
          onLoadEarlier();
          break;
        case "reachBottom":
          onLoadLater();
          break;
        case "atBottomChange":
          onAtBottomChange(event.atBottom);
          break;
        case "topRowChange":
          onTopItemChange(event.rowId);
          break;
        case "jumpToLatest":
          if ((!isAtTail || hasNewerLiveGap) && onResetToLatest) {
            onResetToLatest();
          } else {
            setPendingScroll({ kind: "bottom", animated: true });
          }
          break;
        case "longPress":
          void openMessageMenu(event.messageId, event.x, event.y);
          break;
        case "tapAuthorName":
          requestMentionInComposer(streamKey, event.handle);
          break;
        case "tapAuthorAvatar":
          if (event.authorKind === "agent") {
            openAgentPanel(event.id);
          } else {
            openHumanPanel(event.id);
          }
          break;
        case "tapRef":
          switch (event.refKind) {
            case "mention": {
              const agent = agentsByName.get(event.id);
              if (agent) {
                openAgentPanel(agent.id);
              } else {
                const human = humansByName.get(event.id);
                if (human) {
                  openHumanPanel(human.id);
                }
              }
              break;
            }
            case "channel":
              onOpenChannelRef?.(event.id);
              break;
            case "conv":
              onOpenConversationRef?.(event.id);
              break;
            case "task":
              onOpenTask?.(event.id);
              break;
            case "locator": {
              const resolved = resolvedLocators.get(event.id);
              if (resolved) {
                go(buildLocatorTargetUrl(resolved.target));
              }
              break;
            }
            case "url":
              void getPlatform().files.openExternal(event.id);
              break;
            default:
              break;
          }
          break;
        case "tapAttachment": {
          const msg = messagesById.get(event.messageId);
          const att = msg?.attachments?.find((a) => a.id === event.attachmentId);
          if (!att) {
            return;
          }
          const mime = (att.content_type ?? "").toLowerCase();
          const lower = att.filename.toLowerCase();
          const files = getPlatform().files;
          if (mime.startsWith("image/") && files.previewPngExport) {
            void files.previewPngExport({
              image: { attachmentId: att.id },
              title: att.filename,
              shareLabel: t("messages.share"),
              closeLabel: t("common.close"),
            });
          } else if (
            (mime === "text/html" || lower.endsWith(".html") || lower.endsWith(".htm")) &&
            files.previewHtmlAttachment
          ) {
            try {
              const downloaded = await fetchBackendBytes(apiPaths.attachment(att.id));
              const rawHtml = new TextDecoder("utf-8").decode(downloaded.bytes);
              await files.previewHtmlAttachment({
                attachmentId: att.id,
                html: htmlPreviewSrcDoc(rawHtml),
                title: att.filename,
                closeLabel: t("common.close"),
                shareLabel: t("messages.share"),
              });
            } catch {
              toast.error(t("common.copyFailed"));
            }
          } else {
            onOpenAttachment?.(att);
          }
          break;
        }
        case "tapReaction": {
          const msg = messagesById.get(event.messageId);
          if (!msg || !isCommittedMessage(msg) || !canReact) {
            return;
          }
          const existing = msg.reactions?.find((r) => r.emoji === event.emoji);
          toggleReaction.mutate({
            target: {
              channelId: msg.conversation_id,
              messageId: msg.id,
              threadRootId: msg.thread_root_id,
            },
            emoji: event.emoji,
            remove: existing?.viewer_reacted ?? false,
          });
          break;
        }
        case "tapLinkedTask":
          onOpenTask?.(event.taskId);
          break;
        case "tapLinkedTaskStatus":
          if (canMutateLinkedTask) {
            updateTaskStatus.mutate({ taskId: event.taskId, status: event.status as TaskStatus });
          }
          break;
        case "tapOption": {
          try {
            await api<MessageAnswerAck>(apiPaths.messageAnswer(event.messageId), {
              method: "POST",
              body: JSON.stringify({ option_ids: [event.optionId] }),
            });
            invalidateMessageRowInActiveProjections(qc, {
              channelId,
              messageId: event.messageId,
            });
          } catch {
            toast.error(t("messages.couldntAnswer"));
          }
          break;
        }
        case "submitOptions": {
          try {
            const payload: { option_ids?: string[]; other?: string } = {};
            if (event.optionIds.length > 0) {
              payload.option_ids = event.optionIds;
            }
            if (event.other && event.other.trim().length > 0) {
              payload.other = event.other.trim();
            }
            await api<MessageAnswerAck>(apiPaths.messageAnswer(event.messageId), {
              method: "POST",
              body: JSON.stringify(payload),
            });
            invalidateMessageRowInActiveProjections(qc, {
              channelId,
              messageId: event.messageId,
            });
          } catch {
            toast.error(t("messages.couldntAnswer"));
          }
          break;
        }
        case "withdrawAnswer": {
          try {
            await api<MessageAnswerWithdrawAck>(apiPaths.messageAnswer(event.messageId), {
              method: "DELETE",
            });
            invalidateMessageRowInActiveProjections(qc, {
              channelId,
              messageId: event.messageId,
            });
          } catch {
            toast.error(t("messages.couldntWithdrawAnswer"));
          }
          break;
        }
        case "tapThreadSummary":
          onOpenThread?.(event.rootMessageId, event.jumpToMessageId);
          break;
        case "tapLocateMessage":
          onLocateMessage(event.messageId);
          break;
        case "toggleSelect": {
          const msg = messagesById.get(event.messageId);
          if (msg && isCommittedMessage(msg)) {
            actions.selection.toggle(msg);
          }
          break;
        }
        case "copyCode":
          try {
            await navigator.clipboard.writeText(event.text);
            toast.success(t("messages.copied"));
          } catch {
            toast.error(t("common.copyFailed"));
          }
          break;
        default:
          break;
      }
    },
    [
      streamKey,
      channelId,
      onLoadEarlier,
      onLoadLater,
      onAtBottomChange,
      onTopItemChange,
      isAtTail,
      hasNewerLiveGap,
      onResetToLatest,
      openMessageMenu,
      canMutateLinkedTask,
      updateTaskStatus,
      openAgentPanel,
      openHumanPanel,
      go,
      resolvedLocators,
      agentsByName,
      humansByName,
      onOpenChannelRef,
      onOpenConversationRef,
      onOpenTask,
      messagesById,
      onOpenAttachment,
      canReact,
      toggleReaction,
      qc,
      onOpenThread,
      onLocateMessage,
      actions.selection,
    ],
  );

  const handlerRef = useRef(handleEvent);
  handlerRef.current = handleEvent;

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;
    void stream
      .subscribe((event) => {
        void handlerRef.current(event);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unsub = fn;
        }
      });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [stream]);

  // Native UICollectionView overlays this measured slot; keep the Web slot empty.
  return <div aria-hidden data-native-message-stream={streamKey} className="h-full w-full" />;
}
