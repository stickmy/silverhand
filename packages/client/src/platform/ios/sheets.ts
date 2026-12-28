/** Native iOS sheets, menus, dialogs, and pickers driven by Web state. */

/** One action in a native context menu; `icon` is a compiled glyph identifier. */
export interface ContextMenuItem {
  id: string;
  label: string;
  icon: string;
  checked?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  /** Opens these groups as a submenu instead of being chosen itself. */
  children?: ContextMenuItem[][];
}
export interface ContextMenu {
  /** Where it was asked for, in viewport points; the menu opens beside it. */
  point: { x: number; y: number };
  /** A row of emoji above the actions. */
  reactions: { emoji: string; label: string }[];
  /** Groups of actions, divided from each other. */
  sections: ContextMenuItem[][];
}
export type ContextMenuChoice = { kind: "item"; id: string } | { kind: "react"; emoji: string };
/** A context menu the platform draws above everything on screen, native
 * overlays included. The UI owns the actions and every string. */
export interface ContextMenuCapability {
  /** Null when it was dismissed without a choice. */
  show(menu: ContextMenu): Promise<ContextMenuChoice | null>;
}

/** A native avatar editor over the shared part library. The UI owns storage: it
 *  passes the starting config and uploads what comes back. */
export interface AvatarMakerCapability {
  /** Null when the person closes the editor without choosing. */
  edit(input: { config: { parts: Record<string, number>; bg: number } }): Promise<{
    config: { parts: Record<string, number>; bg: number };
    pngBytes: Uint8Array<ArrayBuffer>;
  } | null>;
}

/** One choice in a filter sheet list. `group` heads a run of options; an
 *  `avatar` draws a picture (an image URL), or the label's initial without one. */
export interface FilterSheetOption {
  id: string;
  label: string;
  detail?: string;
  group?: string;
  avatar?: { image: string | null };
}
/** One filter: a row showing the chosen option that opens the full list. */
export interface FilterSheetField {
  id: string;
  label: string;
  options: FilterSheetOption[];
  selected: string;
  /** Under the list when it cannot offer every choice yet. */
  note?: string;
  searchPlaceholder?: string;
}
export interface FilterSheetState {
  title: string;
  doneLabel: string;
  fields: FilterSheetField[];
  /** Null while the filters are at their baseline. */
  resetLabel: string | null;
}
export type FilterSheetEvent =
  | { kind: "select"; field: string; option: string }
  | { kind: "reset" }
  | { kind: "dismiss" };
/** A native sheet of filters. The UI owns the filter state, the cascade between
 *  fields and every string: each pick comes back as an event, and the UI answers
 *  with the new state. */
export interface FilterSheetCapability {
  /** Shows the sheet, or updates the one showing. */
  show(state: FilterSheetState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: FilterSheetEvent) => void): Promise<() => void>;
}

/** A native modal confirmation alert (`UIAlertController` on iOS). */
export interface ConfirmDialogOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
}
export interface ConfirmDialogCapability {
  /** Resolves true when confirmed, false when cancelled or dismissed. */
  show(options: ConfirmDialogOptions): Promise<boolean>;
}

/** One selectable participant inside a native create sheet's member picker. */
export interface CreateSheetMember {
  /** Stable prefixed id (`agent:<id>` / `human:<id>`). */
  id: string;
  name: string;
  handle: string;
  /** Section heading (e.g. "Agents" / "Humans"), ordered by first appearance. */
  group: string;
  avatar?: {
    image?: string;
    initial: string;
  };
}

export interface CreateSheetVisibilityOption {
  id: string;
  label: string;
  /** Semantic glyph identifier in `Assets.xcassets/Glyphs`. */
  icon: string;
}

export interface CreateSheetChannelOption {
  id: string;
  label: string;
  /** Group section header (workspace name or agent space name), ordered by first appearance. */
  group: string;
}

export interface CreateSheetChannelPicker {
  label: string;
  placeholder: string;
  pickerTitle: string;
  searchPlaceholder: string;
  emptyLabel: string;
  selectedId: string;
  options: CreateSheetChannelOption[];
}

export interface CreateSheetDescriptionField {
  label: string;
  placeholder?: string;
  value: string;
  maxLength?: number;
}

/** Native SwiftUI form sheet for creating a project, channel, or task. The web
 *  page owns validation, candidate pools, API calls and copy; native keeps
 *  local text editing responsive and reports changes / submit / dismiss back. */
