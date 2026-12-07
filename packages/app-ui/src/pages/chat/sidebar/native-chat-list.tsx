import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQueries } from "@tanstack/react-query";
import type { AgentDto } from "@silverhand/shared";
import type {
  ChatListAvatar,
  ChatListEvent,
  ChatListFilterMenu,
  ChatListFrame,
  ChatListRow,
  ChatListSection,
  ChatListState,
} from "@silverhand/client";
import {
  ArchiveFilledIcon,
  ArchiveIcon,
  BookmarkFilledIcon,
  BookmarkIcon,
  HashIcon,
  LockIcon,
  PlusIcon,
  SettingsIcon,
} from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { useSidebarLayoutOptional } from "@/components/layout/sidebar-slot";
import { observePaneGeometry } from "@/hooks/observe-pane-geometry";
import {
  readSidebarSectionExpanded,
  writeSidebarSectionExpanded,
} from "@/components/layout/sidebar-shared";
import {
  findMenuEntry,
  nativeMenuSections,
  type MenuSections,
} from "@/components/menus/menu-model";
import { useAppearance } from "@/features/appearance/use-appearance";
import { resolveWorkspaceMuteToggle, type RowBadge } from "@/features/attention/attention-mode";
import {
  useAttentionModesAcrossWorkspaces,
  useSetChannelAttentionPreference,
  useSetWorkspaceAttentionPreference,
  useWorkspaceAttentionModes,
  useWorkspaceAttentionPreference,
} from "@/features/attention/hooks";
import { messageUnreadByConversationQuery } from "@/features/channels/message-unread";
import { deriveChannelMembership, type MembershipState } from "@/features/channels/membership";
import { channelInitial, channelTone } from "@/features/conversations/components/channel-avatar";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import { useFavorites, useStarDirectPair } from "@/features/workspaces/favorites";
import { partitionRailWorkspaces } from "@/features/workspaces/home-grouping";
import {
  useArchiveChannel,
  useChannelDetail,
  useChannelPayloadsAcrossWorkspaces,
  useJoinChannel,
  useSetSortMode,
  useStarChannel,
  useWorkspaceMemberLists,
} from "@/features/workspaces/hooks";
import { LeaveWorkspaceConfirmDialog } from "@/features/workspaces/leave-workspace-confirm-dialog";
import { canLeaveWorkspace } from "@/features/workspaces/workspace-permissions";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import type { SidebarStyle } from "@/features/conversation-shell/use-sidebar-style";
import { t, useLocale } from "@/lib/i18n";
import { sortModeOf } from "@/lib/viewer-sort";
import { useStreamCovered } from "@/lib/stream-cover-scope";
import { usePageOverlayKey } from "@/navigation/page-instance";
import { usePageLive } from "@/navigation/page-stack";
import { getPlatform } from "@/platform";
import { sidebarBranches } from "../model/sidebar-branches";
import {
  canLeaveWorkspaceRow,
  canMuteWorkspace,
  treeSectionsOf,
  type TreeLine,
  type TreeSection,
} from "../model/tree-sections";
import type { RecentRow } from "../model/recent-list-rows";
import { useRecentRows } from "../model/use-recent-rows";
import { useSidebarSort } from "../model/use-sidebar-sort";
import { channelRowMenuSections } from "./channel-row-menu-items";
import { directPairMenuSections } from "./direct-messages-panel";
import { projectMenuSections } from "./workspace-context-menu";
import type { WorkspaceItem } from "./workspaces-panel";

/** Whether this Chats list is drawn natively, when the platform provides it. */
export function useNativeChatList(enabled: boolean | undefined): boolean {
  return enabled === true && getPlatform().chatList !== undefined;
}

const ENTRY_SAVED_ID = "entry:saved";
const ENTRY_ARCHIVED_ID = "entry:archived";
const FOOTER_CREATE_WORKSPACE_ID = "create-workspace";

