import type {
  ChannelHeaderState,
  ChatListState,
  CreateAgentSheetState,
  CreateSheetState,
  DeleteAccountSheetState,
  DeleteComputerSheetState,
  JoinInviteSheetState,
  MePageState,
  MessageStreamSync,
  ModalSheetState,
  NavRailState,
  NewComputerSheetState,
  ProjectSettingsState,
} from "@silverhand/client";

/**
 * Single-source-of-truth contract fixtures for every `{ json: string }` bridge
 * method on `NativeBridge`. Each payload is type-checked via `satisfies` against
 * `@silverhand/client`, serialized into `apps/ios/ios/App/AppTests/Fixtures/bridge-contract-fixtures.json`,
 * and decoded by Swift's real `JSONDecoder` in `BridgeContractTests.swift`.
 */

const messageStreamMinimal = {
  key: "stream:min",
  base: 0,
  revision: 1,
} satisfies MessageStreamSync;

const messageStreamMaximal = {
  key: "stream:max",
  base: 4,
  revision: 5,
  chrome: {
    restAt: "bottom",
    palette: {
      dark: false,
      background: "#ffffff",
      elevated: "#f5f5f5",
      border: "#e5e5e5",
      textPrimary: "#111111",
      textSecondary: "#444444",
      textMuted: "#777777",
      ownBubble: "#111111",
      ownText: "#ffffff",
      otherSurface: "#f0f0f0",
      accent: "#2563eb",
      danger: "#dc2626",
      highlightFlash: "#fef08a",
    },
    wallpaper: {
      preset: "pets",
      tileSize: 340,
      patternColor: "#111111",
      patternOpacity: 0.0792,
    },
    edges: {
      hasMoreBefore: true,
      loadingBefore: false,
      hasMoreAfter: true,
      loadingAfter: true,
      isAtTail: false,
      hasNewerLiveGap: true,
      jumpToLatestLabel: "Jump to latest",
    },
    selection: {
      active: true,
      selectedIds: ["msg-1"],
    },
    loading: false,
    empty: {
      title: "No messages yet",
      description: "Send a message to start.",
    },
  },
  order: ["day-1", "unread-1", "msg-1", "sys-1", "cluster-1"],
  upserts: [
    { kind: "day_divider", id: "day-1", label: "Today" },
    { kind: "unread_divider", id: "unread-1", label: "New" },
    {
      kind: "message",
      id: "msg-1",
      v: "v1",
      message: {
        messageId: "msg-1",
        clientId: "client-1",
        state: "committed",
        failedLabel: "Failed",
        retryLabel: "Retry",
        isOwn: false,
        grouped: false,
        author: {
          kind: "agent",
          id: "agent-1",
          handle: "Norman",
          displayName: "Norman",
          avatarPath: "/api/avatars/agent-1.png",
          fallbackGlyph: "bot",
        },
        timeLabel: "11:20",
        editedLabel: "edited",
        content: "Hello @shiki in #general for #task:3221",
        taskReferences: "resolve",
        refs: {
          mentions: {
            shiki: { kind: "human", id: "user-1", label: "shiki" },
          },
          channels: {
            general: { id: "chan-1", title: "general" },
          },
          conversations: {
            "conv-1": { id: "conv-1", title: "ui polish" },
          },
          tasks: {
            "3221": {
              id: "task-3221",
              number: 3221,
              title: "Bridge contract tests",
              status: "in_progress",
              statusColor: "#3b82f6",
            },
          },
          locators: {
            "silverhand://workspace/silverhand/general": {
              kind: "channel",
              label: "silverhand / general",
              clickable: true,
              dimmed: false,
            },
          },
        },
        attachments: [
          {
            id: "att-1",
            kind: "image",
            filename: "preview.png",
            sizeLabel: "120 KB",
            mimeType: "image/png",
            width: 1200,
            height: 800,
            downloadPath: "/api/attachments/att-1",
          },
        ],
        reactions: [{ emoji: "👍", count: 2, reacted: true }],
        linkedTask: {
          id: "task-3221",
          number: 3221,
          title: "Bridge contract tests",
          status: "in_progress",
          statusColor: "#3b82f6",
          assigneeName: "Norman",
          canMutate: true,
        },
        options: {
          multi: false,
          disabled: false,
          items: [{ id: "opt-1", label: "Approve", selected: true, count: 1 }],
          otherLabel: "Other",
          otherPlaceholder: "Specify",
          answeredOther: "Ship it",
          answererLabel: "shiki",
          submitLabel: "Submit",
          withdrawLabel: "Withdraw",
          canWithdraw: true,
        },
        threadSummary: {
          rootMessageId: "msg-1",
          firstUnreadMessageId: "msg-2",
          countLabel: "3 replies",
          unreadLabel: "1 unread",
          lastReplyLabel: "2m ago",
          unread: true,
          participantAvatarPaths: ["/api/avatars/user-1.png"],
          previews: [
            {
              messageId: "msg-2",
              authorName: "shiki",
              authorAvatarPath: "/api/avatars/user-1.png",
              excerpt: "Looks good",
              attachmentLabel: "1 image",
            },
          ],
        },
        replyPreview: {
          authorName: "shiki",
          excerpt: "Original line",
          targetMessageId: "msg-0",
        },
      },
    },
    {
      kind: "system_row",
      id: "sys-1",
      systemRow: {
        layout: "inline",
        segments: [
          {
            text: "Norman",
            tone: "primary",
            action: { kind: "author", id: "agent-1", authorKind: "agent" },
          },
          {
            text: "in_progress",
            tone: "badge",
            badgeColor: "#3b82f6",
            action: { kind: "task", id: "task-3221" },
          },
        ],
        timeLabel: "11:20",
        taskEvent: {
          cubeKind: "in_progress",
          cubeColor: "#3b82f6",
          taskNumberLabel: "#3221",
          taskTitle: "Bridge contract tests",
          metaText: "moved to in_progress",
          degradedMetaText: "updated",
          taskId: "task-3221",
        },
        collapsibleMarkdown: {
          badgeLabel: "Summary",
          previewLine: "Completed checks",
          markdown: "- All checks passed",
          refs: {},
          defaultExpanded: false,
        },
      },
    },
    {
      kind: "activity_cluster",
      id: "cluster-1",
      cluster: {
        rows: [
          {
            layout: "info",
            segments: [{ text: "Joined channel", tone: "muted" }],
          },
        ],
      },
    },
  ],
  removes: ["msg-old"],
  scroll: {
    kind: "row",
    animated: true,
    id: "msg-1",
    align: "center",
    flash: true,
  },
} satisfies MessageStreamSync;

