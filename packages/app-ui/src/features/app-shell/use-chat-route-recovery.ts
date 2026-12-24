import { useEffect, useRef } from "react";

import { useSelectionPersistenceEffects } from "@/features/app-shell/selection-persistence";
import { type ChannelListItem } from "@/features/workspaces/hooks";

import { type MessageJumpTarget } from "@/features/channels/use-message-jump-controller";

import { directDraftKey } from "@/features/messages/composer-draft-cache";
import { useNav, useRouteState } from "@/router";
import { rememberPanes } from "@/navigation/pane-memory";
import {
  getLastChatPlace,
  getLastWorkspaceId,
  lastChannelByWorkspace,
  settleEmptyChatRouteHold,
} from "@/features/app-shell/place-memory";
import {
  resolveChatPlaceRestore,
  type DirectPairAuthority,
} from "@/features/app-shell/chat-place-restore";

import { pickWorkspaceToRestore } from "@/features/app-shell/workspace-restore";
import { resolveRestoreNavigation } from "@/features/app-shell/restore-navigation";

import type { RefObject } from "react";
import type { WorkspaceListItem } from "@/features/workspaces/hooks";
import type { RemovedPrimary } from "@/features/conversation-shell/use-conversation-invalidation";
export function useChatRouteRecovery({
  workspaces,
  channels,
  memberActiveChannels,
  directPairAuthority,
  hiddenDirectPairIds,
  jumpTarget,
  recentlyRemovedPrimaryRef,
  compact,
}: {
  workspaces: WorkspaceListItem[];
  channels: ChannelListItem[];
  memberActiveChannels: ChannelListItem[];
  directPairAuthority: DirectPairAuthority;
  hiddenDirectPairIds?: ReadonlySet<string>;
  jumpTarget: MessageJumpTarget | null;
  recentlyRemovedPrimaryRef: RefObject<RemovedPrimary | null>;
  /** Compact keeps the conversation list as the Chats root, so no selection is restored. */
  compact: boolean;
}) {
  const route = useRouteState();
  const nav = useNav();
  const {
    section: appSection,
    chatView: view,
    workspaceId: selectedWorkspaceId,
    channelId: selectedChannelId,
    directConversationId,
    directDraftTarget,
    panes,
  } = route;
  const lastSelectedWorkspaceId = useRef<string | null>(getLastWorkspaceId());
  useEffect(() => {
    // `/chat/d/:id` and `/chat/d/new/:target` are workspace-less routes on
    // purpose (#task:2035/#task:2039), so only bare `/chat` (with no workspace,
    // no direct conversation, and no direct draft) is eligible for place restore.
    const isBareChat =
      appSection === "chat" &&
      view === "channel" &&
      !directConversationId &&
      !directDraftTarget &&
      !selectedWorkspaceId;
    if (
      settleEmptyChatRouteHold({
        isBareChat,
        directConversationId,
        directDraftKey: directDraftTarget ? directDraftKey(directDraftTarget) : null,
      })
    ) {
      return;
    }
    if (compact || !isBareChat) {
      return;
    }
    const restore = resolveChatPlaceRestore({
      place: getLastChatPlace(),
      pairs: directPairAuthority,
      hiddenIds: hiddenDirectPairIds,
    });
    // Hold the bare route: the pair list is still answering whether that line is
    // still the viewer's. One extra render of `/chat` is cheaper than a
    // navigation that has to be taken back.
    if (restore.kind === "wait") {
      return;
    }
    if (restore.kind === "open-direct") {
      nav.navigate(
        { kind: "conversation", conversationId: restore.conversationId },
        { replace: true },
      );
      return;
    }
    if (workspaces.length === 0) {
      return;
    }
    const target = pickWorkspaceToRestore(workspaces, lastSelectedWorkspaceId.current);
    if (target) {
      nav.go(`/chat/w/${target}`, { replace: true });
    }
  }, [
    compact,
    appSection,
    view,
    directConversationId,
    directDraftTarget,
    selectedWorkspaceId,
    directPairAuthority,
    hiddenDirectPairIds,
    workspaces,
    nav.go,
    nav.navigate,
  ]);

  useEffect(() => {
    if (!selectedWorkspaceId || workspaces.length === 0) {
      return;
    }
    if (!workspaces.some((w) => w.id === selectedWorkspaceId)) {
      nav.go("/chat", { replace: true });
    }
  }, [selectedWorkspaceId, workspaces, nav.go]);

  useEffect(() => {
    // Chat-only: this restore drives `/chat/w/.../c/...` paths. The Activity
    // section is a peer navigator whose right pane stays empty until the user
    // picks a row (no auto-select) — restoring a channel here would hijack
    // `/activity/...` back into chat (#task:1394).
    if (compact || appSection !== "chat") {
      return;
    }
    if (!selectedWorkspaceId) {
      return;
    }
    // The precedence (honored jump > remembered-channel open > default
    // fallback) lives in the pure `resolveRestoreNavigation`; this effect only
    // reads the current ref / place-memory / unread state and executes the
    // returned action. A channel just removed from the primary pane (archived,
    // or self-left from a private channel) that cleared selection is excluded
    // from BOTH the remembered and fallback branch — the stale lists can still
    // contain it until the query invalidation lands, and re-selecting it would
    // undo the clear (#task:1145). Scoped to the same workspace the
    // removal happened in.
    const excludeId =
      recentlyRemovedPrimaryRef.current?.workspaceId === selectedWorkspaceId
        ? recentlyRemovedPrimaryRef.current.channelId
        : null;
    const rememberedChannelId = lastChannelByWorkspace.get(selectedWorkspaceId) ?? null;
    const action = resolveRestoreNavigation({
      workspaceId: selectedWorkspaceId,
      selectedChannelId,
      allChannels: channels,
      activeTopLevel: memberActiveChannels,
      jumpTargetChannelId: jumpTarget?.channelId ?? null,
      excludeId,
      rememberedChannelId,
    });
    if (action.kind === "none") {
      return;
    }
    nav.navigate(
      { kind: "conversation", workspaceId: selectedWorkspaceId, conversationId: action.channelId },
      { replace: true },
    );
  }, [
    compact,
    appSection,
    selectedWorkspaceId,
    selectedChannelId,
    channels,
    memberActiveChannels,
    jumpTarget,
    nav.navigate,
  ]);

  useSelectionPersistenceEffects({
    selectedWorkspaceId,
    selectedChannelId,
    chatSectionActive: appSection === "chat",
    directConversationId,
    directDraftTarget,
    activeChannels: memberActiveChannels,
    workspaces,
    lastSelectedWorkspaceId,
  });

  useEffect(() => {
    if (!selectedChannelId) return;
    rememberPanes(selectedChannelId, panes);
  }, [selectedChannelId, panes]);
}