export interface CreateSheetState {
  kind: "new-project" | "new-channel" | "new-task" | "rename-artifact";
  title: string;
  subtitle?: string;
  cancelLabel: string;
  submitLabel: string;
  submittingLabel: string;
  submitting: boolean;
  canSubmit: boolean;
  nameField: {
    label: string;
    placeholder: string;
    value: string;
    maxLength?: number;
    checking?: boolean;
    hint?: { text: string; tone: "muted" | "error" | "ok" };
  };
  visibility?: {
    label: string;
    selected: string;
    options: CreateSheetVisibilityOption[];
  };
  members?: {
    label: string;
    actionLabel: string;
    pickerTitle: string;
    searchPlaceholder: string;
    emptyLabel: string;
    clearLabel: string;
    doneLabel: string;
    candidates: CreateSheetMember[];
    selectedIds: string[];
  };
  channelPicker?: CreateSheetChannelPicker;
  descriptionField?: CreateSheetDescriptionField;
  error?: string;
}

export type CreateSheetEvent =
  | { kind: "nameChange"; value: string }
  | { kind: "nameBlur" }
  | { kind: "visibilityChange"; id: string }
  | { kind: "membersChange"; ids: string[] }
  | { kind: "channelChange"; id: string }
  | { kind: "descriptionChange"; value: string }
  | { kind: "submit"; name: string; description?: string }
  | { kind: "dismiss" };

export interface CreateSheetCapability {
  show(state: CreateSheetState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: CreateSheetEvent) => void): Promise<() => void>;
}

export interface ProjectSettingsAvatar {
  image?: string;
  initial: string;
}

export interface ProjectSettingsConfirmCopy {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
}

export interface ProjectSettingsMemberRow {
  id: string;
  kind: "agent" | "human";
  name: string;
  handle: string;
  roleLabel?: string;
  canRemove: boolean;
  avatar?: ProjectSettingsAvatar;
}

export interface ProjectSettingsAddCandidate {
  id: string;
  kind: "agent" | "human";
  name: string;
  handle: string;
  group: string;
  avatar?: ProjectSettingsAvatar;
}

export interface ProjectSettingsCapabilityItem {
  key: string;
  label: string;
  hint?: string;
  highlighted?: boolean;
}

export interface ProjectSettingsCapabilityGroup {
  id: string;
  label: string;
  items: ProjectSettingsCapabilityItem[];
}

export interface ProjectSettingsAgentPermissionsRow {
  id: string;
  name: string;
  handle: string;
  avatar?: ProjectSettingsAvatar;
  canEdit: boolean;
  loading: boolean;
  loadError?: string;
  granted: string[];
  summary?: string;
}

export interface ProjectSettingsHumanRoleRow {
  userId: string;
  name: string;
  handle: string;
  avatar?: ProjectSettingsAvatar;
  role: "owner" | "admin" | "member";
  roleLabel: string;
  editable: boolean;
  transferConfirm?: ProjectSettingsConfirmCopy;
}

export type ProjectSettingsInviteExpiryPreset = "keep" | "never" | "1d" | "7d" | "30d";

export interface ProjectSettingsInviteRow {
  id: string;
  url: string;
  displayUrl: string;
  expiryLabel: string;
  expired: boolean;
  usesLabel: string;
  exhausted: boolean;
  expiryPreset: ProjectSettingsInviteExpiryPreset;
  maxUses?: number;
}

/** Native SwiftUI Project Settings sheet (inset grouped Form with drill-down
 *  views for Members, Invite Links, Agent Permissions, and Human Roles). */