const chatListMinimal = {
  key: "chat-list",
  visible: true,
  style: "tree",
  filters: [],
  sections: [],
  loading: false,
  copy: {
    unread: "unread",
    muted: "muted",
    starred: "starred",
    thread: "thread",
    loading: "Loading",
  },
} satisfies ChatListState;

const chatListMaximal = {
  key: "chat-list",
  visible: true,
  dock: {
    visible: true,
    width: 280,
    minWidth: 230,
    maxWidth: 400,
    leading: 68,
    topInset: 0,
    bottom: 12,
    gap: 10,
    inset: 12,
    cornerRadius: 22,
    roundsTrailingCorners: true,
    borderWidth: 1,
    borderColor: "rgba(17, 23, 37, 0.07)",
    hairline: false,
    hairlineColor: "rgba(17, 23, 37, 0.11)",
    gripColor: "rgba(17, 23, 37, 0.28)",
  },
  style: "recent",
  filters: [
    { id: null, label: "All", selected: true },
    { id: "ws-1", label: "Silverhand", selected: false },
  ],
  filterMenu: {
    label: "More",
    active: true,
    items: [{ id: "saved", label: "Saved", icon: "bookmark", selected: false, count: "3" }],
  },
  sidebarHeader: {
    title: "Chats",
    actions: [
      { id: "unread-only", label: "Unread only", icon: "filter", active: true },
      { id: "create-workspace", label: "New project", icon: "plus" },
    ],
  },
  sections: [
    {
      id: "ws-1",
      header: {
        title: "Silverhand",
        avatar: { image: "/api/avatars/ws-1.png", initial: "S", tone: "#3b82f6", shape: "rounded" },
        collapsible: true,
        expanded: true,
        unread: 2,
        active: true,
        muted: false,
        menu: true,
        actions: [{ id: "create-channel", label: "New channel", icon: "plus" }],
      },
      rows: [
        {
          id: "conv-1",
          title: "ui polish",
          subtitle: "Silverhand",
          preview: { text: "Ready for review", sender: "Norman", thread: true },
          time: "11:20",
          badge: { tier: "loud", count: 2 },
          muted: false,
          pinned: true,
          selected: true,
          menu: true,
          glyph: "hash",
          avatar: { initial: "U", shape: "circle" },
          marker: "archived",
        },
      ],
    },
    {
      id: "empty-sec",
      rows: [],
      placeholder: { text: "No channels yet" },
    },
    {
      id: "loading-sec",
      rows: [],
      placeholder: { loading: true },
    },
  ],
  loading: false,
  background: "#ffffff",
  copy: {
    unread: "unread",
    muted: "muted",
    starred: "starred",
    thread: "thread",
    loading: "Loading",
  },
} satisfies ChatListState;

