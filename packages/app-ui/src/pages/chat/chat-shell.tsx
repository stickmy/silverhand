import { useEffect, useMemo } from "react";
import { ArchiveFilledIcon, ArchiveIcon, BookmarkFilledIcon, BookmarkIcon } from "@/icons";
import { iconMarkup, type NativeBarAction } from "@/components/layout/native-page-bar";
import { useTitlebarActionsClaim } from "@/components/layout/titlebar-actions";
import { t, useLocale } from "@/lib/i18n";
import { useCompactLayout } from "@/navigation/layout";
import { useChatBrowse } from "./use-chat-browse";
import { useWorkspaceActions } from "./use-workspace-actions";
import { ChatBrowseSidebar } from "./chat-browse-sidebar";
import { useNativeChatList } from "./sidebar/native-chat-list";
import { WorkspaceActionDialogs } from "./workspace-action-dialogs";
import { SectionLayer } from "@/components/layout/section-layer";
import { SavedListView } from "@/pages/chat/saved-list-view";
import { MobileSearchPage } from "@/pages/chat/mobile-search-page";
import { ArchivedChannelsPanel } from "@/pages/chat/archived-channels-panel";
import { SidebarSlot } from "@/components/layout/sidebar-slot";
import type { ChatShellModel } from "@/features/conversation-shell/conversation-shell-models";
import type { ConversationContent } from "@/features/conversation-shell/conversation-content";
import { ConversationStage } from "@/features/conversation-shell/conversation-stage";
import { requestOpenSearch } from "@/features/search/search-scope";
import type { TitlebarSearchNav } from "@/features/search/titlebar-search";
import { routes } from "@/router";

export function isChatSidebarPage(model: ChatShellModel, content: ConversationContent): boolean {
  return (
    content.panes.length === 0 &&
    !model.route.channelId &&
    !model.directDraftTarget &&
    model.view === "channel"
  );
}

export function ChatShell({
  model,
  content,
}: {
  model: ChatShellModel;
  content: ConversationContent;
}) {
  const compact = useCompactLayout();
  const showList = compact && isChatSidebarPage(model, content);
  const nativeChatList = useNativeChatList(model.appSection === "chat");
  const nativeWideSidebar = !compact && nativeChatList;
  const {
    route,
    nav,
    appSection,
    view,
    selectedWorkspaceId,
    workspaces,
    resolveNavWorkspaceId,
    deferredSection,
    handleSelectWorkspace,
    handleJumpToMessage,
  } = model;

  const workspaceActions = useWorkspaceActions(workspaces, selectedWorkspaceId);
  const { savedFilter, setSavedFilter, archivedFilter, setArchivedFilter } = useChatBrowse();
  const locale = useLocale();

  // Beside a vertical native bar (open iPhone Duo), Saved and Archived move
  // out of the left sidebar onto the right vertical bar. View switches swap to
  // filled glyphs instead of `isSelected` (which fills a solid black disc).
  const sectionTitlebarActions = useMemo<NativeBarAction[] | null>(() => {
    void locale;
    if (compact || appSection !== "chat") {
      return null;
    }
    return [
      {
        id: "saved",
        label: t("chat.saved"),
        icon: iconMarkup(view === "saved" ? BookmarkFilledIcon : BookmarkIcon),
        run: () => nav.toChatSaved(),
      },
      {
        id: "archived",
        label: t("common.archived"),
        icon: iconMarkup(view === "archived" ? ArchiveFilledIcon : ArchiveIcon),
        run: () => nav.toChatArchived(),
      },
    ];
  }, [compact, appSection, view, nav, locale]);
  useTitlebarActionsClaim(sectionTitlebarActions, { layer: "section" });

  // Wide layout unifies all search into the floating popover; if a URL lands
  // on `/chat/search` while wide (e.g. resizing from compact), hand off to the
  // floating popover and leave the route.
  useEffect(() => {
    if (compact || view !== "search") {
      return;
    }
    requestOpenSearch({
      scope: route.searchScope,
      query: route.searchQuery ?? undefined,
    });
    nav.go(routes.chat(), { replace: true });
  }, [compact, view, route.searchScope, route.searchQuery, nav]);

  const mobileSearchNav = useMemo<TitlebarSearchNav>(
    () => ({
      onJumpMessage: (params) => handleJumpToMessage({ ...params, replace: true }),
      onOpenConversation: (workspaceId, channelId) => {
        const navWorkspaceId = resolveNavWorkspaceId(workspaceId, channelId);
        if (!navWorkspaceId) {
          return;
        }
        nav.go(routes.chatChannel(navWorkspaceId, channelId), { replace: true });
      },
      onOpenWorkspace: (id) => nav.go(routes.chatWorkspace(id), { replace: true }),
      onOpenDirectPair: (conversationId) =>
        nav.go(routes.chatDirect(conversationId), { replace: true }),
      onOpenDirectDraft: (target) => nav.go(routes.chatDirectDraft(target), { replace: true }),
    }),
    [handleJumpToMessage, resolveNavWorkspaceId, nav],
  );

  return (
    <>
      {(appSection === "chat" || deferredSection === "chat") && (
        <SectionLayer visible>
          <>
            {nativeWideSidebar ? (
              <ChatBrowseSidebar model={model} actions={workspaceActions} fill={false} native />
            ) : (
              (!compact || showList) && (
                <SidebarSlot fill={compact}>
                  <ChatBrowseSidebar
                    model={model}
                    actions={workspaceActions}
                    fill={compact}
                    native={appSection === "chat"}
                  />
                </SidebarSlot>
              )
            )}
            {!showList &&
              (view === "saved" ? (
                <SavedListView
                  workspaces={workspaces}
                  filter={savedFilter}
                  onFilterChange={setSavedFilter}
                  onJump={(params) => handleJumpToMessage(params)}
                />
              ) : view === "search" && compact ? (
                <MobileSearchPage
                  nav={mobileSearchNav}
                  initialScope={route.searchScope}
                  initialQuery={route.searchQuery ?? undefined}
                />
              ) : view === "archived" ? (
                <ArchivedChannelsPanel
                  workspaces={workspaces}
                  filter={archivedFilter}
                  onFilterChange={setArchivedFilter}
                  onOpenChannel={(workspaceId, channelId) => {
                    const navWorkspaceId = resolveNavWorkspaceId(workspaceId, channelId);
                    if (!navWorkspaceId) {
                      return;
                    }
                    nav.toChannel(navWorkspaceId, channelId);
                  }}
                  onOpenWorkspace={handleSelectWorkspace}
                  onOpenWorkspaceSettings={workspaceActions.setWorkspaceSettingsId}
                />
              ) : (
                <>
                  <ConversationStage
                    content={content}
                    ready={deferredSection === "chat"}
                    storageKey="silverhand.layout.split-ratio"
                  />
                </>
              ))}
          </>
        </SectionLayer>
      )}{" "}
      <WorkspaceActionDialogs actions={workspaceActions} />
    </>
  );
}