interface NativeChatListProps {
  /** Wide docked sidebar mode (iPad / open Duo): measures `viewportRef` into `frame`. */
  framed?: boolean;
  viewportRef?: RefObject<HTMLDivElement | null>;
  selectedConversationId?: string | null;
  savedActive?: boolean;
  archivedActive?: boolean;
  savedCount?: number;
  onSelectSaved?: () => void;
  onSelectArchived?: () => void;
  onCreateWorkspace?: () => void;
  style: SidebarStyle;
  workspaces: WorkspaceItem[];
  workspacesLoading: boolean;
  agentsById?: ReadonlyMap<string, AgentDto>;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  onSelectConversation: (workspaceId: string, conversationId: string) => void;
  onSelectDirectPair: (conversationId: string) => void;
  onOpenThread: (target: {
    workspaceId: string | null;
    conversationId: string;
    threadRootId: string;
    messageId: string;
  }) => void;
  onCreateChannel: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
}

/** Tracks whether the shell currently docks a native vertical tab bar (iPhone Duo),
 *  where Saved and Archived ride the vertical bar rather than the sidebar list. */
function useVerticalBar(): boolean {
  const [vertical, setVertical] = useState<boolean>(
    () =>
      typeof document !== "undefined" && document.documentElement.hasAttribute("data-vertical-bar"),
  );

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return undefined;
    }
    const read = () => setVertical(document.documentElement.hasAttribute("data-vertical-bar"));
    read();
    if (typeof MutationObserver === "undefined") {
      return undefined;
    }
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-vertical-bar"],
    });
    return () => observer.disconnect();
  }, []);

  return vertical;
}

function sidebarEntriesSection(props: NativeChatListProps): ChatListSection | null {
  if (!props.onSelectSaved || !props.onSelectArchived) {
    return null;
  }
  const savedActive = props.savedActive === true;
  const archivedActive = props.archivedActive === true;
  return {
    id: "entries",
    rows: [
      {
        id: ENTRY_SAVED_ID,
        title: t("chat.saved"),
        glyph: iconMarkup(savedActive ? BookmarkFilledIcon : BookmarkIcon),
        marker:
          props.savedCount !== undefined && props.savedCount > 0
            ? String(props.savedCount)
            : undefined,
        muted: false,
        pinned: false,
        selected: savedActive,
        menu: false,
      },
      {
        id: ENTRY_ARCHIVED_ID,
        title: t("common.archived"),
        glyph: iconMarkup(archivedActive ? ArchiveFilledIcon : ArchiveIcon),
        muted: false,
        pinned: false,
        selected: archivedActive,
        menu: false,
      },
    ],
  };
}

function sidebarFilterMenu(props: NativeChatListProps): ChatListFilterMenu | undefined {
  if (!props.onSelectSaved || !props.onSelectArchived) {
    return undefined;
  }
  const savedActive = props.savedActive === true;
  const archivedActive = props.archivedActive === true;
  return {
    label: t("chat.more"),
    active: savedActive || archivedActive,
    items: [
      {
        id: ENTRY_SAVED_ID,
        label: t("chat.saved"),
        icon: iconMarkup(savedActive ? BookmarkFilledIcon : BookmarkIcon),
        selected: savedActive,
        count:
          props.savedCount !== undefined && props.savedCount > 0
            ? String(props.savedCount)
            : undefined,
      },
      {
        id: ENTRY_ARCHIVED_ID,
        label: t("common.archived"),
        icon: iconMarkup(archivedActive ? ArchiveFilledIcon : ArchiveIcon),
        selected: archivedActive,
      },
    ],
  };
}

/** The Chats list handed to the native list: rows, order and strings are the
 *  sidebar's own (`treeSectionsOf`, `recentRowsOf`); the page draws nothing. */
export function NativeChatList(props: NativeChatListProps): JSX.Element {
  return props.style === "tree" ? <NativeTree {...props} /> : <NativeRecent {...props} />;
}

/** What a long press asked a menu for. */
type MenuTarget =
  | { kind: "row"; row: RowMenuTarget; x: number; y: number }
  | { kind: "project"; workspace: WorkspaceItem; x: number; y: number };

type RowMenuTarget =
  | {
      kind: "channel";
      id: string;
      workspaceId: string;
      title: string;
      rosterPolicy: "open" | "fixed";
      membership: MembershipState;
      archived: boolean | null;
      starred: boolean;
    }
  | { kind: "direct"; id: string; starred: boolean };