const mePageMinimal = {
  key: "me-page",
  visible: true,
  user: null,
  activity: null,
  rows: [],
} satisfies MePageState;

const mePageMaximal = {
  key: "me-page",
  visible: true,
  headerTitle: "Me",
  user: {
    displayName: "shiki",
    handle: "shiki",
    avatar: "/api/avatars/user-1.png",
    initial: "S",
    editLabel: "Edit",
  },
  activity: {
    status: "ready",
    total: "128",
    suffix: "messages in the last year",
    errorLabel: "Failed to load",
    retryLabel: "Retry",
    color: "#22c55e",
    cells: [
      {
        date: "2026-12-08",
        count: 14,
        level: 3,
        visible: true,
        label: "14 messages on Dec 8",
        month: "Dec",
      },
    ],
  },
  rows: [
    { id: "members", title: "Members", icon: "members", detail: "4" },
    { id: "computers", title: "Computers", icon: "computer", detail: "2" },
    { id: "join-invite", title: "Join via invite", icon: "invite-link" },
    { id: "settings", title: "Settings", icon: "settings" },
  ],
} satisfies MePageState;

const navRailMinimal = {
  visible: false,
  frame: { left: 0, top: 0, width: 68, height: 800 },
  items: [],
  palette: {
    background: "#f3f4f6",
    icon: "#6b7280",
    activeIcon: "#111827",
    activeFill: "#ffffff",
    dot: "#2563eb",
    itemRadius: 12,
  },
} satisfies NavRailState;

const navRailMaximal = {
  visible: true,
  frame: { left: 0, top: 24, width: 68, height: 960 },
  items: [
    { id: "chat", label: "Chats", icon: "chats", selected: true, dot: true, placement: "top" },
    { id: "settings", label: "Settings", icon: "settings", selected: false, placement: "bottom" },
  ],
  palette: {
    background: "#f3f4f6",
    icon: "#6b7280",
    activeIcon: "#111827",
    activeFill: "#ffffff",
    dot: "#2563eb",
    itemRadius: 18,
  },
} satisfies NavRailState;

const channelHeaderMinimal = {
  key: "ch-header:min",
  visible: true,
  frame: { left: 0, top: 0, width: 600, height: 56 },
  identity: { kind: "glyph", icon: "hash" },
  title: "general",
  actions: [],
  palette: {
    background: "#ffffff",
    border: "#e5e5e5",
    textPrimary: "#111111",
    textSecondary: "#444444",
    textMuted: "#777777",
    accent: "#2563eb",
    unread: "#ef4444",
    hoverFill: "#f3f4f6",
    badgeFill: "#f3f4f6",
    accentBadgeFill: "#dbeafe",
    topLeadingRadius: 22,
    topTrailingRadius: 22,
    borderWidth: 1,
  },
} satisfies ChannelHeaderState;