export interface ProjectSettingsState {
  workspaceId: string;
  title: string;
  doneLabel: string;
  initialSection: "general" | "members" | "invites" | "agents";
  focusAgentId?: string;
  general: {
    sectionLabel: string;
    nameLabel: string;
    namePlaceholder: string;
    name: string;
    nameEditable: boolean;
    nameFootnote?: string;
    saveLabel: string;
    savingLabel: string;
    renamePending: boolean;
    renameError?: string;
    archive?: {
      buttonLabel: string;
      pendingLabel: string;
      pending: boolean;
    };
    deleteAction?: {
      buttonLabel: string;
      pendingLabel: string;
      pending: boolean;
      confirm: ProjectSettingsConfirmCopy;
    };
    leaveAction?: {
      buttonLabel: string;
      pendingLabel: string;
      pending: boolean;
      confirm: ProjectSettingsConfirmCopy;
    };
  };
  members?: {
    navLabel: string;
    title: string;
    emptyLabel: string;
    loading: boolean;
    removeLabel: string;
    removePending: boolean;
    items: ProjectSettingsMemberRow[];
    add?: {
      buttonLabel: string;
      pickerTitle: string;
      searchPlaceholder: string;
      emptyLabel: string;
      pending: boolean;
      candidates: ProjectSettingsAddCandidate[];
    };
    error?: string;
  };
  invites?: {
    navLabel: string;
    title: string;
    createLabel: string;
    emptyLabel: string;
    loading: boolean;
    createPending: boolean;
    updatePending: boolean;
    revokePending: boolean;
    copyLabel: string;
    copiedLabel: string;
    editLabel: string;
    revokeLabel: string;
    expiryLabel: string;
    expiryOptions: { value: Exclude<ProjectSettingsInviteExpiryPreset, "keep">; label: string }[];
    maxUsesLabel: string;
    maxUsesPlaceholder: string;
    saveLabel: string;
    savingLabel: string;
    cancelLabel: string;
    revokeConfirm: ProjectSettingsConfirmCopy;
    items: ProjectSettingsInviteRow[];
    error?: string;
  };
  permissions?: {
    sectionLabel: string;
    agentsNavLabel: string;
    humansNavLabel: string;
    agentsTitle: string;
    humansTitle: string;
    agentsEmptyLabel: string;
    humansEmptyLabel: string;
    loading: boolean;
    loadError?: string;
    retryLabel: string;
    readOnlyAgentNotice: string;
    readOnlyHumanNotice: string;
    saveLabel: string;
    savingLabel: string;
    cancelLabel: string;
    capabilitySaving: boolean;
    capabilityError?: string;
    capabilityNotice?: string;
    capabilityGroups: ProjectSettingsCapabilityGroup[];
    agents: ProjectSettingsAgentPermissionsRow[];
    selectedAgentId?: string;
    humans: {
      viewerIsOwner: boolean;
      pending: boolean;
      error?: string;
      notice?: string;
      roleOptions: { value: "admin" | "member"; label: string }[];
      transferLabel: string;
      items: ProjectSettingsHumanRoleRow[];
    };
  };
}

export type ProjectSettingsEvent =
  | { kind: "rename"; name: string }
  | { kind: "toggleArchive" }
  | { kind: "deleteProject" }
  | { kind: "leaveProject" }
  | { kind: "addMember"; memberKind: "agent" | "human"; id: string }
  | { kind: "removeMember"; memberKind: "agent" | "human"; id: string }
  | { kind: "openMember"; memberKind: "agent" | "human"; id: string }
  | { kind: "createInviteLink" }
  | {
      kind: "updateInviteLink";
      inviteId: string;
      expiryPreset: ProjectSettingsInviteExpiryPreset;
      maxUses: number | null;
    }
  | { kind: "revokeInviteLink"; inviteId: string }
  | { kind: "selectPermissionAgent"; agentId: string }
  | { kind: "saveAgentCapabilities"; agentId: string; capabilities: string[] }
  | { kind: "retryPermissions" }
  | { kind: "updateHumanRole"; userId: string; role: "admin" | "member" }
  | { kind: "transferOwnership"; userId: string }
  | { kind: "dismiss" };

export interface ProjectSettingsSheetCapability {
  show(state: ProjectSettingsState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: ProjectSettingsEvent) => void): Promise<() => void>;
}

export interface CreateAgentSheetState {
  kind: "create-agent";
  title: string;
  cancelLabel: string;
  submitLabel: string;
  submittingLabel: string;
  submitting: boolean;
  canSubmit: boolean;
  error?: string;
  computer: {
    label: string;
    placeholder: string;
    emptyLabel: string;
    selectedId?: string;
    options: {
      id: string;
      label: string;
      available: boolean;
      unavailableLabel?: string;
    }[];
  };
  nameField: {
    label: string;
    placeholder: string;
    value: string;
    checking?: boolean;
    hint?: { text: string; tone: "muted" | "error" | "ok" };
  };
  sessionModel: {
    label: string;
    selected: "agent" | "conversation";
    description: string;
    options: { id: "agent" | "conversation"; label: string }[];
  };
  runtime: {
    label: string;
    selected: string;
    detecting: boolean;
    detectingLabel: string;
    recheckLabel: string;
    canRecheck: boolean;
    hint?: string;
    options: {
      id: string;
      label: string;
      disabled: boolean;
      disabledLabel?: string;
    }[];
  };
  model: {
    label: string;
    placeholder: string;
    value: string;
    refreshLabel: string;
    refreshing: boolean;
    canRefresh: boolean;
    pickerTitle: string;
    searchPlaceholder: string;
    emptyLabel: string;
    suggestions: { id: string; label: string }[];
  };
}