function NativeTree(props: NativeChatListProps): JSX.Element {
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const verticalBar = useVerticalBar();

  const { allVisibleIds } = useMemo(
    () => partitionRailWorkspaces(props.workspaces),
    [props.workspaces],
  );
  const liveIds = useMemo(
    () => props.workspaces.filter((w) => !w.archived).map((w) => w.id),
    [props.workspaces],
  );
  const { order } = useSidebarSort();
  const favorites = useFavorites(allVisibleIds);
  const favoriteParentIds = useMemo(
    () =>
      Array.from(
        new Set(
          (favorites.data?.items ?? [])
            .filter((item) => item.roster_policy === "open")
            .map((item) => item.workspace_id),
        ),
      ).sort(),
    [favorites.data],
  );
  const favoriteAttention = useAttentionModesAcrossWorkspaces(favoriteParentIds);
  const pairsQuery = useDirectPairsList();
  const channelPayloads = useChannelPayloadsAcrossWorkspaces(liveIds);
  const attention = useAttentionModesAcrossWorkspaces(liveIds);
  const unreadLists = useQueries({
    queries: liveIds.map((id) => messageUnreadByConversationQuery(id)),
  });

  const channels = new Map(
    liveIds.map((id, index) => [
      id,
      {
        items: channelPayloads[index]?.data?.items,
        viewerSort: channelPayloads[index]?.data?.viewerSort,
        attentionByChannel: attention.byChannel,
        unreadByChannel: unreadLists[index]?.data?.by_conversation ?? {},
      },
    ]),
  );
  const sections = treeSectionsOf({
    branches: sidebarBranches(props.workspaces, order),
    favorites: favorites.data,
    favoritesLoading: favorites.isLoading,
    favoriteAttention: favoriteAttention.byChannel,
    pairs: pairsQuery.data?.direct_pairs,
    pairsLoading: pairsQuery.isLoading,
    channels,
    agentsById: props.agentsById,
    expanded: (persistId, fallback) =>
      expandedOverrides[persistId] ?? readSidebarSectionExpanded(persistId, fallback),
    selectedConversationId: props.framed ? (props.selectedConversationId ?? null) : null,
  });
  const lineOf = (id: string): { section: TreeSection; line: TreeLine } | null => {
    for (const section of sections) {
      const line = section.lines.find((candidate) => candidate.id === id);
      if (line) {
        return { section, line };
      }
    }
    return null;
  };

  const entriesSection = props.framed && !verticalBar ? sidebarEntriesSection(props) : null;
  const listSections = [
    ...(entriesSection ? [entriesSection] : []),
    ...sections.map((section) =>
      treeSectionState(
        section,
        props.agentsById,
        props.framed ? (props.selectedConversationId ?? null) : null,
      ),
    ),
  ];

  const footerAction =
    props.framed && props.onCreateWorkspace
      ? {
          id: FOOTER_CREATE_WORKSPACE_ID,
          label: t("chat.newProject"),
          icon: iconMarkup(PlusIcon),
        }
      : undefined;

  useChatListSurface({
    framed: props.framed,
    viewportRef: props.viewportRef,
    style: "tree",
    filters: [],
    footerAction,
    sections: listSections,
    loading: props.workspacesLoading && props.workspaces.length === 0,
    onEvent: (event) => {
      if (event.kind === "footerAction" && event.id === FOOTER_CREATE_WORKSPACE_ID) {
        props.onCreateWorkspace?.();
        return;
      }
      if (event.kind === "open") {
        if (event.id === ENTRY_SAVED_ID) {
          props.onSelectSaved?.();
          return;
        }
        if (event.id === ENTRY_ARCHIVED_ID) {
          props.onSelectArchived?.();
          return;
        }
        const found = lineOf(event.id);
        if (!found) {
          return;
        }
        const { section, line } = found;
        if (line.workspaceId === null) {
          props.onSelectDirectPair(line.id);
        } else if (section.kind === "starred") {
          props.onSelectConversation(line.workspaceId, line.id);
        } else {
          props.onSelectChannel(line.id, line.workspaceId);
        }
      } else if (event.kind === "toggle") {
        const section = sections.find((candidate) => candidate.id === event.id);
        if (!section) {
          return;
        }
        writeSidebarSectionExpanded(section.persistId, !section.expanded);
        setExpandedOverrides((current) => ({
          ...current,
          [section.persistId]: !section.expanded,
        }));
      } else if (event.kind === "menu") {
        const found = lineOf(event.id);
        if (found) {
          setMenu({
            kind: "row",
            row: lineMenuTarget(found.line, found.section.kind === "starred"),
            x: event.x,
            y: event.y,
          });
        }
      } else if (event.kind === "sectionMenu") {
        const workspace = sections.find((candidate) => candidate.id === event.id)?.workspace;
        if (workspace) {
          setMenu({ kind: "project", workspace, x: event.x, y: event.y });
        }
      }
    },
  });

  return <ChatListMenu target={menu} onDone={() => setMenu(null)} {...props} />;
}