const channelHeaderMaximal = {
  key: "ch-header:max",
  visible: true,
  frame: { left: 360, top: 24, width: 720, height: 100 },
  backLabel: "Back",
  identity: { kind: "avatar", image: "/api/avatars/agent-1.png", initial: "N" },
  title: "Norman",
  subtitle: "Thread of ui polish",
  titleInteractive: true,
  titleMenu: [{ id: "settings", label: "Channel settings", icon: "settings" }],
  statusPill: { label: "Archived", tone: "accent" },
  linkAction: { id: "jump-source", label: "View in channel" },
  members: [
    {
      id: "agent-1",
      kind: "agent",
      label: "Norman",
      avatar: "/api/avatars/agent-1.png",
      initial: "N",
      statusColor: "#22c55e",
    },
  ],
  memberOverflowCount: 2,
  memberOverflowLabel: "Channel settings",
  addMemberLabel: "Add member",
  addMemberPicker: {
    title: "Add member",
    searchPlaceholder: "Search by name",
    noMatchesLabel: "No matches",
    loading: false,
    busy: false,
    emptyHint: "Everyone is in this channel",
    error: "Temporary error",
    groups: [
      {
        label: "Agents",
        items: [
          {
            id: "agent-2",
            kind: "agent",
            label: "Alice",
            handle: "Alice",
            avatar: "/api/avatars/agent-2.png",
            initial: "A",
          },
        ],
      },
    ],
  },
  actions: [
    { id: "find", label: "Search", icon: "search", selected: false, dot: false, disabled: false },
    { id: "threads", label: "Threads", icon: "thread", selected: true, dot: true },
  ],
  tabs: [
    { id: "chat", label: "Chat", icon: "chats", selected: true, dot: false },
    {
      id: "panel:threads",
      label: "Threads",
      icon: "thread",
      selected: false,
      dot: true,
      removeLabel: "Remove",
    },
    {
      id: "att:1",
      label: "spec.md",
      icon: "file",
      selected: false,
      inlineCloseLabel: "Remove",
    },
  ],
  addTabs: {
    label: "Add a view",
    items: [{ id: "attachments", label: "Attachments", icon: "attachment" }],
  },
  palette: {
    background: "#ffffff",
    border: "#e5e5e5",
    textPrimary: "#111111",
    textSecondary: "#444444",
    textMuted: "#777777",
    accent: "#2563eb",
    unread: "#ef4444",
    hoverFill: "#f3f4f6",
    badgeFill: "#f3f4f6",
    accentBadgeFill: "#dbeafe",
    topLeadingRadius: 22,
    topTrailingRadius: 22,
    borderWidth: 1,
  },
} satisfies ChannelHeaderState;

const createSheetMinimal = {
  kind: "new-project",
  title: "New project",
  cancelLabel: "Cancel",
  submitLabel: "Create",
  submittingLabel: "Creating...",
  submitting: false,
  canSubmit: false,
  nameField: {
    label: "Name",
    placeholder: "my-project",
    value: "",
  },
} satisfies CreateSheetState;

