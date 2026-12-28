import { useCallback, useMemo, useRef, useState } from "react";
import { paneChrome } from "@/components/layout/pane-chrome";
import {
  ArrowUpRightIcon,
  BellIcon,
  BellOffIcon,
  CloseIcon,
  SearchIcon,
  ThreadIcon,
} from "@/icons";
import type { ChannelHeaderAction } from "@silverhand/client";
import { useCompactLayout } from "@/navigation/layout";
import { getPlatform } from "@/platform";
import { NativeChannelHeader } from "@/components/layout/native-channel-header";
import { useSearchHotkey } from "@/features/search/use-search-hotkey";
import type { SearchScope } from "@/features/search/search-scope";
import { Composer } from "@/features/messages/components/composer";
import { threadDraftKey } from "@/features/messages/composer-draft-cache";
import { SelectionQuoteToolbar } from "@/features/messages/components/selection-quote-toolbar";
import { ChannelJoinBar } from "@/features/messages/components/channel-join-bar";
import { MessageRowsSkeleton } from "@/features/conversation-shell/components/conversation-view-skeleton";
import {
  SidePanelHeader,
  SidePanelHeaderTitle,
  usePaneMovable,
} from "@/components/layout/side-panel-header";
import { ArrowLeftIcon, ArrowRightIcon } from "@/icons";
import { iconMarkup, type PageBarDeclaration } from "@/components/layout/native-page-bar";
import { useMessageRenderContext } from "@/features/messages/hooks/use-message-render-context";
import { threadClusterShowsLoader, threadReplyRows } from "../model/thread-mark-read";
import { useThreadMarkRead } from "../use-thread-mark-read";
import { MessageList } from "./channel-view/message-list";
import { ChatWallpaperLayer } from "@/features/appearance/chat-wallpaper-layer";
import type { WorkspaceChannelReference } from "@/features/messages/components/conversation-ref";
import { type JumpPhase, threadLocateAllowed } from "@/features/channels/message-jump-phase";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { TaskRefContextProvider } from "@/features/tasks/components/task-ref-context";
import { ArtifactRefContextProvider } from "@/features/artifacts/components/artifact-ref-context";
import {
  useFollowThread,
  useThreadCluster,
  useThreadFollowers,
  useThreadRoot,
  useUnfollowThread,
} from "@/features/channels/hooks";
import type { AttachmentSnapshot, DirectPairCounterpart } from "@silverhand/shared";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { useAgents } from "@/features/agents/hooks/hooks";
import { presentCounterpart } from "@/features/direct-pairs/counterpart-presentation";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useJoinChannel } from "@/features/workspaces/hooks";
import type { ChannelGate } from "@/features/channels/membership";
import { t, useLocale } from "@/lib/i18n";

