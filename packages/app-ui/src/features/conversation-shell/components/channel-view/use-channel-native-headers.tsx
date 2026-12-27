import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  ChannelHeaderAction,
  ChannelHeaderMemberPickerState,
  ChannelHeaderState,
  ChannelHeaderTab,
} from "@silverhand/client";
import type { ConversationAgentRuntimeDto, DirectPairCounterpart } from "@silverhand/shared";
import { NativeChannelHeader } from "@/components/layout/native-channel-header";
import {
  iconMarkup,
  useNativeBar,
  useNativeBarPlatform,
  type PageBarDeclaration,
} from "@/components/layout/native-page-bar";
import { focusAgentSideSection } from "@/features/agents/components/agent-view";
import { channelInitial } from "@/features/conversations/components/channel-avatar";
import type { ConversationPaneCapabilities } from "@/features/conversations/pane-mode";
import {
  isFileLikeTab,
  isPanelTabKind,
  isRemovable,
  tabKey,
  type PanelTabKind,
  type Tab,
} from "@/features/conversation-shell/model/conversation-tabs";
import {
  AttachmentIcon,
  CloseIcon,
  FilterIcon,
  HashIcon,
  LayersIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  TaskIcon,
  ThreadIcon,
} from "@/icons";
import { t, useLocale } from "@/lib/i18n";
import { getPlatform } from "@/platform";
import { NativeAddMemberPickerSync, useNativeHeaderMembers } from "./channel-native-header-members";
import type { ChannelTasksBarActions } from "./channel-tasks-tab";
import { useHeaderIdentityIcon } from "./conversation-header-identity";
import { panelPresentation, tabPresentation } from "./conversation-tab-bar";

export interface UseChannelNativeHeadersInput {
  compact: boolean;
  conversationId: string;
  conversationTitle: string;
  showThreadHeader: boolean;
  parentTitle: string | null | undefined;
  headerIdentity: ConversationPaneCapabilities["headerIdentity"];
  counterpart: DirectPairCounterpart | null;
  canOpenSettings: boolean;
  settingsActive: boolean;
  isArchived: boolean;
  closed: boolean;
  findAvailable: boolean;
  allowMemberEffects: boolean;
  hasFollowedThreadUnread: boolean;
  threadsListActive: boolean;
  filesListActive: boolean;
  artifactsListActive: boolean;
  tasksListActive: boolean;
  closeLabel: string;
  viewTabsShown: boolean;
  tabs: readonly Tab[];
  activeTabKey: string;
  setActiveTab: (key: string) => void;
  closeTab: (key: string) => void;
  reorderTabs: (from: number, to: number) => void;
  addablePanels: readonly PanelTabKind[];
  hasRosterTarget: boolean;
  channelAgentRuntime: readonly ConversationAgentRuntimeDto[] | undefined;
  addMemberWorkspaceId: string | null;
  anchorMessageId: string | null | undefined;
  openChannelSearch: () => void;
  onToggleThreadsList?: () => void;
  onToggleFilesList?: () => void;
  onToggleArtifactsList?: () => void;
  onToggleTasksList?: () => void;
  onCloseChild?: () => void;
  onJumpToOriginal?: (messageId: string) => void;
  onAddPanel: (panel: PanelTabKind) => void;
  onOpenChannelSettings: (id: string) => void;
  onCloseChannelSettings: () => void;
  onOpenAgentPanel: (id: string) => void;
  onOpenHumanPanel: (id: string) => void;
}

export interface ChannelNativeHeadersResult {
  /** Compact iOS `PageBar` owns the header. */
  compactNative: boolean;
  /** Wide iOS `ChannelHeader` owns the header. */
  wideNative: boolean;
  /** Either native header is active (so the web `<header>` and web tab strip step aside). */
  anyNative: boolean;
  /** Element to render inside `<FloatingPaneChrome>` when `anyNative` is true. */
  chrome: ReactNode;
  /** Callback passed to `ChannelTasksTab` so compact iOS surfaces task filter/create buttons. */
  setTaskBar: (actions: ChannelTasksBarActions | null) => void;
}