const createSheetMaximal = {
  kind: "new-task",
  title: "New task",
  subtitle: "Create a tracked unit of work",
  cancelLabel: "Cancel",
  submitLabel: "Create",
  submittingLabel: "Creating...",
  submitting: false,
  canSubmit: true,
  nameField: {
    label: "Title",
    placeholder: "Task title",
    value: "Bridge contract tests",
    maxLength: 200,
    checking: false,
    hint: { text: "Available", tone: "ok" },
  },
  visibility: {
    label: "Visibility",
    selected: "private",
    options: [
      { id: "public", label: "Public", icon: "hash" },
      { id: "private", label: "Private", icon: "lock" },
    ],
  },
  members: {
    label: "Members",
    actionLabel: "Choose members",
    pickerTitle: "Members",
    searchPlaceholder: "Search members",
    emptyLabel: "No members",
    clearLabel: "Clear all",
    doneLabel: "Done",
    candidates: [
      {
        id: "agent-1",
        name: "Norman",
        handle: "Norman",
        group: "Agents",
        avatar: { image: "/api/avatars/agent-1.png", initial: "N" },
      },
    ],
    selectedIds: ["agent-1"],
  },
  channelPicker: {
    label: "Channel",
    placeholder: "Select channel",
    pickerTitle: "Choose channel",
    searchPlaceholder: "Search channels",
    emptyLabel: "No channels",
    selectedId: "chan-1",
    options: [{ id: "chan-1", label: "ui polish", group: "Silverhand" }],
  },
  descriptionField: {
    label: "Description",
    placeholder: "Optional details",
    value: "Add TS -> Swift JSON round-trip fixtures.",
    maxLength: 4000,
  },
  error: "Temporary error",
} satisfies CreateSheetState;

const projectSettingsMinimal = {
  workspaceId: "ws-1",
  title: "Project Settings",
  doneLabel: "Done",
  initialSection: "general",
  general: {
    sectionLabel: "General",
    nameLabel: "Name",
    namePlaceholder: "my-project",
    name: "Silverhand",
    nameEditable: false,
    saveLabel: "Save",
    savingLabel: "Saving...",
    renamePending: false,
  },
} satisfies ProjectSettingsState;