function NativeRecent(props: NativeChatListProps): JSX.Element {
  const [filter, setFilter] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const verticalBar = useVerticalBar();

  const liveWorkspaces = useMemo(
    () => props.workspaces.filter((w) => !w.archived),
    [props.workspaces],
  );
  const focused =
    liveWorkspaces.find((w) => w.id === filter) ??
    (liveWorkspaces.length === 1 ? liveWorkspaces[0]! : null);
  const { rows, loading } = useRecentRows(liveWorkspaces, filter);

  const filters =
    liveWorkspaces.length > 1
      ? [
          { id: null, label: t("chat.all"), selected: filter === null },
          ...liveWorkspaces.map((w) => ({ id: w.id, label: w.name, selected: w.id === filter })),
        ]
      : [];
  const section: ChatListSection = {
    id: "recent",
    // The list has no project header, so the project in focus carries its own
    // entries here, where the filter put it.
    header: focused
      ? {
          title: focused.name,
          avatar: ownerAvatar(focused, props.agentsById),
          collapsible: false,
          expanded: true,
          active: false,
          muted: false,
          menu: true,
          actions: [
            { id: "create-channel", label: t("chat.newChannel"), icon: iconMarkup(PlusIcon) },
            ...(isAgentSpace(focused)
              ? []
              : [
                  {
                    id: "settings",
                    label: t("chat.projectSettings"),
                    icon: iconMarkup(SettingsIcon),
                  },
                ]),
          ],
        }
      : undefined,
    rows: rows.map((row) =>
      recentRowState(row, props.framed ? (props.selectedConversationId ?? null) : null),
    ),
  };

  const filterMenu = props.framed && !verticalBar ? sidebarFilterMenu(props) : undefined;
  const footerAction =
    props.framed && props.onCreateWorkspace
      ? {
          id: FOOTER_CREATE_WORKSPACE_ID,
          label: t("chat.newProject"),
          icon: iconMarkup(PlusIcon),
        }
      : undefined;

  useChatListSurface({
    framed: props.framed,
    viewportRef: props.viewportRef,
    style: "recent",
    filters,
    filterMenu,
    footerAction,
    sections: [section],
    loading,
    onEvent: (event) => {
      if (event.kind === "footerAction" && event.id === FOOTER_CREATE_WORKSPACE_ID) {
        props.onCreateWorkspace?.();
        return;
      }
      if (event.kind === "open") {
        if (event.id === ENTRY_SAVED_ID) {
          props.onSelectSaved?.();
          return;
        }
        if (event.id === ENTRY_ARCHIVED_ID) {
          props.onSelectArchived?.();
          return;
        }
        const row = rows.find((candidate) => candidate.id === event.id);
        if (!row) {
          return;
        }
        const workspaceId = row.kind === "channel" ? row.workspaceId : null;
        if (row.thread) {
          props.onOpenThread({
            workspaceId,
            conversationId: row.id,
            threadRootId: row.thread.rootId,
            messageId: row.thread.messageId,
          });
        } else if (row.kind === "channel") {
          props.onSelectChannel(row.id, row.workspaceId);
        } else {
          props.onSelectDirectPair(row.id);
        }
      } else if (event.kind === "filter") {
        setFilter(event.id);
      } else if (event.kind === "menu") {
        const row = rows.find((candidate) => candidate.id === event.id);
        if (row) {
          setMenu({ kind: "row", row: recentMenuTarget(row), x: event.x, y: event.y });
        }
      } else if (event.kind === "sectionMenu" && focused) {
        setMenu({ kind: "project", workspace: focused, x: event.x, y: event.y });
      } else if (event.kind === "sectionAction" && focused) {
        if (event.id === "create-channel") {
          props.onCreateChannel(focused.id);
        } else if (event.id === "settings") {
          props.onOpenWorkspaceSettings(focused.id);
        }
      }
    },
  });

  return <ChatListMenu target={menu} onDone={() => setMenu(null)} {...props} />;
}

