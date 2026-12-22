import { useListReadingPosition } from "@/navigation/view-memory";
import { Brandmark } from "@/components/brand/brandmark";
import { iconMarkup, nativeActionGroups, useNativeBar } from "@/components/layout/native-page-bar";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { Fragment, memo, useMemo } from "react";
import { BookmarkIcon, FilterIcon, FolderIcon, LinkIcon, PlusIcon, SearchIcon } from "@/icons";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { useOptionalInviteCoordinator } from "@/features/invites/invite-coordinator";
import type { AgentDto } from "@silverhand/shared";
import { Button } from "@/components/ui/button";
import {
  useAgentAvatarObjectUrls,
  type AgentAvatarSource,
} from "@/features/agents/hooks/avatar-hooks";
import { SortableGroup } from "@/components/layout/list-drag-sort";
import { SortableSidebarBranch } from "@/components/layout/sidebar-branch-drag";
import { useSidebarSort } from "../model/use-sidebar-sort";
import { sidebarBranches } from "../model/sidebar-branches";
import { WorkspaceBranch, type WorkspaceItem } from "./workspaces-panel";
import { FavoritesGroup } from "./favorites-panel";
import { DirectMessagesGroup } from "./direct-messages-panel";
import { useStarMembership } from "@/features/workspaces/favorites";
import {
  partitionRailWorkspaces,
  type SelectedConversation,
} from "@/features/workspaces/home-grouping";
import { Sidebar, SidebarHeaderButton } from "../../../components/layout/sidebar";
import { useSidebarStyle } from "@/features/conversation-shell/use-sidebar-style";
import {
  setSidebarUnreadOnly,
  toggleSidebarUnreadOnly,
  useSidebarUnreadOnly,
} from "../model/use-sidebar-unread-filter";
import { RecentList } from "./recent-list";
import { UnreadEmptyState } from "./unread-empty-state";
import { OnboardingSidebarDock } from "@/features/onboarding/onboarding-sidebar-dock";
import { NativeChatList, useNativeChatList } from "./native-chat-list";
import { t } from "@/lib/i18n";

interface ChatSidebarProps {
  fill?: boolean;
  /** Docked sidebar inside ChatShell (hover peek leaves this false). */
  native?: boolean;
  workspaces: WorkspaceItem[];
  workspacesLoading: boolean;
  /** True when at least one unmuted workspace or direct pair has loud unread. */
  hasLoudUnread: boolean;
  /** Owner agents supply agent-space avatars. */
  agentsById?: ReadonlyMap<string, AgentDto>;
  /** The workspace the primary pane is in. Since #task:1889 it never highlights
   *  anything — with `selectedChannelId` and the star fact it decides which
   *  collapsed container keeps the open row (see `branchHoldsSelectedRow`). */
  selectedWorkspaceId: string | null;
  /** The open conversation — the tree's ONE selection object: it FILLs its
   *  channel row (under its parent, or in STARRED when starred). */
  selectedChannelId: string | null;
  /** Open a channel in its own workspace (the merged tree's rows are
   *  cross-workspace, so the parent is always explicit). */
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  /** Start channel creation scoped to one workspace — the merged tree has no
   *  "current" workspace to imply. */
  onCreateChannel: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  /** Open a `direct_pair` — a conversation with NO workspace coordinate.
   *  A separate handler from `onSelectConversation` because the two
   *  navigations land on different routes: passing a null workspace to the
   *  workspace-keyed one would either fabricate a coordinate or silently no-op. */
  onSelectDirectPair: (conversationId: string) => void;
  /** The participant whose pre-mint draft line is the open pane (`/chat/d/new/:agentId`),
   *  if any — the sidebar shows a transient row for it. Route state,
   *  not stored state: no pair exists yet. */
  directDraftTarget: DirectMessageTarget | null;
  /** Re-open that draft line. */
  onSelectDirectDraft: (target: DirectMessageTarget) => void;
  /** Open a conversation inside a given workspace. STARRED is global, so the
   *  parent workspace is explicit: the handler owns the cross-workspace open
   *  (remembered pane restore included), STARRED never a second nav model. */
  onSelectConversation: (workspaceId: string, conversationId: string) => void;
  onCreateWorkspace: () => void;
  /** Compact mobile Chats native bar Saved entry. */
  onSelectSaved: () => void;
  /** Compact mobile Chats native bar Search entry. */
  onSelectSearch: () => void;
  /** Open a reply inside its thread — the Recent list's rows can lead there. */
  onOpenThread: (target: {
    workspaceId: string | null;
    conversationId: string;
    threadRootId: string;
    messageId: string;
  }) => void;
}