const projectSettingsMaximal = {
  workspaceId: "ws-1",
  title: "Project Settings",
  doneLabel: "Done",
  initialSection: "agents",
  focusAgentId: "agent-1",
  general: {
    sectionLabel: "General",
    nameLabel: "Name",
    namePlaceholder: "my-project",
    name: "Silverhand",
    nameEditable: true,
    nameFootnote: "An agent space cannot be renamed.",
    saveLabel: "Save",
    savingLabel: "Saving...",
    renamePending: false,
    renameError: "Name already exists",
    archive: {
      buttonLabel: "Archive project",
      pendingLabel: "Working...",
      pending: false,
    },
    deleteAction: {
      buttonLabel: "Delete project",
      pendingLabel: "Deleting...",
      pending: false,
      confirm: {
        title: "Delete project",
        message: "This cannot be undone.",
        confirmLabel: "Delete permanently",
        cancelLabel: "Cancel",
        destructive: true,
      },
    },
    leaveAction: {
      buttonLabel: "Leave project",
      pendingLabel: "Leaving...",
      pending: false,
      confirm: {
        title: "Leave Silverhand?",
        message: "You leave this project.",
        confirmLabel: "Leave project",
        cancelLabel: "Cancel",
        destructive: false,
      },
    },
  },
  members: {
    navLabel: "Members",
    title: "Members",
    emptyLabel: "No members yet",
    loading: false,
    removeLabel: "Remove",
    removePending: false,
    items: [
      {
        id: "agent-1",
        kind: "agent",
        name: "Norman",
        handle: "Norman",
        canRemove: true,
        avatar: { image: "/api/avatars/agent-1.png", initial: "N" },
      },
      {
        id: "user-1",
        kind: "human",
        name: "shiki",
        handle: "shiki",
        roleLabel: "Owner",
        canRemove: false,
        avatar: { initial: "S" },
      },
    ],
    add: {
      buttonLabel: "Add member",
      pickerTitle: "Add member",
      searchPlaceholder: "Search members",
      emptyLabel: "Everyone is already in this project",
      pending: false,
      candidates: [
        {
          id: "agent-2",
          kind: "agent",
          name: "Alice",
          handle: "Alice",
          group: "Agents",
          avatar: { initial: "A" },
        },
      ],
    },
    error: "Could not add member",
  },
  invites: {
    navLabel: "Invite link",
    title: "Invite link",
    createLabel: "New link",
    emptyLabel: "No invite links",
    loading: false,
    createPending: false,
    updatePending: false,
    revokePending: false,
    copyLabel: "Copy",
    copiedLabel: "Invite link copied",
    editLabel: "Edit",
    revokeLabel: "Revoke",
    expiryLabel: "Expiration",
    expiryOptions: [
      { value: "never", label: "Never" },
      { value: "1d", label: "1 day" },
      { value: "7d", label: "7 days" },
      { value: "30d", label: "30 days" },
    ],
    maxUsesLabel: "Max uses",
    maxUsesPlaceholder: "Unlimited",
    saveLabel: "Save",
    savingLabel: "Saving…",
    cancelLabel: "Cancel",
    revokeConfirm: {
      title: "Revoke this invite link?",
      message: "Anyone with this link will no longer be able to join.",
      confirmLabel: "Revoke",
      cancelLabel: "Cancel",
      destructive: true,
    },
    items: [
      {
        id: "inv-1",
        url: "https://api.silverhand.build/invite/abc123",
        displayUrl: "api.silverhand.build/invite/abc123",
        expiryLabel: "Never expires",
        expired: false,
        usesLabel: "Unlimited",
        exhausted: false,
        expiryPreset: "never",
      },
      {
        id: "inv-2",
        url: "https://api.silverhand.build/invite/xyz789",
        displayUrl: "api.silverhand.build/invite/xyz789",
        expiryLabel: "Expires Dec 30",
        expired: false,
        usesLabel: "2 / 5 uses",
        exhausted: false,
        expiryPreset: "keep",
        maxUses: 5,
      },
    ],
    error: "Could not create invite link",
  },
  permissions: {
    sectionLabel: "Permission",
    agentsNavLabel: "Agents",
    humansNavLabel: "Humans",
    agentsTitle: "Agents",
    humansTitle: "Humans",
    agentsEmptyLabel: "No agents",
    humansEmptyLabel: "No people",
    loading: false,
    loadError: "Failed to load",
    retryLabel: "Retry",
    readOnlyAgentNotice: "Read-only",
    readOnlyHumanNotice: "Read-only for member",
    saveLabel: "Save",
    savingLabel: "Saving...",
    cancelLabel: "Cancel",
    capabilitySaving: false,
    capabilityError: "Save failed",
    capabilityNotice: "Saved",
    capabilityGroups: [
      {
        id: "messaging",
        label: "Messaging",
        items: [
          { key: "message.send", label: "Send messages", hint: "Post replies", highlighted: true },
        ],
      },
    ],
    agents: [
      {
        id: "agent-1",
        name: "Norman",
        handle: "Norman",
        avatar: { image: "/api/avatars/agent-1.png", initial: "N" },
        canEdit: true,
        loading: false,
        loadError: undefined,
        granted: ["message.send"],
        summary: "1 / 10",
      },
    ],
    selectedAgentId: "agent-1",
    humans: {
      viewerIsOwner: true,
      pending: false,
      error: "Role save failed",
      notice: "Updated",
      roleOptions: [
        { value: "admin", label: "Admin" },
        { value: "member", label: "Member" },
      ],
      transferLabel: "Transfer ownership",
      items: [
        {
          userId: "user-2",
          name: "Alex",
          handle: "alex",
          avatar: { initial: "A" },
          role: "admin",
          roleLabel: "Admin",
          editable: true,
          transferConfirm: {
            title: "Transfer ownership to Alex?",
            message: "You will become an admin.",
            confirmLabel: "Transfer ownership",
            cancelLabel: "Cancel",
            destructive: false,
          },
        },
      ],
    },
  },
} satisfies ProjectSettingsState;