function measureFrame(el: HTMLElement | null): ChatListFrame | null {
  if (!el) {
    return null;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  // Span the native scroll view across `<aside>`'s full inner width so the iOS
  // vertical scrollbar hugs the sidebar's right edge rather than floating inside
  // `--sidebar-inset`. Rows, pills, filters, and footer consume `inset` instead.
  const aside = el.closest<HTMLElement>("aside[data-panel='sidebar']");
  if (aside) {
    const asideRect = aside.getBoundingClientRect();
    const borderLeft = aside.clientLeft;
    const innerLeft = asideRect.left + borderLeft;
    const innerWidth = aside.clientWidth > 0 ? aside.clientWidth : asideRect.width - borderLeft * 2;
    // Borderless Duo places the 1px vertical divider hairline on the trailing
    // seam; step back 1px so the native list never covers it.
    const seamClearance = borderLeft === 0 ? 1 : 0;
    const width = Math.round(innerWidth) - seamClearance;
    const inset = Math.max(0, Math.round(rect.left - innerLeft));
    if (width > 0) {
      return {
        left: Math.round(innerLeft),
        top: Math.round(rect.top),
        width,
        height: Math.round(rect.height),
        ...(inset > 0 ? { inset } : {}),
      };
    }
  }
  return {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function framesEqual(a: ChatListFrame | null, b: ChatListFrame | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height &&
    (a.inset ?? 0) === (b.inset ?? 0)
  );
}

/** Sends the list to native while the page is on its stack, and routes its
 *  events back; removes it when the page goes. */
function useChatListSurface(input: {
  framed?: boolean;
  viewportRef?: RefObject<HTMLDivElement | null>;
  style: ChatListState["style"];
  filters: ChatListState["filters"];
  filterMenu?: ChatListState["filterMenu"];
  footerAction?: ChatListState["footerAction"];
  sections: ChatListSection[];
  loading: boolean;
  onEvent: (event: ChatListEvent) => void;
}): void {
  const chatList = getPlatform().chatList!;
  const framed = input.framed === true;
  // Wide framed sidebars stay alive across channel / Saved / Archived switches
  // on the same tab. Using an unscoped key keeps one native ChatListView mounted
  // instead of tearing it down and recreating it on every page-id change.
  const scopedKey = usePageOverlayKey("chat-list");
  const key = framed ? "chat-list" : scopedKey;
  const pageLive = usePageLive();
  const covered = useStreamCovered();
  const locale = useLocale();
  const { appearance } = useAppearance();
  const sidebarLayout = useSidebarLayoutOptional();
  const [frame, setFrame] = useState<ChatListFrame | null>(null);
  const syncedOnce = useRef(false);
  const onEvent = useRef(input.onEvent);
  onEvent.current = input.onEvent;

  const sidebarOpen = !framed || sidebarLayout === null || sidebarLayout.pane.visible;
  const sidebarSettled = !framed || sidebarLayout === null || !sidebarLayout.pane.transitioning;

  useLayoutEffect(() => {
    if (!framed) {
      setFrame(null);
      return;
    }
    const el = input.viewportRef?.current;
    if (!el) {
      setFrame(null);
      return;
    }
    const measure = () => {
      const next = measureFrame(el);
      setFrame((prev) => (framesEqual(prev, next) ? prev : next));
    };
    const stopGeometry = observePaneGeometry(el, measure);
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") {
      return stopGeometry;
    }
    // Re-measure when native bar insets, vertical-bar side, or fold state shift the
    // sidebar's origin without changing its own width/height.
    const rootObserver = new MutationObserver(measure);
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-vertical-bar", "data-layout", "data-fold", "style"],
    });
    return () => {
      stopGeometry();
      rootObserver.disconnect();
    };
  }, [framed, input.viewportRef, sidebarOpen, sidebarSettled, input.style]);

  const background = readPageBackground(appearance.theme);
  const ownsPageStack = Boolean(getPlatform().navigation?.ownsPageStack);
  const baseVisible = (pageLive || ownsPageStack) && !(pageLive && covered);
  const visible = framed
    ? baseVisible && sidebarOpen && sidebarSettled && frame !== null
    : baseVisible;
  const state: ChatListState = {
    key,
    visible,
    ...(framed ? { frame } : {}),
    style: input.style,
    filters: input.filters,
    ...(input.filterMenu ? { filterMenu: input.filterMenu } : {}),
    ...(input.footerAction ? { footerAction: input.footerAction } : {}),
    sections: input.sections,
    loading: input.loading,
    background,
    copy: {
      unread: t("ui.unread"),
      muted: t("ui.muted"),
      starred: t("chat.starred2"),
      thread: t("chat.inAThread"),
      loading: t("chat.loadingConversations"),
    },
  };
  // Rows are rebuilt on every render; only a change in what they say is sent.
  const serialized = JSON.stringify(state);

  useEffect(() => {
    void locale;
    // Wait until the wide sidebar pane has been measured so the list never
    // installs full-screen over the adjacent conversation on frame 0.
    if (framed && frame === null && !syncedOnce.current) {
      return;
    }
    syncedOnce.current = true;
    void chatList.sync(JSON.parse(serialized) as ChatListState);
  }, [chatList, serialized, locale, framed, frame]);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void chatList
      .subscribe((event) => {
        if (event.key === key) {
          onEvent.current(event);
        }
      })
      .then((off) => {
        if (disposed) {
          off();
        } else {
          unsubscribe = off;
        }
      });

    return () => {
      disposed = true;
      unsubscribe?.();
      void chatList.remove(key);
    };
  }, [chatList, key]);
}