interface ThreadPanelProps {
  /** Parent channel conversation. Replies live in this conversation with
   *  `thread_root_id = rootMessageId`; the panel reads/sends against it. */
  channelId: string;
  /** The parent conversation's workspace, or null for a `direct_pair` (no
   *  workspace coordinate). A pair's reply cluster resolves through the backend's
   *  `getChannelLike` just like a channel's — it spans every top-level placement,
   *  gated only by `canViewConversation` (#task:2096) — so this pane DOES mount for
   *  a pair. Null degrades only the workspace-scoped facets (`@`/`#` directory,
   *  channel-ref nav), exactly as the primary `ChannelView` handles its own
   *  nullable `conversation.workspace_id`. */
  workspaceId: string | null;
  /** The composer's candidate directory for this thread, projected by the pane
   *  owner (App) from the PARENT conversation via `inheritedComposerDirectory` — a
   *  thread has no placement of its own, so it inherits the parent's arm
   *  (#task:2147). Threaded down whole; never re-derived here from `workspaceId`,
   *  the route, or a lone boolean. A null parent (cold deep link before the parent
   *  resolves) arrives as the `withheld` arm, so the thread composer withholds both
   *  pickers rather than assuming a channel. */
  directory: ComposerDirectory;
  /** The root (main-line) message whose thread this panel shows. */
  rootMessageId: string;
  /** Parent conversation title, shown in the header subtitle. */
  parentTitle?: string | null;
  /** The parent DM's counterpart, so a shared screenshot wears its face. */
  parentCounterpart?: DirectPairCounterpart | null;
  /** Parent channel closed → composer disabled. */
  closed?: boolean;
  archived?: boolean;
  /** The parent conversation's affordance gate, resolved by App from the SAME
   *  authority `ChannelView` uses (`useChannelMembership`) and passed in
   *  ALREADY DERIVED — a thread shares its parent's gate, and re-deriving it
   *  here from a collapsed state is how the two panes would drift. For a
   *  channel: `member` participates fully; `nonmember` reads the thread with
   *  Join in place of the composer and every member affordance hidden;
   *  `unknown` (still resolving) is NEUTRAL — neither composer nor Join — so we
   *  never flash a Join we might revoke. For a `direct_pair` it is
   *  `directPairGate`, whose read-only arm withdraws replies without
   *  withdrawing mark-read. Required (no default) so a caller can't silently
   *  fail open. */
  gate: ChannelGate;
  onClose: () => void;
  /** Step back to the conversation's thread list. */
  onBack?: () => void;
  onOpenAttachment: (attachment: AttachmentSnapshot) => void;
  onExpandAttachment?: (attachment: AttachmentSnapshot) => void;
  onOpenArtifact?: (artifact: { id: string; title: string }) => void;
  /** "View in channel": close this panel and scroll-locate + flash the
   *  root message in the main channel stream. Wired by App to
   *  `requestJump` + `closeThread`. Omitted = button hidden. */
  onViewInChannel?: () => void;
  /** Inline-ref resolution + navigation, threaded from App so a thread
   *  reply resolves `#conv:` / `#<channel>` / `#task:` sigils identically
   *  to the channel pane (#task:1052). Same handlers App passes to
   *  `ChannelView`. */
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  onOpenConversationRef?: (id: string) => void;
  /** `(workspaceId, channelId)` — App-level handler; the panel pre-binds
   *  it to this thread's workspace before handing it to the renderer. */
  onOpenChannelRef?: (workspaceId: string, channelId: string) => void;
  /** `(taskId)` — App-level handler; wrapped into a
   *  `TaskRefContextProvider` scoped to this thread's parent channel so inline
   *  `#task:<n>` chips resolve against its board, then hand up the resolved id
   *  (which is scope-free) to open the detail modal. */
  onOpenTask?: (taskId: string) => void;
  /** A reply inside this cluster to scroll-locate + flash. Set by App when
   *  a jump (task/saved/search/notification) targets a message whose
   *  `thread_root_id === rootMessageId`. App gates this to this cluster, so
   *  the panel just locates. Null = no pending jump. */
  jumpMessageId?: string | null;
  /** The jump's `primeAround` lifecycle PHASE for a first-unread jump into
   *  THIS thread (#task:1317), or null when no jump is active. The single
   *  source of truth from which this pane projects three independent signals: the
   *  shared phase projections `clusterWindowLocked` (→ holds the
   *  cluster query disabled so a latest fetch can't clobber the around-window,
   *  through `committed` until `clearJump`) and `threadLocateAllowed` (→ poll only
   *  once `committed`/`settled`, never against a still-priming/stale window), plus
   *  the loader `threadClusterShowsLoader` (→ cover only while `priming`). */
  jumpPhase?: JumpPhase | null;
  /** Called once the jump completes (flashed) or is given up (target not in
   *  the loaded window). App clears the jump target on this. */
  onJumped?: () => void;
  /** Jumps to an off-window reply inside this thread. */
  onJumpToMessage?: (params: MessageJumpTarget) => void;
  /** Opens unified search pre-scoped to this thread. */
  onOpenSearch?: (scope: SearchScope) => void;
}