const modalCreateAgentMinimal = {
  kind: "create-agent",
  title: "New agent",
  cancelLabel: "Cancel",
  submitLabel: "Create",
  submittingLabel: "Creating...",
  submitting: false,
  canSubmit: false,
  computer: {
    label: "Computer",
    placeholder: "Select computer",
    emptyLabel: "No computers available",
    options: [],
  },
  nameField: {
    label: "Name",
    placeholder: "agent-name",
    value: "",
  },
  sessionModel: {
    label: "Session",
    selected: "agent",
    description: "One continuous session per agent.",
    options: [
      { id: "agent", label: "Agent" },
      { id: "conversation", label: "Conversation" },
    ],
  },
  runtime: {
    label: "Runtime",
    selected: "claude",
    detecting: false,
    detectingLabel: "Detecting...",
    recheckLabel: "Recheck",
    canRecheck: false,
    options: [],
  },
  model: {
    label: "Model",
    placeholder: "Default",
    value: "",
    refreshLabel: "Refresh",
    refreshing: false,
    canRefresh: false,
    pickerTitle: "Models",
    searchPlaceholder: "Search models",
    emptyLabel: "No models",
    suggestions: [],
  },
} satisfies CreateAgentSheetState;

const modalCreateAgentMaximal = {
  ...modalCreateAgentMinimal,
  canSubmit: true,
  error: "Agent name taken",
  computer: {
    label: "Computer",
    placeholder: "Select computer",
    emptyLabel: "No computers available",
    selectedId: "host-1",
    options: [
      { id: "host-1", label: "MacBook Pro", available: true },
      { id: "host-2", label: "Office Mini", available: false, unavailableLabel: "Offline" },
    ],
  },
  nameField: {
    label: "Name",
    placeholder: "agent-name",
    value: "Norman",
    checking: false,
    hint: { text: "Available", tone: "ok" },
  },
  runtime: {
    label: "Runtime",
    selected: "claude",
    detecting: false,
    detectingLabel: "Detecting...",
    recheckLabel: "Recheck",
    canRecheck: true,
    hint: "Installed on MacBook Pro",
    options: [
      { id: "claude", label: "Claude Code", disabled: false },
      { id: "codex", label: "Codex", disabled: true, disabledLabel: "Not installed" },
    ],
  },
  model: {
    label: "Model",
    placeholder: "Default",
    value: "claude-opus-4-6",
    refreshLabel: "Refresh",
    refreshing: false,
    canRefresh: true,
    pickerTitle: "Models",
    searchPlaceholder: "Search models",
    emptyLabel: "No models",
    suggestions: [{ id: "claude-opus-4-6", label: "Claude Opus 4.6" }],
  },
} satisfies CreateAgentSheetState;

const modalNewComputerMinimal = {
  kind: "new-computer",
  title: "New computer",
  cancelLabel: "Cancel",
  phase: "creating",
  creatingLabel: "Preparing...",
} satisfies NewComputerSheetState;

const modalNewComputerMaximal = {
  kind: "new-computer",
  title: "New computer",
  subtitle: "Connect a machine to run local agents",
  cancelLabel: "Cancel",
  phase: "naming",
  creatingLabel: "Preparing...",
  errorMessage: "Temporary error",
  waiting: {
    commandLabel: "Run on your computer",
    command: "silverhand daemon attach --token secret",
    maskedCommand: "silverhand daemon attach --token ••••••",
    revealLabel: "Reveal",
    hideLabel: "Hide",
    copyLabel: "Copy",
    copiedLabel: "Copied",
    revealOnceNotice: "Shown once",
    waitingLabel: "Waiting for connection...",
  },
  naming: {
    connectedText: "Connected from macbook.local",
    nameLabel: "Display name",
    namePlaceholder: "MacBook Pro",
    name: "MacBook Pro",
    nameError: "Invalid name",
    finalizeError: "Could not save",
    finishLabel: "Finish",
  },
} satisfies NewComputerSheetState;

const modalDeleteComputerMinimal = {
  kind: "delete-computer",
  title: "Delete computer",
  body: "Removes this computer from Silverhand.",
  cancelLabel: "Cancel",
  mode: "loading",
  confirmLabel: "Delete",
  confirmPendingLabel: "Deleting...",
  confirmDestructive: true,
  confirmDisabled: true,
  busy: false,
} satisfies DeleteComputerSheetState;

const modalDeleteComputerMaximal = {
  ...modalDeleteComputerMinimal,
  mode: "confirm",
  confirmDisabled: false,
  impact: {
    title: "Affected agents",
    agents: [{ id: "agent-1", name: "Norman", initial: "N" }],
  },
  error: "Delete failed",
} satisfies DeleteComputerSheetState;