export interface NewComputerSheetState {
  kind: "new-computer";
  title: string;
  subtitle?: string;
  cancelLabel: string;
  phase: "creating" | "error" | "waiting" | "naming" | "committing";
  creatingLabel: string;
  errorMessage?: string;
  waiting?: {
    commandLabel: string;
    command: string;
    maskedCommand: string;
    revealLabel: string;
    hideLabel: string;
    copyLabel: string;
    copiedLabel: string;
    revealOnceNotice: string;
    waitingLabel: string;
  };
  naming?: {
    connectedText: string;
    nameLabel: string;
    namePlaceholder: string;
    name: string;
    nameError?: string;
    finalizeError?: string;
    finishLabel: string;
  };
}

export interface DeleteComputerSheetState {
  kind: "delete-computer";
  title: string;
  body: string;
  cancelLabel: string;
  mode: "loading" | "confirm" | "unavailable" | "pending";
  confirmLabel: string;
  confirmPendingLabel: string;
  confirmDestructive: boolean;
  confirmDisabled: boolean;
  busy: boolean;
  impact?: {
    title: string;
    agents: {
      id: string;
      name: string;
      initial: string;
    }[];
  };
  error?: string;
}

export interface DeleteAccountSheetState {
  kind: "delete-account";
  title: string;
  body: string;
  cancelLabel: string;
  submitLabel: string;
  submittingLabel: string;
  submitting: boolean;
  error?: string;
  blocked?: {
    resolveFirstLabel: string;
    groups: { label: string; items: string[] }[];
  };
  form?: {
    passwordLabel: string;
    handleLabel: string;
    expectedHandle: string;
  };
}

export interface JoinInviteSheetPreview {
  scopeKind: "workspace" | "conversation";
  badge: string;
  headline: string;
  isPrivate?: boolean;
  context?: string;
  inviter?: {
    label: string;
    initial: string;
    avatarUrl?: string;
  };
}

export interface JoinInviteSheetState {
  kind: "join-invite";
  title: string;
  cancelLabel: string;
  phase: "input" | "loading" | "preview";
  inputPlaceholder?: string;
  inputValue: string;
  continueLabel: string;
  checkingLabel: string;
  preview?: JoinInviteSheetPreview;
  serverSwitchWarning?: string;
  primaryLabel?: string;
  primaryPendingLabel?: string;
  submitting: boolean;
  error?: string;
}

export type ModalSheetState =
  | CreateAgentSheetState
  | NewComputerSheetState
  | DeleteComputerSheetState
  | DeleteAccountSheetState
  | JoinInviteSheetState;

export type ModalSheetKind = ModalSheetState["kind"];

export type CreateAgentSheetEvent =
  | { sheet: "create-agent"; kind: "hostChange"; id: string }
  | { sheet: "create-agent"; kind: "nameChange"; value: string }
  | { sheet: "create-agent"; kind: "nameBlur" }
  | { sheet: "create-agent"; kind: "sessionScopeChange"; scope: "agent" | "conversation" }
  | { sheet: "create-agent"; kind: "runtimeChange"; id: string }
  | { sheet: "create-agent"; kind: "recheckRuntime" }
  | { sheet: "create-agent"; kind: "modelChange"; value: string }
  | { sheet: "create-agent"; kind: "refreshModels" }
  | { sheet: "create-agent"; kind: "submitAgent"; name: string; model: string }
  | { sheet: "create-agent"; kind: "dismiss" };

export type NewComputerSheetEvent =
  | { sheet: "new-computer"; kind: "nameChange"; value: string }
  | { sheet: "new-computer"; kind: "finishComputer"; name: string }
  | { sheet: "new-computer"; kind: "dismiss" };

export type DeleteComputerSheetEvent =
  | { sheet: "delete-computer"; kind: "confirmDeleteComputer" }
  | { sheet: "delete-computer"; kind: "dismiss" };

export type DeleteAccountSheetEvent =
  | { sheet: "delete-account"; kind: "submitDeleteAccount"; password: string; handle: string }
  | { sheet: "delete-account"; kind: "dismiss" };

export type JoinInviteSheetEvent =
  | { sheet: "join-invite"; kind: "inputChange"; value: string }
  | { sheet: "join-invite"; kind: "submitInput"; value: string }
  | { sheet: "join-invite"; kind: "confirmJoin" }
  | { sheet: "join-invite"; kind: "dismiss" };

export type ModalSheetEvent =
  | CreateAgentSheetEvent
  | NewComputerSheetEvent
  | DeleteComputerSheetEvent
  | DeleteAccountSheetEvent
  | JoinInviteSheetEvent;

export interface ModalSheetCapability {
  show(state: ModalSheetState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: ModalSheetEvent) => void): Promise<() => void>;
}