/**
 * Right-pane view of one thread: the root message plus its replies, read
 * from `GET /api/channels/:id/messages?thread_root_id=` (cut3-4) and
 * appended to via the channel send route with `reply_to_message_id`
 * (cut3-5). A thread is NOT a separate conversation — it is a reply cluster
 * sharing the parent channel's context — so this panel deliberately does
 * not reuse the conversation-bound `ChannelView`; it renders the thread
 * with the same `MessageItem` / `groupMessages` primitives and a
 * reply-targeted Composer.
 *
 * Render context (lookup maps + sigil resolution) comes from the shared
 * `useMessageRenderContext` hook — the SAME source `ChannelView`'s
 * `MessageList` consumes — so an inline `@mention` / `#<channel>` /
 * `#conv:` / `#task:` resolves identically in both panes (#task:1052).
 */
export function ThreadPanel({
  channelId,
  workspaceId,
  directory,
  rootMessageId,
  parentTitle,
  parentCounterpart = null,
  closed = false,
  archived = false,
  gate,
  onClose,
  onBack,
  onViewInChannel,
  onOpenAttachment,
  onExpandAttachment,
  onOpenArtifact,
  conversationRefsById,
  onOpenConversationRef,
  onOpenChannelRef,
  onOpenTask,
  jumpMessageId,
  jumpPhase = null,
  onJumped,
  onJumpToMessage,
  onOpenSearch,
}: ThreadPanelProps): JSX.Element {
  // `canParticipate` (member effects: follow / react / save / attachment export
  // + the mark-read effect below) rides the gate's member-effect axis; the
  // composer / Join slot uses the full gate so `unknown` shows NEITHER.
  const canParticipate = gate.allowMemberEffects;
  const rootCtx = useThreadRoot(channelId, rootMessageId);
  const cluster = useThreadCluster(channelId, rootMessageId, { jumpPhase });
  const messages = cluster.data;
  // A cluster can be mid-history after an around-reply jump, so the list's
  // back-to-bottom resets to the true tail rather than the window's end.
  const { isAtTail, hasNewerLiveGap, resetToLatest, windowRows, windowAtPageLimit, trimWindow } =
    cluster;

  // Human follower state for this cluster (item 4 + 5). `viewer_following`
  // drives the header toggle / context-menu unfollow; `follower_agent_ids`
  // restricts the (channel-scoped) activity bubble to this thread's agents.
  // Thread follow is a member surface: a non-member's fetch is
  // disabled (null root), and the activity bubble then stays empty-allow-listed.
  const followers = useThreadFollowers(channelId, canParticipate ? rootMessageId : null);
  const viewerFollowing = followers.data?.viewer_following ?? false;
  // Until we have an authoritative follower snapshot, restrict the
  // (channel-scoped) activity bubble to an EMPTY allow-list so it shows
  // nothing — never fall back to unrestricted, which would leak main-line /
  // other-cluster agents into this thread. Showing full activity under
  // unknown state is wrong info, not a graceful fallback. `useThreadFollowers`
  // keeps this snapshot fresh against the thread message stream (auto-follow
  // side effects).
  const followerAgentIds = followers.data?.follower_agent_ids ?? [];
  const followThread = useFollowThread(channelId, rootMessageId);
  const unfollowThread = useUnfollowThread(channelId, rootMessageId);
  const followPending = followThread.isPending || unfollowThread.isPending;
  // Join the PARENT channel (the Composer-slot affordance for a non-member
  // browsing this public channel's thread).
  const joinChannel = useJoinChannel(workspaceId);
  const toggleFollow = (): void => {
    if (followPending) return;
    if (viewerFollowing) unfollowThread.mutate();
    else followThread.mutate();
  };

  const { liveChannels, archivedChannels } = useMessageRenderContext(
    workspaceId,
    channelId,
    canParticipate,
  );
  // The directory avatar batch for inline `@handle` pills; bylines resolve
  // from each row's own author inside the list.
  const { data: agents = [] } = useAgents();
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);

  // The join bar names the parent channel; fall back to the `parentTitle` prop
  // while the channel list resolves.
  const parentChannelTitle = useMemo(() => {
    const c =
      liveChannels.find((x) => x.id === channelId) ??
      archivedChannels.find((x) => x.id === channelId);
    return c ? c.title : (parentTitle ?? null);
  }, [liveChannels, archivedChannels, channelId, parentTitle]);

  // A DM has no channel row; its title is the counterpart's name.
  const exportTitle =
    parentChannelTitle ?? (parentCounterpart ? presentCounterpart(parentCounterpart).label : null);
  const exportHeader = useMemo(
    () => (exportTitle ? { title: exportTitle, counterpart: parentCounterpart } : null),
    [exportTitle, parentCounterpart],
  );

  // Pre-bind the App handlers to this thread's workspace, mirroring
  // `ChannelView` exactly so the renderer receives the same shapes.
  const handleOpenChannelRef = useCallback(
    (resolvedChannelId: string) => {
      // A `#`-channel ref only resolves inside a workspace; a workspace-less pair
      // renders `#name` refs as inert text (no namespace), so there is nothing to
      // navigate to. Mirrors `ChannelView`'s own null-workspace guard.
      if (workspaceId === null) return;
      onOpenChannelRef?.(workspaceId, resolvedChannelId);
    },
    [onOpenChannelRef, workspaceId],
  );
  const taskRefContext = useMemo(
    // The thread's conversation for by-number resolution is its parent channel
    // — a thread shares the channel's board (its own conversation IS the
    // channel; the reply cluster is `thread_root_id`). `workspaceId` is the
    // cache-scope coord, so the thread and its channel share one by-number cell.
    () => ({ conversationId: channelId, workspaceId, onOpenTask }),
    [channelId, workspaceId, onOpenTask],
  );
  const artifactRefContext = useMemo(
    () => ({ conversationId: channelId, onOpenArtifact }),
    [channelId, onOpenArtifact],
  );

  // The root opens the list (`leadingMessage`), so it is dropped from the
  // replies: it is in the cluster window whenever the window reaches the
  // thread's start. `threadReplyRows` is the single authority for "which window
  // rows are replies"; the read cursor derives from the same predicate.
  const replyMessages = useMemo(
    () => threadReplyRows(messages, rootMessageId),
    [messages, rootMessageId],
  );

  // Authoritative full reply count from the cut3-6 sidecar (kept live by
  // useThreadRoot) — NOT a count of currently-loaded rows, which would be
  // wrong for a paginated long thread.
  const replyCount = rootCtx.replyCount;

  const { hasPreviousPage, isFetchingPreviousPage, fetchPreviousPage } = cluster;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = cluster;
  const loadEarlier = useCallback(() => {
    if (!hasPreviousPage || isFetchingPreviousPage) return;
    void fetchPreviousPage({ cancelRefetch: false });
  }, [fetchPreviousPage, hasPreviousPage, isFetchingPreviousPage]);
  const loadLater = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const listRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const getViewport = useCallback(
    () => listRef.current?.querySelector<HTMLElement>("[data-message-scroller]") ?? null,
    [],
  );

  const findRootRef = useRef<HTMLElement>(null);
  const findAvailable = !!onOpenSearch && canParticipate;
  const locateOffWindow = useCallback(
    (messageId: string) => {
      if (messageId === rootMessageId) {
        listRef.current
          ?.querySelector(`[id="msg-${messageId}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      if (replyMessages.some((m) => m.id === messageId)) {
        return;
      }
      onJumpToMessage?.({
        workspaceId: workspaceId ?? undefined,
        channelId,
        threadRootId: rootMessageId,
        messageId,
      });
    },
    [replyMessages, onJumpToMessage, workspaceId, channelId, rootMessageId],
  );
  const openThreadSearch = useCallback(() => {
    onOpenSearch?.({
      conversationId: channelId,
      threadRootId: rootMessageId,
      label: parentTitle ? `${t("search.thread")}: ${parentTitle}` : t("search.thread"),
      kind: "thread",
      workspaceId: workspaceId ?? undefined,
    });
  }, [onOpenSearch, channelId, rootMessageId, parentTitle, workspaceId]);
  // ⌘F opens thread-scoped search when focus is inside this panel.
  useSearchHotkey({
    rootRef: findRootRef,
    enabled: findAvailable,
    isPrimary: false,
    onOpen: openThreadSearch,
  });

  useThreadMarkRead({
    channelId,
    rootMessageId,
    jumpMessageId: jumpMessageId ?? null,
    canParticipate,
    cluster,
    messages,
    isAtTail,
    getViewport,
    scrollTrigger: atBottom,
  });

  const following = followers.data && canParticipate ? viewerFollowing : null;
  const compact = useCompactLayout();
  const wideNativeHeader = !compact && getPlatform().channelHeader !== undefined;
  const locale = useLocale();
  const wideHeaderActions = useMemo<ChannelHeaderAction[]>(() => {
    void locale;
    const list: ChannelHeaderAction[] = [];
    if (findAvailable) {
      list.push({
        id: "find",
        label: t("conversationShell.searchThisThread"),
        icon: iconMarkup(SearchIcon),
      });
    }
    if (following !== null) {
      list.push({
        id: "follow",
        label: following
          ? t("conversationShell.unfollowThread")
          : t("conversationShell.followThread"),
        icon: iconMarkup(following ? BellOffIcon : BellIcon),
        selected: following,
        disabled: followPending,
      });
    }
    if (onViewInChannel) {
      list.push({
        id: "view",
        label: t("conversationShell.viewInChannel2"),
        icon: iconMarkup(ArrowUpRightIcon),
      });
    }
    list.push({
      id: "close",
      label: t("common.close"),
      icon: iconMarkup(CloseIcon),
    });
    return list;
  }, [locale, findAvailable, following, followPending, onViewInChannel]);
  const nativeBar = useMemo<PageBarDeclaration>(() => {
    const actions = [
      findAvailable
        ? {
            id: "find",
            label: t("conversationShell.searchThisThread"),
            icon: iconMarkup(SearchIcon),
          }
        : null,
      following !== null
        ? {
            id: "follow",
            label: following
              ? t("conversationShell.unfollowThread")
              : t("conversationShell.followThread"),
            icon: iconMarkup(following ? BellOffIcon : BellIcon),
            selected: following,
          }
        : null,
      onViewInChannel
        ? {
            id: "view",
            label: t("conversationShell.viewInChannel2"),
            icon: iconMarkup(ArrowUpRightIcon),
          }
        : null,
    ].filter((action) => action !== null);

    return {
      title: parentTitle || t("conversationShell.thread"),
      subtitle: t("conversationShell.threadReplies", { count: replyCount }),
      titleAction: null,
      actions: actions.length > 0 ? [actions] : [],
      tabs: null,
      addTabs: null,
    };
  }, [locale, findAvailable, following, onViewInChannel, parentTitle, replyCount]);

  const movable = usePaneMovable();
  const wideTitleMenu = useMemo(() => {
    void locale;
    if (!wideNativeHeader || !movable) {
      return undefined;
    }
    const items = [];
    if (movable.moveLeft) {
      items.push({
        id: "move-left",
        label: t("conversationShell.movePaneLeft"),
        icon: iconMarkup(ArrowLeftIcon),
      });
    }
    if (movable.moveRight) {
      items.push({
        id: "move-right",
        label: t("conversationShell.movePaneRight"),
        icon: iconMarkup(ArrowRightIcon),
      });
    }
    return items.length > 0 ? items : undefined;
  }, [locale, wideNativeHeader, movable]);

  return (
    <TaskRefContextProvider value={taskRefContext}>
      <ArtifactRefContextProvider value={artifactRefContext}>
        <aside
          ref={findRootRef}
          data-panel="side"
          data-pane="thread"
          className="relative flex h-full min-h-0 w-full flex-col overflow-hidden"
          style={paneChrome}
        >
          {wideNativeHeader ? (
            <NativeChannelHeader
              headerKey={`thread:${rootMessageId}`}
              backLabel={onBack ? t("common.back") : undefined}
              identity={{ kind: "glyph", icon: iconMarkup(ThreadIcon) }}
              title={t("conversationShell.thread")}
              subtitle={t("conversationShell.threadReplies", { count: replyCount })}
              titleMenu={wideTitleMenu}
              actions={wideHeaderActions}
              onEvent={(event) => {
                if (event.kind === "back") {
                  onBack?.();
                } else if (event.kind === "titleMenu") {
                  if (event.id === "move-left") {
                    movable?.moveLeft?.();
                  } else if (event.id === "move-right") {
                    movable?.moveRight?.();
                  }
                } else if (event.kind === "action") {
                  if (event.id === "find") {
                    openThreadSearch();
                  } else if (event.id === "follow") {
                    toggleFollow();
                  } else if (event.id === "view") {
                    onViewInChannel?.();
                  } else if (event.id === "close") {
                    onClose();
                  }
                }
              }}
            />
          ) : (
            <SidePanelHeader
              onClose={onClose}
              onBack={onBack}
              nativeBar={nativeBar}
              nativeHandlers={{
                action: ({ id }) => {
                  if (id === "find") {
                    openThreadSearch();
                  } else if (id === "follow") {
                    toggleFollow();
                  } else if (id === "view") {
                    onViewInChannel?.();
                  }
                },
              }}
              actions={
                <>
                  {findAvailable ? (
                    <button
                      type="button"
                      data-sticker
                      data-sticker-size="md"
                      data-sticker-tone="neutral"
                      onClick={openThreadSearch}
                      aria-label={t("conversationShell.searchThisThread")}
                      title={t("conversationShell.searchThisThread")}
                      className="flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                    >
                      <SearchIcon className="size-3.5" />
                    </button>
                  ) : null}
                  {followers.data && canParticipate ? (
                    <button
                      type="button"
                      data-sticker
                      data-sticker-size="md"
                      data-sticker-tone="neutral"
                      aria-label={
                        viewerFollowing
                          ? t("conversationShell.unfollowThread")
                          : t("conversationShell.followThread")
                      }
                      aria-pressed={viewerFollowing}
                      title={
                        viewerFollowing
                          ? t("conversationShell.unfollowThread")
                          : t("conversationShell.followThread")
                      }
                      onClick={toggleFollow}
                      disabled={followPending}
                      className={
                        "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) hover:bg-bg-hover disabled:opacity-50 " +
                        (viewerFollowing
                          ? "text-text-primary hover:text-text-primary"
                          : "text-text-secondary hover:text-text-primary")
                      }
                    >
                      {viewerFollowing ? (
                        <BellOffIcon className="size-3.5" />
                      ) : (
                        <BellIcon className="size-3.5" />
                      )}
                    </button>
                  ) : null}
                  {onViewInChannel ? (
                    <button
                      type="button"
                      data-sticker
                      data-sticker-size="md"
                      data-sticker-tone="neutral"
                      aria-label={t("conversationShell.viewInChannel2")}
                      title={t("conversationShell.viewInChannel2")}
                      onClick={onViewInChannel}
                      className="flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                    >
                      <ArrowUpRightIcon className="size-3.5" />
                    </button>
                  ) : null}
                </>
              }
            >
              <SidePanelHeaderTitle
                icon={<ThreadIcon className="size-3.5 shrink-0 text-text-muted" />}
                title={t("conversationShell.thread")}
                subtitle={t("conversationShell.threadReplies", { count: replyCount })}
              />
            </SidePanelHeader>
          )}

          <div data-chat-wallpaper-host className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <ChatWallpaperLayer />
            {rootCtx.isError ? (
              // Root unavailable (404 / legacy thread target / fetch failure).
              // Distinct from "no replies yet" — the thread can't be shown at
              // all, and replying would have no valid target.
              <div className="relative z-1 flex flex-1 items-center justify-center px-4 text-center text-xs text-text-muted">
                {t("conversationShell.thisMessageCantBe")}
              </div>
            ) : rootCtx.isLoading && !rootCtx.root ? (
              // Root still loading: the shared message skeleton under the thread
              // header, matching every other conversation-loading surface.
              <div className="relative z-1 flex min-h-0 flex-1 flex-col">
                <MessageRowsSkeleton />
              </div>
            ) : (
              <div ref={listRef} className="relative z-1 flex min-h-0 flex-1 flex-col">
                <MessageList
                  key={rootMessageId}
                  channelId={channelId}
                  workspaceId={workspaceId}
                  streamKey={threadDraftKey(channelId, rootMessageId)}
                  onLocateOffWindow={locateOffWindow}
                  messages={replyMessages}
                  leadingMessage={rootCtx.root ?? null}
                  emptyState={
                    <div className="flex flex-1 items-center justify-center px-4 py-6 text-center text-xs text-text-muted">
                      {t("conversationShell.noRepliesYet")}
                    </div>
                  }
                  isLoading={threadClusterShowsLoader({ isLoading: cluster.isLoading, jumpPhase })}
                  hasMoreBefore={!!hasPreviousPage}
                  isFetchingEarlier={isFetchingPreviousPage}
                  onLoadEarlier={loadEarlier}
                  hasMoreAfter={!!hasNextPage}
                  isFetchingLater={isFetchingNextPage}
                  onLoadLater={loadLater}
                  windowRows={windowRows}
                  windowAtPageLimit={windowAtPageLimit}
                  onTrimWindow={trimWindow}
                  agentAvatarUrls={agentAvatarUrls}
                  exportHeader={exportHeader}
                  // Located only once this open's around-window is authoritative:
                  // a stale window still on screen while priming must not start the
                  // flash, whose `onJumped` releases the window lock (#task:1317).
                  jumpToMessageId={threadLocateAllowed(jumpPhase) ? (jumpMessageId ?? null) : null}
                  onJumped={onJumped}
                  isAtTail={isAtTail}
                  hasNewerLiveGap={hasNewerLiveGap}
                  onResetToLatest={resetToLatest}
                  onAtBottomChange={setAtBottom}
                  conversationRefsById={conversationRefsById}
                  onOpenConversationRef={onOpenConversationRef}
                  onOpenAttachment={onOpenAttachment}
                  onExpandAttachment={onExpandAttachment}
                  onOpenChannelRef={handleOpenChannelRef}
                  canReact={!closed && !archived && canParticipate}
                  canSave={canParticipate}
                  canParticipate={canParticipate}
                  canMutateLinkedTask={!closed && !archived && gate.allowMutations}
                />
              </div>
            )}

            <SelectionQuoteToolbar
              boundaryRef={listRef}
              draftKey={threadDraftKey(channelId, rootMessageId)}
            />

            {gate.showComposer ? (
              <Composer
                key={threadDraftKey(channelId, rootMessageId)}
                conversationId={channelId}
                directory={directory}
                threadRootId={rootMessageId}
                disabled={closed || rootCtx.isError || !rootCtx.root}
                archived={archived}
                activityAgentIds={followerAgentIds}
              />
            ) : gate.showJoin ? (
              // Resolved non-member browsing a public channel's thread: Join (the
              // parent channel) replaces the reply composer. `unknown` (still
              // resolving) shows NEITHER — a neutral state — so we never flash a Join
              // affordance we might revoke.
              <ChannelJoinBar
                draftKey={threadDraftKey(channelId, rootMessageId)}
                onJoin={() => joinChannel.mutate(channelId)}
                joining={joinChannel.isPending}
                channelTitle={parentChannelTitle}
                disabled={closed || rootCtx.isError || !rootCtx.root}
              />
            ) : null}
          </div>
        </aside>
      </ArtifactRefContextProvider>
    </TaskRefContextProvider>
  );
}