const modalDeleteAccountMinimal = {
  kind: "delete-account",
  title: "Delete account",
  body: "This permanently removes your account.",
  cancelLabel: "Cancel",
  submitLabel: "Delete account",
  submittingLabel: "Deleting...",
  submitting: false,
} satisfies DeleteAccountSheetState;

const modalDeleteAccountMaximal = {
  ...modalDeleteAccountMinimal,
  error: "Incorrect password",
  blocked: {
    resolveFirstLabel: "Resolve these first",
    groups: [{ label: "Owned projects", items: ["Silverhand"] }],
  },
  form: {
    passwordLabel: "Password",
    handleLabel: "Handle",
    expectedHandle: "shiki",
  },
} satisfies DeleteAccountSheetState;

const modalJoinInviteMinimal = {
  kind: "join-invite",
  title: "Join via invite",
  cancelLabel: "Cancel",
  phase: "input",
  inputValue: "",
  continueLabel: "Continue",
  checkingLabel: "Checking invite...",
  submitting: false,
} satisfies JoinInviteSheetState;

const modalJoinInviteMaximal = {
  ...modalJoinInviteMinimal,
  phase: "preview",
  inputPlaceholder: "https://server/invite/... or code",
  inputValue: "https://chat.example.com/invite/abc123",
  preview: {
    scopeKind: "conversation",
    badge: "Channel invite",
    headline: "design-review",
    isPrivate: true,
    context: "in Silverhand",
    inviter: {
      label: "Invited by shiki",
      initial: "S",
      avatarUrl: "https://chat.example.com/api/invites/abc123/avatar?v=1",
    },
  },
  serverSwitchWarning: "This invite belongs to chat.example.com. Switch servers to continue?",
  primaryLabel: "Switch server & continue",
  primaryPendingLabel: "Switching server...",
  error: "Invite link expired.",
} satisfies JoinInviteSheetState;

export interface BridgeContractFixtureSet<T> {
  minimal: T[];
  maximal: T[];
}

export const BRIDGE_CONTRACT_FIXTURES = {
  messageStreamSync: {
    minimal: [messageStreamMinimal],
    maximal: [messageStreamMaximal],
  } satisfies BridgeContractFixtureSet<MessageStreamSync>,
  chatListSync: {
    minimal: [chatListMinimal],
    maximal: [chatListMaximal],
  } satisfies BridgeContractFixtureSet<ChatListState>,
  mePageSync: {
    minimal: [mePageMinimal],
    maximal: [mePageMaximal],
  } satisfies BridgeContractFixtureSet<MePageState>,
  navRailSync: {
    minimal: [navRailMinimal],
    maximal: [navRailMaximal],
  } satisfies BridgeContractFixtureSet<NavRailState>,
  channelHeaderSync: {
    minimal: [channelHeaderMinimal],
    maximal: [channelHeaderMaximal],
  } satisfies BridgeContractFixtureSet<ChannelHeaderState>,
  createSheetShow: {
    minimal: [createSheetMinimal],
    maximal: [createSheetMaximal],
  } satisfies BridgeContractFixtureSet<CreateSheetState>,
  projectSettingsSheetShow: {
    minimal: [projectSettingsMinimal],
    maximal: [projectSettingsMaximal],
  } satisfies BridgeContractFixtureSet<ProjectSettingsState>,
  modalSheetShow: {
    minimal: [
      modalCreateAgentMinimal,
      modalNewComputerMinimal,
      modalDeleteComputerMinimal,
      modalDeleteAccountMinimal,
      modalJoinInviteMinimal,
    ],
    maximal: [
      modalCreateAgentMaximal,
      modalNewComputerMaximal,
      modalDeleteComputerMaximal,
      modalDeleteAccountMaximal,
      modalJoinInviteMaximal,
    ],
  } satisfies BridgeContractFixtureSet<ModalSheetState>,
} as const;