function readPageBackground(theme: string): string | undefined {
  void theme;
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") {
    return undefined;
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue("--bg-base").trim();
  return value || undefined;
}

function treeSectionState(
  section: TreeSection,
  agentsById: ReadonlyMap<string, AgentDto> | undefined,
  selectedConversationId: string | null,
): ChatListSection {
  return {
    id: section.id,
    header: {
      title: section.title,
      avatar:
        section.workspace && isAgentSpace(section.workspace)
          ? ownerAvatar(section.workspace, agentsById)
          : undefined,
      collapsible: true,
      expanded: section.expanded,
      unread: section.header && section.header.unread > 0 ? section.header.unread : undefined,
      active: section.header?.active ?? false,
      muted: section.header?.muted ?? false,
      menu: section.workspace !== null,
      actions: [],
    },
    rows: section.lines.map((line) => treeRowState(line, selectedConversationId)),
    placeholder:
      section.placeholder === "loading"
        ? { loading: true }
        : section.placeholder === "empty"
          ? { text: emptyText(section.kind) }
          : undefined,
  };
}

function emptyText(kind: TreeSection["kind"]): string {
  if (kind === "starred") {
    return t("chat.noStarredConversations");
  }
  if (kind === "direct-messages") {
    return t("chat.noDirectMessages");
  }

  return t("chat.noChannels");
}

function treeRowState(line: TreeLine, selectedConversationId: string | null): ChatListRow {
  return {
    id: line.id,
    title: line.title,
    badge: badgeState(line.badge),
    muted: line.muted,
    pinned: false,
    ...(selectedConversationId !== null && line.id === selectedConversationId
      ? { selected: true }
      : {}),
    ...(line.face.kind === "channel"
      ? { glyph: iconMarkup(line.face.visibility === "private" ? LockIcon : HashIcon) }
      : {
          avatar: personAvatar(line.face.counterpart.label, line.face.avatarUrl),
          marker: line.face.counterpart.isDeleted ? t("messages.deleted") : undefined,
        }),
  };
}

function recentRowState(row: RecentRow, selectedConversationId: string | null): ChatListRow {
  return {
    id: row.id,
    title: row.title,
    subtitle: row.kind === "channel" ? row.workspaceName : undefined,
    preview: row.latest
      ? { text: row.preview, sender: row.senderLabel ?? undefined, thread: row.thread !== null }
      : undefined,
    time: row.timeLabel || undefined,
    badge: badgeState(row.badge),
    muted: row.kind === "channel" && row.muted,
    pinned: row.pinned,
    ...(selectedConversationId !== null && row.id === selectedConversationId
      ? { selected: true }
      : {}),
    avatar:
      row.kind === "channel"
        ? { initial: channelInitial(row.title), tone: channelTone(row.id), shape: "rounded" }
        : personAvatar(
            row.title,
            row.endpoint.status === "active" ? row.endpoint.avatar_url : null,
          ),
  };
}