export const ChatSidebar = memo(function ChatSidebar(props: ChatSidebarProps): JSX.Element {
  // Favorites watch all visible workspaces, including archived ones that may be restored.
  const { allVisibleIds: watchWorkspaceIds } = useMemo(
    () => partitionRailWorkspaces(props.workspaces),
    [props.workspaces],
  );

  // Resolve owner-agent avatar object URLs ONCE for the whole rail, over the
  // STABLE union of every owning agent (across every section, archived included)
  // from the RAW workspace set. Resolving over the raw set (not the home projection)
  // keeps the map identical across renders — so no avatar tears down + refetches (the
  // flash shiki saw came from per-section resolution churning when a row moved). The
  // raw set is the right basis because it is the one input that never changes with
  // ordering. #task:1146
  const ownerAvatarSources = useMemo<AgentAvatarSource[]>(() => {
    const agentsById = props.agentsById;
    if (!agentsById) {
      return [];
    }
    const out: AgentAvatarSource[] = [];
    for (const w of props.workspaces) {
      if (!w.owner_agent_id) {
        continue;
      }
      const agent = agentsById.get(w.owner_agent_id);
      if (!agent) {
        continue;
      }
      out.push({ id: agent.id, avatar_url: agent.avatar_url });
    }
    return out;
  }, [props.workspaces, props.agentsById]);

  const ownerAgentAvatarUrls = useAgentAvatarObjectUrls(ownerAvatarSources);

  const selectedStar = useStarMembership(props.selectedChannelId);
  const selected: SelectedConversation = {
    channelId: props.selectedChannelId,
    workspaceId: props.selectedWorkspaceId,
    starred: selectedStar,
  };

  const { order, reorder, pending, ready } = useSidebarSort();
  const branches = sidebarBranches(props.workspaces, order);
  const workspaceContext = {
    selected,
    onSelectChannel: props.onSelectChannel,
    onCreateChannel: props.onCreateChannel,
    onOpenWorkspaceSettings: props.onOpenWorkspaceSettings,
    agentsById: props.agentsById,
    ownerAgentAvatarUrls,
  };

  const readingPosition = useListReadingPosition("chat-list");
  const inviteCoordinator = useOptionalInviteCoordinator();
  const style = useSidebarStyle();
  const unreadOnlyStore = useSidebarUnreadOnly();
  // Compact `fill` layouts omit the desktop sidebar title header, so only apply
  // the filter where its toggle button is visible.
  const unreadOnly = !props.fill && unreadOnlyStore;
  const clearUnreadFilter = () => setSidebarUnreadOnly(false);
  // The compact list is the Chats root, titled like the other Tab roots. Its
  // bar takes the list's entries too, each in reach rather than behind a menu:
  // Search and Saved in one capsule, New project in its own.
  const [chatsBar, chatsBarHandlers] = nativeActionGroups(
    {
      title: t("chat.chats"),
      titleAction: null,
      largeTitle: true,
      tabs: null,
      addTabs: null,
    },
    [
      [
        {
          id: "search",
          label: t("common.search"),
          icon: iconMarkup(SearchIcon),
          primary: true,
          run: props.onSelectSearch,
        },
        {
          id: "saved",
          label: t("chat.saved"),
          icon: iconMarkup(BookmarkIcon),
          primary: true,
          run: props.onSelectSaved,
        },
      ],
      [
        ...(inviteCoordinator
          ? [
              {
                id: "join-invite",
                label: t("invites.joinAction"),
                icon: iconMarkup(LinkIcon),
                run: () => inviteCoordinator.openJoinByLinkDialog(),
              },
            ]
          : []),
        {
          id: "create-workspace",
          label: t("chat.newProject"),
          icon: iconMarkup(PlusIcon),
          primary: true,
          run: props.onCreateWorkspace,
        },
      ],
    ],
  );
  const native = useNativeBar(props.fill ? chatsBar : null, chatsBarHandlers);
  const nativeList = useNativeChatList(
    props.fill ? (props.native ?? true) && native.active : props.native,
  );

  if (nativeList) {
    if (!props.fill) {
      return (
        <NativeChatList
          docked
          selectedConversationId={props.selectedChannelId}
          onCreateWorkspace={props.onCreateWorkspace}
          style={style}
          workspaces={props.workspaces}
          workspacesLoading={props.workspacesLoading}
          agentsById={props.agentsById}
          onSelectChannel={props.onSelectChannel}
          onSelectConversation={props.onSelectConversation}
          onSelectDirectPair={props.onSelectDirectPair}
          onOpenThread={props.onOpenThread}
          onCreateChannel={props.onCreateChannel}
          onOpenWorkspaceSettings={props.onOpenWorkspaceSettings}
        />
      );
    }

    return (
      <Sidebar
        name="workspaces"
        fill
        width="var(--sidebar-width)"
        sidebar={
          <>
            {native.clearance}
            <NativeChatList
              style={style}
              workspaces={props.workspaces}
              workspacesLoading={props.workspacesLoading}
              agentsById={props.agentsById}
              onSelectChannel={props.onSelectChannel}
              onSelectConversation={props.onSelectConversation}
              onSelectDirectPair={props.onSelectDirectPair}
              onOpenThread={props.onOpenThread}
              onCreateChannel={props.onCreateChannel}
              onOpenWorkspaceSettings={props.onOpenWorkspaceSettings}
            />
          </>
        }
      />
    );
  }

  return (
    <Sidebar
      name="workspaces"
      title={t("ui.section.chat")}
      actions={
        <>
          <SidebarHeaderButton
            label={t("chat.unreadOnly")}
            active={unreadOnly}
            onClick={toggleSidebarUnreadOnly}
          >
            <FilterIcon className="size-3.5" />
          </SidebarHeaderButton>
          {inviteCoordinator ? (
            <AppDropdownMenu
              align="end"
              trigger={
                <SidebarHeaderButton label={t("invites.addMenu")}>
                  <PlusIcon className="size-4" />
                </SidebarHeaderButton>
              }
            >
              <AppDropdownMenuItem
                icon={<FolderIcon className="size-3.5" />}
                onSelect={props.onCreateWorkspace}
              >
                {t("chat.newProject")}
              </AppDropdownMenuItem>
              <AppDropdownMenuItem
                icon={<LinkIcon className="size-3.5" />}
                onSelect={() => inviteCoordinator.openJoinByLinkDialog()}
              >
                {t("invites.joinAction")}
              </AppDropdownMenuItem>
            </AppDropdownMenu>
          ) : (
            <SidebarHeaderButton label={t("chat.newProject")} onClick={props.onCreateWorkspace}>
              <PlusIcon className="size-4" />
            </SidebarHeaderButton>
          )}
        </>
      }
      fill={props.fill}
      width="var(--sidebar-width)"
      sidebar={
        <>
          {native.active ? (
            native.clearance
          ) : (
            <header className="chat-sidebar-brand hidden h-14 shrink-0 items-center gap-2 px-2 text-text-primary">
              <Brandmark className="size-7 shrink-0" />
              <h1 className="text-xl font-bold">silverhand</h1>
            </header>
          )}
          <nav
            {...readingPosition}
            data-scroll-root
            className="scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto pb-1"
          >
            {style === "recent" ? (
              <RecentList
                workspaces={props.workspaces}
                selectedConversationId={props.selectedChannelId}
                unreadOnly={unreadOnly}
                onShowAll={clearUnreadFilter}
                onSelectChannel={props.onSelectChannel}
                onSelectDirectPair={props.onSelectDirectPair}
                onOpenThread={props.onOpenThread}
                onCreateChannel={props.onCreateChannel}
                onOpenWorkspaceSettings={props.onOpenWorkspaceSettings}
                agentsById={props.agentsById}
                ownerAgentAvatarUrls={ownerAgentAvatarUrls}
              />
            ) : unreadOnly ? (
              <>
                {branches.map((branch) => (
                  <Fragment key={branch.id}>
                    {branch.kind === "starred" ? (
                      <FavoritesGroup
                        selectedChannelId={props.selectedChannelId}
                        watchWorkspaceIds={watchWorkspaceIds}
                        unreadOnly
                        onSelectConversation={props.onSelectConversation}
                        onSelectDirectPair={props.onSelectDirectPair}
                      />
                    ) : branch.kind === "direct-messages" ? (
                      <DirectMessagesGroup
                        selectedChannelId={props.selectedChannelId}
                        unreadOnly
                        onSelectDirectPair={props.onSelectDirectPair}
                        draftTarget={props.directDraftTarget}
                        onSelectDirectDraft={props.onSelectDirectDraft}
                      />
                    ) : branch.kind === "workspace" ? (
                      <WorkspaceBranch
                        workspace={branch.workspace}
                        ctx={workspaceContext}
                        unreadOnly
                      />
                    ) : null}
                  </Fragment>
                ))}
                {!props.workspacesLoading && !props.hasLoudUnread ? (
                  <UnreadEmptyState
                    hasSelectedRow={
                      props.selectedChannelId !== null || props.directDraftTarget !== null
                    }
                    onShowAll={clearUnreadFilter}
                  />
                ) : null}
              </>
            ) : (
              <>
                <SortableGroup ids={branches.map((branch) => branch.id)} onReorder={reorder}>
                  {branches.map((branch) => (
                    <SortableSidebarBranch
                      key={branch.id}
                      id={branch.id}
                      disabled={!ready || pending || branch.kind === "hidden"}
                    >
                      {branch.kind === "starred" ? (
                        <FavoritesGroup
                          selectedChannelId={props.selectedChannelId}
                          watchWorkspaceIds={watchWorkspaceIds}
                          onSelectConversation={props.onSelectConversation}
                          onSelectDirectPair={props.onSelectDirectPair}
                        />
                      ) : branch.kind === "direct-messages" ? (
                        <DirectMessagesGroup
                          selectedChannelId={props.selectedChannelId}
                          onSelectDirectPair={props.onSelectDirectPair}
                          draftTarget={props.directDraftTarget}
                          onSelectDirectDraft={props.onSelectDirectDraft}
                        />
                      ) : branch.kind === "workspace" ? (
                        <WorkspaceBranch workspace={branch.workspace} ctx={workspaceContext} />
                      ) : null}
                    </SortableSidebarBranch>
                  ))}
                </SortableGroup>
                {props.workspacesLoading && props.workspaces.length === 0 ? (
                  <SidebarRowsSkeleton label={t("chat.loadingProjects")} />
                ) : null}
              </>
            )}
            {native.active || !props.fill ? null : (
              <div
                data-sidebar-cta-slot
                className="sticky bottom-0 mt-auto shrink-0 bg-(--pane-bg) px-1 pt-2"
              >
                <Button
                  type="button"
                  variant="neutral"
                  className="h-8 w-full"
                  data-sidebar-cta
                  onClick={props.onCreateWorkspace}
                >
                  <PlusIcon className="size-4" />
                  <span>{t("chat.newProject")}</span>
                </Button>
              </div>
            )}
          </nav>
          <OnboardingSidebarDock
            visible={!props.fill && !native.active}
            defaultExpanded={props.selectedChannelId !== null || props.directDraftTarget !== null}
          />
        </>
      }
    />
  );
});