/**
 * Owns both iOS native conversation header projections for `ChannelView`:
 * - Compact iPhone: pushes a `PageBarDeclaration` to UIKit `UINavigationBar` / `PageBar`.
 * - Wide iPad / open Duo: pushes a `ChannelHeaderState` (title, member avatars,
 *   add-member popover, actions, view tabs) to UIKit `SilverhandChannelHeader`.
 *
 * On desktop Electron/Web both native capabilities are absent, so `anyNative`
 * is `false` and `ChannelView` renders the web `<header>` and `<ConversationTabBar>`.
 */
export function useChannelNativeHeaders(
  input: UseChannelNativeHeadersInput,
): ChannelNativeHeadersResult {
  const {
    compact,
    conversationId,
    conversationTitle,
    showThreadHeader,
    parentTitle,
    headerIdentity,
    counterpart,
    canOpenSettings,
    settingsActive,
    isArchived,
    closed,
    findAvailable,
    allowMemberEffects,
    hasFollowedThreadUnread,
    threadsListActive,
    filesListActive,
    artifactsListActive,
    tasksListActive,
    closeLabel,
    viewTabsShown,
    tabs,
    activeTabKey,
    setActiveTab,
    closeTab,
    reorderTabs,
    addablePanels,
    hasRosterTarget,
    channelAgentRuntime,
    addMemberWorkspaceId,
    anchorMessageId,
    openChannelSearch,
    onToggleThreadsList,
    onToggleFilesList,
    onToggleArtifactsList,
    onToggleTasksList,
    onCloseChild,
    onJumpToOriginal,
    onAddPanel,
    onOpenChannelSettings,
    onCloseChannelSettings,
    onOpenAgentPanel,
    onOpenHumanPanel,
  } = input;

  const locale = useLocale();
  const nativeBarAvailable = useNativeBarPlatform();
  const nativeTitle = showThreadHeader ? (parentTitle ?? conversationTitle) : conversationTitle;
  const nativeTitleIcon = useHeaderIdentityIcon(headerIdentity, counterpart);

  const openCounterpart =
    counterpart?.status === "active"
      ? counterpart.kind === "agent"
        ? {
            hint: t("conversationShell.opensActivity"),
            run: () => {
              focusAgentSideSection(counterpart.id, "activity");
              onOpenAgentPanel(counterpart.id);
            },
          }
        : {
            hint: t("conversationShell.opensProfile"),
            run: () => onOpenHumanPanel(counterpart.id),
          }
      : null;

  const titleAction = showThreadHeader
    ? null
    : canOpenSettings
      ? t("conversationShell.opensChannelSettings")
      : (openCounterpart?.hint ?? null);

  const [taskBar, setTaskBar] = useState<ChannelTasksBarActions | null>(null);

  const nativeBar = useMemo<PageBarDeclaration | null>(() => {
    void locale;
    if (!nativeBarAvailable) {
      return null;
    }

    const taskActions = taskBar
      ? [
          {
            id: "task-filter",
            label: t("tasks.filterTasks"),
            icon: iconMarkup(FilterIcon),
            dot: taskBar.filtered,
          },
          { id: "task-create", label: t("tasks.newTask"), icon: iconMarkup(PlusIcon) },
        ]
      : [];

    const actions = [
      findAvailable
        ? {
            id: "find",
            label: t("common.search"),
            accessibilityLabel: t("conversationShell.searchThisChannel"),
            icon: iconMarkup(SearchIcon),
          }
        : null,
      onToggleTasksList && allowMemberEffects
        ? {
            id: "tasks",
            label: t("conversationShell.tasks"),
            icon: iconMarkup(TaskIcon),
            selected: tasksListActive,
          }
        : null,
      onToggleThreadsList && allowMemberEffects
        ? {
            id: "threads",
            label: t("conversationShell.threads"),
            accessibilityLabel: hasFollowedThreadUnread
              ? t("conversationShell.threadsUnread")
              : undefined,
            icon: iconMarkup(ThreadIcon),
            selected: threadsListActive,
            dot: hasFollowedThreadUnread,
          }
        : null,
      onToggleFilesList && allowMemberEffects
        ? {
            id: "files",
            label: t("conversationShell.attachments"),
            icon: iconMarkup(AttachmentIcon),
            selected: filesListActive,
          }
        : null,
      onToggleArtifactsList && allowMemberEffects
        ? {
            id: "artifacts",
            label: t("conversationShell.artifacts"),
            icon: iconMarkup(LayersIcon),
            selected: artifactsListActive,
          }
        : null,
      onCloseChild ? { id: "close", label: closeLabel, icon: iconMarkup(CloseIcon) } : null,
    ].filter((action) => action !== null);

    return {
      title: nativeTitle,
      subtitle: isArchived
        ? t("common.archived")
        : closed
          ? t("conversationShell.closed")
          : showThreadHeader
            ? t("conversationShell.thread")
            : undefined,
      titleAction,
      titleIcon: showThreadHeader ? undefined : nativeTitleIcon,
      actions: [taskActions, actions].filter((group) => group.length > 0),
      overflow:
        taskActions.length + actions.length > 1
          ? { label: t("conversationShell.more"), icon: iconMarkup(MoreIcon) }
          : undefined,
      tabs: viewTabsShown
        ? tabs.map((tab) => {
            const key = tabKey(tab);
            const { icon, label } = tabPresentation(tab);
            const unread =
              tab.kind === "panel" && tab.panel === "threads" && hasFollowedThreadUnread;
            return {
              id: key,
              label,
              accessibilityLabel: unread ? `${label} (unread)` : undefined,
              icon: iconMarkup(icon),
              selected: key === activeTabKey,
              dot: unread,
              closeLabel: isRemovable(tab) ? t("conversationShell.remove") : null,
            };
          })
        : null,
      addTabs:
        viewTabsShown && addablePanels.length > 0
          ? {
              label: t("conversationShell.addAView"),
              items: addablePanels.map((panel) => ({
                id: panel,
                label: panelPresentation()[panel].label,
                icon: iconMarkup(panelPresentation()[panel].icon),
              })),
            }
          : null,
    };
  }, [
    locale,
    taskBar,
    nativeBarAvailable,
    nativeTitle,
    findAvailable,
    onToggleThreadsList,
    onToggleFilesList,
    onToggleArtifactsList,
    onToggleTasksList,
    onCloseChild,
    allowMemberEffects,
    hasFollowedThreadUnread,
    threadsListActive,
    filesListActive,
    artifactsListActive,
    tasksListActive,
    closeLabel,
    isArchived,
    closed,
    showThreadHeader,
    titleAction,
    nativeTitleIcon,
    viewTabsShown,
    tabs,
    activeTabKey,
    addablePanels,
  ]);

  const native = useNativeBar(nativeBar, {
    title: () => {
      if (canOpenSettings) {
        onOpenChannelSettings(conversationId);
      } else {
        openCounterpart?.run();
      }
    },
    action: ({ id }) => {
      if (id === "find") {
        openChannelSearch();
      } else if (id === "threads") {
        onToggleThreadsList?.();
      } else if (id === "tasks") {
        onToggleTasksList?.();
      } else if (id === "files") {
        onToggleFilesList?.();
      } else if (id === "artifacts") {
        onToggleArtifactsList?.();
      } else if (id === "close") {
        onCloseChild?.();
      } else if (id === "task-filter") {
        taskBar?.openFilters();
      } else if (id === "task-create") {
        taskBar?.create();
      }
    },
    tab: ({ id }) => setActiveTab(id),
    closeTab: ({ id }) => closeTab(id),
    moveTab: ({ id, to }) => {
      const from = tabs.findIndex((tab) => tabKey(tab) === id);
      if (from >= 0 && to >= 0 && to < tabs.length) {
        reorderTabs(from, to);
      }
    },
    addTab: ({ id }) => {
      if (isPanelTabKind(id)) {
        onAddPanel(id);
      }
    },
  });

  const compactNative = native.active;
  const wideNative = !compact && !compactNative && getPlatform().channelHeader !== undefined;
  const [nativeAddMemberOpen, setNativeAddMemberOpen] = useState(false);
  const [nativeAddMemberState, setNativeAddMemberState] = useState<
    ChannelHeaderMemberPickerState | undefined
  >(undefined);
  const nativeAddMemberPickRef = useRef<
    ((kind: "agent" | "human", id: string) => Promise<void>) | null
  >(null);

  useEffect(() => {
    setNativeAddMemberOpen(false);
    setNativeAddMemberState(undefined);
  }, [conversationId, addMemberWorkspaceId, wideNative]);

  const nativeHeaderMembers = useNativeHeaderMembers({
    enabled: wideNative && hasRosterTarget,
    channelId: conversationId,
    agentRuntime: channelAgentRuntime,
  });

  const wideHeaderIdentity = useMemo<ChannelHeaderState["identity"]>(() => {
    if (showThreadHeader) {
      return { kind: "glyph", icon: iconMarkup(ThreadIcon) };
    }
    if (headerIdentity === "counterpart" && counterpart) {
      return {
        kind: "avatar",
        ...(counterpart.status === "active" && counterpart.avatar_url
          ? { image: counterpart.avatar_url }
          : {}),
        initial: channelInitial(conversationTitle),
      };
    }
    if (headerIdentity === "channel_hash") {
      return { kind: "glyph", icon: iconMarkup(HashIcon) };
    }
    return { kind: "glyph", icon: "" };
  }, [showThreadHeader, headerIdentity, counterpart, conversationTitle]);

  const wideHeaderActions = useMemo<ChannelHeaderAction[]>(() => {
    void locale;
    const list: ChannelHeaderAction[] = [];
    if (findAvailable) {
      list.push({
        id: "find",
        label: t("conversationShell.searchThisChannel"),
        icon: iconMarkup(SearchIcon),
      });
    }
    if (onToggleTasksList && allowMemberEffects) {
      list.push({
        id: "tasks",
        label: t("conversationShell.tasks"),
        icon: iconMarkup(TaskIcon),
        selected: tasksListActive,
      });
    }
    if (onToggleThreadsList && allowMemberEffects) {
      list.push({
        id: "threads",
        label: hasFollowedThreadUnread
          ? t("conversationShell.threadsUnread")
          : t("conversationShell.threads"),
        icon: iconMarkup(ThreadIcon),
        selected: threadsListActive,
        dot: hasFollowedThreadUnread,
      });
    }
    if (onToggleFilesList && allowMemberEffects) {
      list.push({
        id: "files",
        label: t("conversationShell.attachments"),
        icon: iconMarkup(AttachmentIcon),
        selected: filesListActive,
      });
    }
    if (onToggleArtifactsList && allowMemberEffects) {
      list.push({
        id: "artifacts",
        label: t("conversationShell.artifacts"),
        icon: iconMarkup(LayersIcon),
        selected: artifactsListActive,
      });
    }
    if (canOpenSettings) {
      list.push({
        id: "settings",
        label: t("conversationShell.channelSettings"),
        icon: iconMarkup(SettingsIcon),
        selected: settingsActive,
      });
    }
    if (onCloseChild) {
      list.push({
        id: "close",
        label: closeLabel,
        icon: iconMarkup(CloseIcon),
      });
    }
    return list;
  }, [
    locale,
    findAvailable,
    onToggleThreadsList,
    allowMemberEffects,
    hasFollowedThreadUnread,
    threadsListActive,
    onToggleTasksList,
    tasksListActive,
    onToggleFilesList,
    filesListActive,
    onToggleArtifactsList,
    artifactsListActive,
    canOpenSettings,
    settingsActive,
    onCloseChild,
    closeLabel,
  ]);

  const wideHeaderTabs = useMemo<ChannelHeaderTab[] | undefined>(() => {
    void locale;
    if (!viewTabsShown) {
      return undefined;
    }
    return tabs.map((tab) => {
      const key = tabKey(tab);
      const { icon, label } = tabPresentation(tab);
      const unread = tab.kind === "panel" && tab.panel === "threads" && hasFollowedThreadUnread;
      return {
        id: key,
        label,
        icon: iconMarkup(icon),
        selected: key === activeTabKey,
        dot: unread,
        ...(isFileLikeTab(tab)
          ? { inlineCloseLabel: t("conversationShell.remove") }
          : isRemovable(tab)
            ? { removeLabel: t("conversationShell.remove") }
            : {}),
      };
    });
  }, [locale, viewTabsShown, tabs, activeTabKey, hasFollowedThreadUnread]);

  const wideHeaderAddTabs = useMemo(() => {
    void locale;
    if (!viewTabsShown || addablePanels.length === 0) {
      return undefined;
    }
    return {
      label: t("conversationShell.addAView"),
      items: addablePanels.map((panel) => ({
        id: panel,
        label: panelPresentation()[panel].label,
        icon: iconMarkup(panelPresentation()[panel].icon),
      })),
    };
  }, [locale, viewTabsShown, addablePanels]);

  const chrome: ReactNode = compactNative ? (
    native.clearance
  ) : wideNative ? (
    <>
      <NativeChannelHeader
        headerKey={`channel:${conversationId}`}
        identity={wideHeaderIdentity}
        title={nativeTitle}
        subtitle={
          !showThreadHeader && parentTitle
            ? t("conversationShell.threadOf", { title: parentTitle })
            : undefined
        }
        titleInteractive={!showThreadHeader && (openCounterpart !== null || canOpenSettings)}
        statusPill={
          isArchived
            ? { label: t("conversationShell.archived"), tone: "accent" }
            : closed
              ? { label: t("conversationShell.closed2"), tone: "neutral" }
              : undefined
        }
        linkAction={
          showThreadHeader && onJumpToOriginal && anchorMessageId
            ? { id: "jump-source", label: t("conversationShell.viewInChannel") }
            : undefined
        }
        members={nativeHeaderMembers.members}
        memberOverflowCount={nativeHeaderMembers.overflowCount}
        memberOverflowLabel={t("conversationShell.channelSettings")}
        addMemberLabel={addMemberWorkspaceId !== null ? t("conversations.addMember") : undefined}
        addMemberPicker={
          addMemberWorkspaceId !== null && nativeAddMemberOpen ? nativeAddMemberState : undefined
        }
        actions={wideHeaderActions}
        tabs={wideHeaderTabs}
        addTabs={wideHeaderAddTabs}
        onEvent={(event) => {
          if (event.kind === "title") {
            if (openCounterpart) {
              openCounterpart.run();
            } else if (canOpenSettings) {
              if (settingsActive) {
                onCloseChannelSettings();
              } else {
                onOpenChannelSettings(conversationId);
              }
            }
          } else if (event.kind === "member") {
            if (event.memberKind === "agent") {
              onOpenAgentPanel(event.id);
            } else {
              onOpenHumanPanel(event.id);
            }
          } else if (event.kind === "memberOverflow") {
            onOpenChannelSettings(conversationId);
          } else if (event.kind === "addMember") {
            setNativeAddMemberOpen((open) => !open);
          } else if (event.kind === "pickMember") {
            void nativeAddMemberPickRef.current?.(event.memberKind, event.id);
          } else if (event.kind === "dismissMemberPicker") {
            setNativeAddMemberOpen(false);
          } else if (event.kind === "linkAction" && event.id === "jump-source") {
            if (anchorMessageId) {
              onJumpToOriginal?.(anchorMessageId);
            }
          } else if (event.kind === "action") {
            if (event.id === "find") {
              openChannelSearch();
            } else if (event.id === "threads") {
              onToggleThreadsList?.();
            } else if (event.id === "tasks") {
              onToggleTasksList?.();
            } else if (event.id === "files") {
              onToggleFilesList?.();
            } else if (event.id === "artifacts") {
              onToggleArtifactsList?.();
            } else if (event.id === "settings") {
              if (settingsActive) {
                onCloseChannelSettings();
              } else {
                onOpenChannelSettings(conversationId);
              }
            } else if (event.id === "close") {
              onCloseChild?.();
            }
          } else if (event.kind === "tab") {
            setActiveTab(event.id);
          } else if (event.kind === "closeTab") {
            closeTab(event.id);
          } else if (event.kind === "addTab") {
            if (isPanelTabKind(event.id)) {
              onAddPanel(event.id);
            }
          }
        }}
      />
      {addMemberWorkspaceId !== null && nativeAddMemberOpen ? (
        <NativeAddMemberPickerSync
          workspaceId={addMemberWorkspaceId}
          conversationId={conversationId}
          pickRef={nativeAddMemberPickRef}
          onState={setNativeAddMemberState}
        />
      ) : null}
    </>
  ) : null;

  return {
    compactNative,
    wideNative,
    anyNative: compactNative || wideNative,
    chrome,
    setTaskBar,
  };
}