function badgeState(badge: RowBadge | null): ChatListRow["badge"] {
  return badge ? { tier: badge.tier, count: badge.count } : undefined;
}

function personAvatar(label: string, image: string | null): ChatListAvatar {
  return {
    image: image ?? undefined,
    initial: channelInitial(label),
    shape: "circle",
  };
}

function ownerAvatar(
  workspace: WorkspaceItem,
  agentsById: ReadonlyMap<string, AgentDto> | undefined,
): ChatListAvatar | undefined {
  const agent = workspace.owner_agent_id ? agentsById?.get(workspace.owner_agent_id) : undefined;
  if (!agent) {
    return undefined;
  }

  return personAvatar(agent.display_name || agent.name, agent.avatar_url);
}

function lineMenuTarget(line: TreeLine, starred: boolean): RowMenuTarget {
  if (line.face.kind === "counterpart" || line.workspaceId === null) {
    return { kind: "direct", id: line.id, starred };
  }

  return {
    kind: "channel",
    id: line.id,
    workspaceId: line.workspaceId,
    title: line.title,
    rosterPolicy: line.face.rosterPolicy,
    membership: line.face.membership,
    archived: line.face.archived,
    starred,
  };
}

function recentMenuTarget(row: RecentRow): RowMenuTarget {
  if (row.kind === "direct") {
    return { kind: "direct", id: row.id, starred: row.pinned };
  }

  return {
    kind: "channel",
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    rosterPolicy: row.rosterPolicy,
    membership: "member",
    archived: false,
    starred: row.pinned,
  };
}

/** Mounted for one long press: reads what the menu needs, shows the platform
 *  menu once it is known, runs the choice, then unmounts. */
function ChatListMenu(
  props: NativeChatListProps & { target: MenuTarget | null; onDone: () => void },
): JSX.Element | null {
  const { target } = props;
  if (!target) {
    return null;
  }

  const point = { x: target.x, y: target.y };
  if (target.kind === "project") {
    return (
      <ProjectMenu
        key={`${target.workspace.id}:${target.x}:${target.y}`}
        workspace={target.workspace}
        point={point}
        onCreateChannel={props.onCreateChannel}
        onOpenWorkspaceSettings={props.onOpenWorkspaceSettings}
        onDone={props.onDone}
      />
    );
  }

  return target.row.kind === "channel" ? (
    <ChannelMenu
      key={`${target.row.id}:${target.x}:${target.y}`}
      row={target.row}
      point={point}
      onDone={props.onDone}
    />
  ) : (
    <DirectMenu
      key={`${target.row.id}:${target.x}:${target.y}`}
      row={target.row}
      point={point}
      onDone={props.onDone}
    />
  );
}

/** Shows `sections` once `ready`, runs the chosen entry, and reports the menu
 *  closed unless the choice keeps it open (a confirmation). */
function useShowMenu(
  sections: MenuSections,
  ready: boolean,
  point: { x: number; y: number },
  onClosed: (chosen: string | null) => void,
): void {
  const latest = useRef({ sections, point, onClosed });
  latest.current = { sections, point, onClosed };
  const shown = useRef(false);

  useEffect(() => {
    const menu = getPlatform().contextMenu;
    if (!ready || shown.current) {
      return;
    }
    shown.current = true;
    if (!menu) {
      latest.current.onClosed(null);
      return;
    }

    void menu
      .show({
        point: latest.current.point,
        reactions: [],
        sections: nativeMenuSections(latest.current.sections),
      })
      .then((choice) => {
        const id = choice?.kind === "item" ? choice.id : null;
        if (id) {
          findMenuEntry(latest.current.sections, id)?.run?.();
        }
        latest.current.onClosed(id);
      })
      .catch(() => latest.current.onClosed(null));
  }, [ready]);
}

function ChannelMenu(props: {
  row: Extract<RowMenuTarget, { kind: "channel" }>;
  point: { x: number; y: number };
  onDone: () => void;
}): null {
  const { row } = props;
  const detail = useChannelDetail(row.id, row.membership === "unknown");
  const modes = useWorkspaceAttentionModes(row.rosterPolicy === "open" ? row.workspaceId : null);
  const star = useStarChannel(row.workspaceId);
  const archive = useArchiveChannel(row.workspaceId);
  const join = useJoinChannel(row.workspaceId);
  const setAttention = useSetChannelAttentionPreference(row.id);

  const membership =
    row.membership === "unknown"
      ? deriveChannelMembership({ is_member: detail.data?.is_member })
      : row.membership;
  const isArchived = row.archived ?? detail.data?.channel.archived_at != null;
  const attention = modes.data?.channels.find((c) => c.conversation_id === row.id);
  const sections = channelRowMenuSections({
    title: row.title,
    rosterPolicy: row.rosterPolicy,
    membership,
    isArchived,
    starred: row.starred,
    attentionMode: attention?.mode,
    workspaceMuted: modes.data?.muted,
    onStar: () => star.mutate({ channelId: row.id, starred: !row.starred }),
    onArchive: () =>
      archive.mutate({ channelId: row.id, archived: !isArchived, workspaceId: row.workspaceId }),
    archivePending: archive.isPending,
    onSetAttention: (mode) => setAttention.mutate(mode),
    onJoin: () => join.mutate(row.id),
  });
  const ready =
    (row.membership !== "unknown" || !detail.isLoading) &&
    (row.rosterPolicy !== "open" || !modes.isLoading);

  useShowMenu(sections, ready, props.point, props.onDone);

  return null;
}

function DirectMenu(props: {
  row: Extract<RowMenuTarget, { kind: "direct" }>;
  point: { x: number; y: number };
  onDone: () => void;
}): null {
  const star = useStarDirectPair();
  const sections = directPairMenuSections(props.row.starred, () =>
    star.mutate({ conversationId: props.row.id, starred: !props.row.starred }),
  );

  useShowMenu(sections, true, props.point, props.onDone);

  return null;
}

function ProjectMenu(props: {
  workspace: WorkspaceItem;
  point: { x: number; y: number };
  onCreateChannel: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  onDone: () => void;
}): JSX.Element | null {
  const { workspace } = props;
  const [confirmingLeave, setConfirmingLeave] = useState(false);

  const muteable = canMuteWorkspace(workspace);
  const leaveable = canLeaveWorkspaceRow(workspace);
  const [payload] = useChannelPayloadsAcrossWorkspaces([workspace.id]);
  const setSortMode = useSetSortMode();
  const mutePreference = useWorkspaceAttentionPreference(muteable ? workspace.id : null);
  const setMute = useSetWorkspaceAttentionPreference(workspace.id);
  const members = useWorkspaceMemberLists(leaveable ? workspace.id : null);

  const mute = resolveWorkspaceMuteToggle(mutePreference.data?.muted);
  const sections = projectMenuSections({
    onCreateChannel: () => props.onCreateChannel(workspace.id),
    sortMode: sortModeOf(payload?.data?.viewerSort),
    onSortMode: (mode) => setSortMode.mutate({ list_key: `channels:${workspace.id}`, mode }),
    onOpenSettings: isAgentSpace(workspace)
      ? undefined
      : () => props.onOpenWorkspaceSettings(workspace.id),
    mute: muteable ? { ...mute, run: (next) => setMute.mutate(next) } : undefined,
    onLeave:
      leaveable && canLeaveWorkspace(members.data?.viewerRole ?? null)
        ? () => setConfirmingLeave(true)
        : undefined,
  });
  const ready =
    !payload?.isLoading &&
    (!muteable || !mutePreference.isLoading) &&
    (!leaveable || !members.isLoading);

  useShowMenu(sections, ready, props.point, (chosen) => {
    if (chosen !== "leave") {
      props.onDone();
    }
  });

  if (!confirmingLeave) {
    return null;
  }

  return (
    <LeaveWorkspaceConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          props.onDone();
        }
      }}
      workspaceId={workspace.id}
      workspaceName={workspace.name}
    />
  );
}
