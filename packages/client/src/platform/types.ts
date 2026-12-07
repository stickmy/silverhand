import type {
  ConnectionPolicy,
  ConnectionInfo,
  ProfileSaveWithTestResult,
  ClearProfileResult,
} from "../connection/types.js";
import type {
  ClientAuthState,
  ClientAuthResult,
  PasswordRecoveryCall,
  PasswordRecoveryResult,
} from "../session/types.js";
import type {
  AuthSignupInput,
  AuthLoginInput,
  ServerConnectionProfileView,
  ServerInfo,
} from "@silverhand/shared";
import type {
  BackendProxyRequest,
  BackendProxyResponse,
  BackendUploadRequest,
  EventWsDiagnostic,
  EventSocket,
} from "../transport/types.js";
import type { LocalHostCapability } from "../platform/local-host.js";

export interface ClientAdapter {
  getConnectionPolicy(): Promise<ConnectionPolicy>;
  getConnectionInfo(): Promise<ConnectionInfo | null>;
  /** Anonymous `/api/server/info` from the selected server. */
  getServerInfo(): Promise<ServerInfo>;
  getAuthState(): Promise<ClientAuthState>;
  signup(input: AuthSignupInput): Promise<ClientAuthResult>;
  login(input: AuthLoginInput): Promise<ClientAuthResult>;
  logout(): Promise<{ ok: true }>;
  passwordRecovery(input: PasswordRecoveryCall): Promise<PasswordRecoveryResult>;
  backendRequest(input: BackendProxyRequest): Promise<BackendProxyResponse>;
  backendUpload(input: BackendUploadRequest): Promise<BackendProxyResponse>;
  recordEventWsDiagnostic(input: EventWsDiagnostic): Promise<void>;
  getServerConnectionProfile(): Promise<ServerConnectionProfileView | null>;
  saveServerConnectionProfile(input: { serverUrl: string }): Promise<ProfileSaveWithTestResult>;
  clearServerConnectionProfile(): Promise<ClearProfileResult>;
  onEpochUpdateRequired(handler: () => void): () => void;
  openEventSocket(url: string): EventSocket;
}

export interface ShellCapability {
  setPinchZoom(enabled: boolean): void;
  onShutdownProgress(handler: (step: string) => void): () => void;
  onNavigateSettings(handler: () => void): () => void;
  onContextualClose(handler: (reqId: string) => void): () => void;
  respondContextualClose(reqId: string, outcome: "closed-panel" | "background-app"): void;
}

export interface NotificationCapability {
  showSystemNotification(opts: {
    title: string;
    /** macOS shows it under the title. */
    subtitle?: string;
    body?: string;
    /** Stacks alerts that share it into one group (macOS, Windows). */
    groupId?: string;
    force?: boolean;
    notificationId?: string;
  }): Promise<void>;
  onNotificationClicked(handler: (notificationId: string) => void): () => void;
  dismissSystemNotifications(notificationIds: string[]): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
}

/** One conversation with unread messages, as the menu bar lists it. */
export interface MenuBarConversation {
  id: string;
  title: string;
  /** The project a channel belongs to; omitted for direct messages. */
  project?: string;
  count: number;
}

export interface MenuBarCapability {
  setConversations(items: MenuBarConversation[]): void;
  onOpenConversation(handler: (conversationId: string) => void): () => void;
}

/** A host whose startup can fail before any backend exists. While failed, the
 *  UI talks only to this capability and the connection profile. */
export interface BootCapability {
  getState(): Promise<BootState>;
  /** Restarts the whole app; startup runs again from the beginning. */
  relaunch(): Promise<void>;
  quit(): Promise<void>;
  revealLogs(): Promise<void>;
  copyDiagnostics(): Promise<void>;
  reportIssue(): Promise<void>;
}

export interface FileCapability {
  openExternal(url: string): Promise<void>;
  /** Omitted when the host cannot hand attachment files to external apps. */
  openAttachmentExternal?(input: {
    attachmentId: string;
    filename: string;
    bytes: Uint8Array;
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  saveAttachment(input: {
    filename: string;
    bytes: Uint8Array;
  }): Promise<
    { ok: true; path?: string } | { ok: false; canceled: true } | { ok: false; reason: string }
  >;
  /** Image export: a host offers either the share sheet, or copy and save. */
  sharePngExport?(input: {
    pngBytes: Uint8Array;
  }): Promise<{ ok: true } | { ok: false; canceled: true } | { ok: false; error: string }>;
  /** Shows an image in a native sheet with a share action; resolves when the
   * sheet closes, with whether a share completed. The sheet opens at once:
   * given an attachment id, native downloads the bytes itself while it shows. */
  previewPngExport?(input: {
    image: { pngBytes: Uint8Array } | { attachmentId: string };
    title: string;
    shareLabel: string;
    closeLabel: string;
  }): Promise<{ shared: boolean }>;
  /** Shows an HTML attachment in an isolated native WebView sheet (nonPersistent
   *  data store + CSP). Resolves when the sheet closes. */
  previewHtmlAttachment?(input: {
    attachmentId: string;
    html: string;
    title: string;
    closeLabel: string;
    shareLabel: string;
  }): Promise<void>;
  savePngExport?(input: {
    pngBytes: Uint8Array;
    suggestedName: string;
  }): Promise<
    { ok: true; path?: string } | { ok: false; canceled: true } | { ok: false; error: string }
  >;
  copyPngExport?(input: {
    pngBytes: Uint8Array;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
}

export type AppUpdateInstallMode = "now" | "on-quit";

/** One app-wide update state; every entry point reads it and acts through the same capability. */
export type AppUpdateState =
  /** `currentVersion` is the running build, so "up to date" can say which one. */
  | { status: "idle"; currentVersion: string; lastCheckedAt: number | null }
  | { status: "checking" }
  | { status: "available"; version: string }
  | { status: "downloading"; version: string; transferred: number; total: number | null }
  | { status: "downloaded"; version: string }
  /** Staging the downloaded bundle for install (signature check happens here). */
  | { status: "installing"; version: string }
  /** Staged; the next normal quit installs it. */
  | { status: "scheduled"; version: string }
  | { status: "error"; message: string; version: string | null };

export interface AppUpdateCapability {
  /** Null when this build has no update channel. */
  getState(): Promise<AppUpdateState | null>;
  subscribe(handler: (state: AppUpdateState) => void): () => void;
  check(): Promise<void>;
  download(): Promise<void>;
  /** `now` restarts into the update; `on-quit` installs on the next normal quit. */
  install(mode: AppUpdateInstallMode): Promise<void>;
  /** Main asks the UI to show the update dialog (e.g. the app menu's Check for Updates). */
  onShowDialog(handler: () => void): () => void;
}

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
  kind: "new-project" | "new-channel" | "new-task";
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
  hint: string;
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

/** Native SwiftUI Project Settings sheet (inset grouped Form with drill-down
 *  views for Members, Agent Permissions, and Human Roles). */
export interface ProjectSettingsState {
  workspaceId: string;
  title: string;
  doneLabel: string;
  initialSection: "general" | "members" | "agents";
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
      title: string;
      description: string;
      buttonLabel: string;
      pendingLabel: string;
      pending: boolean;
    };
    deleteAction?: {
      title: string;
      description: string;
      buttonLabel: string;
      pendingLabel: string;
      pending: boolean;
      confirm: ProjectSettingsConfirmCopy;
    };
    leaveAction?: {
      title: string;
      description: string;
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

export type ModalSheetState =
  | CreateAgentSheetState
  | NewComputerSheetState
  | DeleteComputerSheetState
  | DeleteAccountSheetState;

export type ModalSheetEvent =
  | { kind: "hostChange"; id: string }
  | { kind: "nameChange"; value: string }
  | { kind: "nameBlur" }
  | { kind: "sessionScopeChange"; scope: "agent" | "conversation" }
  | { kind: "runtimeChange"; id: string }
  | { kind: "recheckRuntime" }
  | { kind: "modelChange"; value: string }
  | { kind: "refreshModels" }
  | { kind: "submitAgent"; name: string; model: string }
  | { kind: "finishComputer"; name: string }
  | { kind: "confirmDeleteComputer" }
  | { kind: "submitDeleteAccount"; password: string; handle: string }
  | { kind: "dismiss" };

export interface ModalSheetCapability {
  show(state: ModalSheetState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: ModalSheetEvent) => void): Promise<() => void>;
}

/** The phone's signed-out screen, drawn natively: a welcome scene with the
 *  login, signup, password recovery and server address forms in sheets. The
 *  page keeps the session calls, validation and every string, and declares the
 *  whole screen; native keeps the fields and reports what was typed. */
export interface AuthScreenAvatar {
  parts: Record<string, number>;
  bg: number;
}
export interface AuthScreenState {
  dark: boolean;
  brand: string;
  headline: string;
  headlineAccent: string;
  scene: {
    channel: string;
    messages: { name: string; text: string; avatar: AuthScreenAvatar }[];
    own: string;
    typist: AuthScreenAvatar;
  };
  logInLabel: string;
  /** Absent when the server takes no signups. */
  createAccountLabel?: string;
  privacy: { label: string; url: string };
  /** Absent where the server address cannot be changed. */
  server?: { url: string; label: string };
  /** A check in flight, or why the server cannot take a sign-in. */
  connection?:
    | { kind: "checking"; label: string }
    | {
        kind: "failed";
        title: string;
        detail: string;
        technical: string;
        technicalLabel: string;
        retryLabel?: string;
      };
  /** False while the server cannot take a sign-in. */
  enabled: boolean;
  sheet?: AuthScreenSheet;
}
export type AuthScreenSheet =
  | {
      kind: "login" | "signup";
      title: string;
      closeLabel: string;
      submitLabel: string;
      emailPlaceholder: string;
      passwordPlaceholder: string;
      forgotLabel?: string;
      handlePlaceholder?: string;
      /** Under the username: the problem when `handleInvalid`, otherwise a note. */
      handleNote?: string;
      handleInvalid?: boolean;
      /** Fills the username until the person types one of their own. */
      handleSuggestion?: string;
      avatarCaption?: string;
      /** The face the sheet opens with; native shuffles it from there. */
      avatar?: AuthScreenAvatar;
      /** The email the sheet opens with. */
      email?: string;
      minPasswordLength: number;
      busy: boolean;
      error?: string;
      notice?: string;
    }
  | {
      kind: "recovery";
      title: string;
      closeLabel: string;
      /** `unavailable` when the server has recovery switched off. */
      step: "email" | "reset" | "unavailable";
      message?: string;
      email: string;
      emailPlaceholder: string;
      sendLabel: string;
      codePlaceholder: string;
      passwordPlaceholder: string;
      confirmPlaceholder: string;
      resetLabel: string;
      resendLabel: string;
      backLabel: string;
      busy: boolean;
      error?: string;
    }
  | {
      kind: "server";
      title: string;
      closeLabel: string;
      url: string;
      placeholder: string;
      saveLabel: string;
      busy: boolean;
      error?: string;
    };
export type AuthScreenEvent =
  | { kind: "open"; sheet: "login" | "signup" | "server" }
  | { kind: "dismiss" }
  | { kind: "input"; field: "email" | "handle"; value: string }
  | { kind: "avatar"; config: AuthScreenAvatar }
  | { kind: "submit"; email: string; password: string; handle?: string }
  | { kind: "forgot"; email: string }
  | { kind: "recoveryRequest"; email: string }
  | { kind: "recoveryReset"; code: string; password: string; confirm: string }
  | { kind: "recoveryBack" }
  | { kind: "serverSave"; url: string }
  | { kind: "retry" };
export interface AuthScreenCapability {
  /** Shows the screen, or updates the one showing. */
  show(state: AuthScreenState): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: AuthScreenEvent) => void): Promise<() => void>;
}

/** Why the desktop could not start. Codes are stable; wording belongs to the UI. */
export type BootFailureCode = "profile_invalid" | "remote_profile_required" | "startup_failed";

/** Desktop startup outcome. A failed boot still opens the main window on this state. */
export type BootState =
  | { kind: "ready" }
  | {
      kind: "failed";
      notice: { code: BootFailureCode; detail: string | null; profileUrl: string | null };
      /** `server_address` for address failures; never a switch to the embedded backend. */
      repair: "server_address" | "none";
      diagnostics: {
        version: string | null;
        commit: string;
        dirty: boolean;
        logsDir: string | null;
      };
    };

/** Installed once by an application entry point, before mounting the UI. */
export interface ClientPlatform {
  client: ClientAdapter;
  files: FileCapability;
  localHost?: LocalHostCapability;
  shell?: ShellCapability;
  notifications?: NotificationCapability;
  navigation?: NavigationCapability;
  titlebar?: TitlebarCapability;
  pageBar?: PageBarCapability;
  composer?: ComposerCapability;
  messageStream?: MessageStreamCapability;
  chatList?: ChatListCapability;
  mePage?: MePageCapability;
  navRail?: NavRailCapability;
  channelHeader?: ChannelHeaderCapability;
  selectionBar?: SelectionBarCapability;
  banner?: BannerCapability;
  toast?: ToastCapability;
  avatarMaker?: AvatarMakerCapability;
  contextMenu?: ContextMenuCapability;
  authScreen?: AuthScreenCapability;
  filterSheet?: FilterSheetCapability;
  confirmDialog?: ConfirmDialogCapability;
  createSheet?: CreateSheetCapability;
  projectSettingsSheet?: ProjectSettingsSheetCapability;
  modalSheet?: ModalSheetCapability;
  /** The system menu bar item lists conversations with unread messages. */
  menuBar?: MenuBarCapability;
  /** Present only where the app can update itself. */
  appUpdate?: AppUpdateCapability;
  /** Present only where startup can fail before the UI has a backend. */
  boot?: BootCapability;
  /** Native chrome (menus, tabs, sheets) follows the language the page resolved. */
  setLocale?(locale: "en" | "zh"): void;
  /** The store page this build is installed from, offered when the server requires a newer app. */
  storeUrl?: string;
  /** The running build's release version; omitted where the host has none. */
  getAppVersion?(): Promise<string>;
}

/** Native-owned single-stack navigation contract (Option C on iOS).
 *  Native `UINavigationController` owns the per-Tab page stacks, transitions,
 *  and monotonic `revision`; the shared UI sends explicit commands and mirrors
 *  the authoritative snapshot native returns or broadcasts. */
export type NavigationTab = "chat" | "activity" | "tasks" | "me";

export interface NativeNavigationEntry {
  id: string;
  url: string;
}

export interface NativeNavigationSnapshot {
  session: string;
  revision: number;
  tab: NavigationTab;
  activePageId: string;
  /** Active Tab's full stack (root .. top), authoritative from native. */
  stack: readonly NativeNavigationEntry[];
  /** All page IDs alive across all Tabs (for Web PageStack kept-page lifecycle). */
  keptPageIds: readonly string[];
  /** Whether the active Tab has a parent page to pop to (`stack.length > 1`). */
  canBack: boolean;
  /** Bottom tab bar height in the compact horizontal layout, or `0` otherwise. */
  tabBarHeight: number;
}

export type NativeNavigationCommand =
  | {
      kind: "bootstrap";
      session: string;
      initialUrl: string;
      initialPageId: string;
      tab: NavigationTab;
      showsTabBar: boolean;
      compact: boolean;
      leaveGuarded: boolean;
      blocked: boolean;
      modalVersion: number;
      dark: boolean;
    }
  | {
      kind: "push";
      session: string;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "replace";
      session: string;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "pop";
      session: string;
      count?: number;
      fallbackUrl?: string;
      fallbackShowsTabBar?: boolean;
    }
  | {
      kind: "selectTab";
      session: string;
      tab: NavigationTab;
      rootUrl: string;
      rootShowsTabBar: boolean;
    }
  | {
      kind: "openSection";
      session: string;
      tab: NavigationTab;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "external";
      session: string;
      tab?: NavigationTab;
      url: string;
      showsTabBar: boolean;
    }
  | {
      kind: "updateState";
      session: string;
      compact: boolean;
      leaveGuarded: boolean;
      blocked: boolean;
      modalVersion: number;
      dark: boolean;
      showsTabBar: boolean;
    };

export type NativeNavigationEvent =
  | {
      kind: "snapshot";
      snapshot: NativeNavigationSnapshot;
    }
  | {
      kind: "backBlocked";
      session: string;
      pageId: string;
    };
/**
 * Native bars render what the shared UI declares and report taps back as
 * events; every state, rule and string comes from the declaration.
 */
/** The window titlebar's controls; the shared UI owns their state. */
export interface TitlebarState {
  /** The browse sidebar toggle; null hides it. */
  sidebar: { shown: boolean; label: string } | null;
  /** A status label beside the toggle, such as an archived workspace's. */
  status: string | null;
  searchPlaceholder: string;
  /** The search shortcut's name in the keyboard shortcut list. */
  searchShortcut: string;
  /** The window frame behind the panes is dark, so the bars and status bar
   *  over it take the dark appearance. */
  dark: boolean;
  /** The page's own header buttons, where the bar carries them in place of
   *  the page (beside a vertical tab bar). */
  actions: PageBarItem[];
}
export type TitlebarSearchKey = "up" | "down" | "tab" | "backtab" | "enter" | "escape";
export type TitlebarEvent =
  | { kind: "toggleSidebar" }
  | { kind: "searchFocus" }
  /** Search was asked for where no native field shows; the page opens its own. */
  | { kind: "searchOpen" }
  | { kind: "searchQuery"; query: string }
  | { kind: "searchKey"; key: TitlebarSearchKey }
  | { kind: "action"; id: string };
/** A native window titlebar with a search field. Results stay in the shared UI. */
export interface TitlebarCapability {
  /** Shows the titlebar with this state; null removes it. */
  sync(state: TitlebarState | null): Promise<void>;
  /** Leaves the search field, clearing it when a search has completed. */
  endSearch(input: { clear: boolean }): Promise<void>;
  subscribe(handler: (event: TitlebarEvent) => void): Promise<() => void>;
}
/** A control the native page bar draws. `icon` is a semantic icon identifier resolved natively. */
export interface PageBarItem {
  id: string;
  label: string;
  /** Spoken in place of `label`, when they differ. */
  accessibilityLabel?: string;
  icon: string;
  selected?: boolean;
  /** Shows the unread dot. */
  dot?: boolean;
  /** The action destroys something; a menu marks it so. */
  destructive?: boolean;
  /** The page's main action, which a bar keeps out of its overflow menu. */
  primary?: boolean;
}
export interface PageBarTab extends PageBarItem {
  /** The menu item that closes the tab; null when it cannot close. */
  closeLabel: string | null;
}
/** The compact layout's page header, as the shared UI declares it. Fields
 * are semantic; the native bar decides how they look. iOS decodes each field
 * by name (`SilverhandClientPlugin.swift`), so one it does not read is
 * dropped without error. */
export interface PageBarState {
  title: string;
  subtitle?: string;
  /** What tapping the title does, as its accessibility hint; null when it is not a button. */
  titleAction: string | null;
  /** The identity a tappable title wears: a glyph (semantic icon identifier, drawn
   * as a template) or a picture (an image URL, drawn as it is). */
  titleIcon?: { glyph: string } | { image: string };
  /** The page paints its own backdrop under the bar, which shows through
   * in place of the system's edge fade. */
  backdrop?: boolean;
  /** A Tab's root page shows its title large, beside the bar's buttons at
   * the bar's own height. */
  largeTitle?: boolean;
  /** Back's label; null hides it. Back runs the shared navigation. */
  back: string | null;
  /** One glass capsule per group. */
  actions: PageBarItem[][];
  /** The button a horizontal bar gathers the actions behind, all but the
   * primary ones, opening them as a menu; a vertical bar, with room for them,
   * lays them out. */
  overflow?: { label: string; icon: string };
  /** View tabs under the bar; null shows none. */
  tabs: PageBarTab[] | null;
  /** The tab strip's add menu; null shows none. */
  addTabs: { label: string; items: PageBarItem[] } | null;
}
export type PageBarEvent =
  | { kind: "back"; pageKey?: string }
  | { kind: "title"; pageKey?: string }
  | { kind: "action"; id: string; pageKey?: string }
  | { kind: "tab"; id: string; pageKey?: string }
  | { kind: "closeTab"; id: string; pageKey?: string }
  | { kind: "moveTab"; id: string; to: number; pageKey?: string }
  | { kind: "addTab"; id: string; pageKey?: string };
/** A native navigation bar for the compact page header. The page owns state and behaviour. */
export interface PageBarCapability {
  /** Shows the bar for `pageKey` (or the active page when omitted); null removes it. */
  sync(state: PageBarState | null, pageKey?: string): Promise<void>;
  subscribe(handler: (event: PageBarEvent) => void): Promise<() => void>;
}
/** An item of the composer's add menu. With `pick`, native runs that system
 * picker and its files come back as a `files` event; without it the tap comes
 * back as `add`. `icon` is a semantic icon identifier resolved natively. */
export interface ComposerMenuItem {
  id: string;
  label: string;
  icon: string;
  /** `camera` is left out where the device has none. */
  pick?: "photos" | "camera" | "files";
}
/** The composer, drawn natively over the page. The shared
 * UI keeps the draft, the send and every string; native edits the text and
 * reports it. `key` names the draft: native starts a new one empty until
 * `setText`. iOS decodes each field by name (`SilverhandClientPlugin.swift`). */
export interface ComposerState {
  key: string;
  placeholder: string;
  enabled: boolean;
  canSend: boolean;
  sendLabel: string;
  addLabel: string;
  add: ComposerMenuItem[];
  /** The height of the controls the shared UI floats above the composer and
   * its picker (the activity line, the attachments); a tap on them keeps the
   * keyboard. */
  accessoryHeight: number;
  /** The `@` / `#` candidates native lists above the composer; a tap comes
   * back as `pick`. Absent while no trigger is open. */
  picker?: ComposerPicker;
  /** The agents at work here, on a line above the composer; a tap comes back
   * as `activity`. Absent while none runs. */
  activity?: ComposerActivity;
  /** When present, the capsule shows a primary Join button in place of text
   *  editing (for a resolved non-member browsing a public channel); tapping
   *  comes back as a `join` event. */
  join?: {
    label: string;
    busy: boolean;
  };
  /** The pane it belongs to, in viewport points, where panes stand side by
   * side; each pane's composer shows at once. Absent spans the screen and
   * replaces any other. `bottom` is the pane's end, up from the viewport's. */
  frame?: { left: number; width: number; bottom: number };
}
/** One line for the agents running: up to three faces, the first agent's
 * name and state, and how long it has run, which native counts from `since`
 * (epoch ms). */
export interface ComposerActivity {
  /** The agent a tap opens. */
  id: string;
  faces: ComposerPickerIcon[];
  title: string;
  detail: string;
  since: number;
  label: string;
}
/** A candidate's face: a picture drawn as it is, or a compiled glyph identifier
 * native tints, on a square ground when `ground`. */
export type ComposerPickerIcon = { image: string } | { glyph: string; ground?: boolean };
export interface ComposerPickerRow {
  id: string;
  title: string;
  /** A handle, set in monospace. */
  handle?: string;
  detail?: string;
  icon: ComposerPickerIcon;
  /** A row outside the conversation, drawn quieter. */
  dimmed?: boolean;
  /** Starts a section with this header. */
  section?: string;
}
export interface ComposerPicker {
  rows: ComposerPickerRow[];
  /** A note under the rows (more matches, loading). */
  footer?: string;
}
export type ComposerEvent =
  | { kind: "change"; key: string; text: string; caret: number; composing: boolean }
  /** Carries the text sent, which a `change` may not have delivered yet. */
  | { kind: "send"; key: string; text: string; caret: number }
  | { kind: "add"; key: string; id: string }
  | { kind: "pick"; key: string; id: string }
  | { kind: "activity"; key: string; id: string }
  | { kind: "join"; key: string }
  /** Files the user chose, announced before their bytes are read so their
   * cards show at once; each later arrives in `files` under its `id`, or in
   * `filesFailed`. */
  | { kind: "filesPending"; key: string; files: { id: string; name: string; type: string }[] }
  | {
      kind: "files";
      key: string;
      files: { id?: string; name: string; type: string; base64: string }[];
    }
  | { kind: "filesFailed"; key: string; ids: string[] }
  /** Distances up from the bottom of the window to the composer's top: at
   * rest, at the height its text gives it (the keyboard included), and as
   * drawn; `picker` is the room the candidate list takes over it. */
  | {
      kind: "metrics";
      key: string;
      rest: number;
      reserve: number;
      overlay: number;
      picker: number;
    };
export interface ComposerCapability {
  /** Shows the composer for draft `state.key`. */
  sync(state: ComposerState): Promise<void>;
  /** Removes the composer, if it still shows draft `key`. */
  remove(key: string): Promise<void>;
  /** Replaces the text of draft `key`; `caret` counts UTF-16 units. */
  setText(input: { key: string; text: string; caret: number; focus: boolean }): Promise<void>;
  subscribe(handler: (event: ComposerEvent) => void): Promise<() => void>;
}
/** Message-selection actions drawn natively on iOS in the composer's place
 * while messages are selected; the matching composer steps aside until the bar
 * is removed. The page keeps the selection and every string. `key` names the
 * pane the selection belongs to; omit `frame` in the compact layout to span
 * the screen, or supply the pane bounds in wide layouts. */
export interface SelectionBarState {
  key: string;
  /** How many are selected, as the page words it. */
  count: string;
  cancelLabel: string;
  copyLabel: string;
  saveLabel: string;
  /** False while nothing is selected: only Cancel acts. */
  enabled: boolean;
  /** The image is rendering: Save shows it is at work. */
  busy: boolean;
  /** The pane it belongs to, in window CSS pixels; absent in compact layout. */
  frame?: { left: number; width: number; bottom: number };
}
export type SelectionBarEvent = { kind: "cancel" | "copy" | "save"; key: string };
export interface SelectionBarCapability {
  /** Shows the bar for pane `state.key`. */
  sync(state: SelectionBarState): Promise<void>;
  /** Removes the bar, if it still shows pane `key`. */
  remove(key: string): Promise<void>;
  subscribe(handler: (event: SelectionBarEvent) => void): Promise<() => void>;
}
/** A notice native draws over its bars; a newer one replaces the one showing. */
export interface BannerNotice {
  id: string;
  title: string;
  /** Set after the title, quieter. */
  subtitle?: string;
  body?: string;
  /** `image` is an image URL; `glyph` is a compiled glyph identifier. */
  icon?: ComposerPickerIcon;
}
export type BannerEvent = { kind: "open"; id: string };
export interface BannerCapability {
  show(notice: BannerNotice): Promise<void>;
  subscribe(handler: (event: BannerEvent) => void): Promise<() => void>;
}
/** A short outcome line native draws above its bars; a newer one replaces the
 *  one showing, and one with the same id updates it in place. */
export interface ToastNotice {
  id: string;
  tone: "success" | "error" | "warning" | "neutral";
  /** Replaces the tone's glyph; drawn in a neutral tint. */
  glyph?: "offline";
  title: string;
  description?: string;
  /** Stays until dismissed or its action is used. */
  sticky?: boolean;
  action?: { label: string };
}
export type ToastEvent = { kind: "action"; id: string };
export interface ToastCapability {
  show(notice: ToastNotice): Promise<void>;
  /** Without an id, dismisses whatever is showing. */
  dismiss(id?: string): Promise<void>;
  subscribe(handler: (event: ToastEvent) => void): Promise<() => void>;
}
export interface OverlayCutout {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}
export interface NavigationCapability {
  /** True when native `UINavigationController` owns the page stack (Option C). */
  ownsPageStack?: boolean;
  badges(input: {
    session: string;
    chat?: boolean;
    activity?: boolean;
    tasks?: boolean;
  }): Promise<void>;
  /** Executes a navigation or chrome-state command on the native stack authority
   *  and resolves with the updated authoritative snapshot. */
  command(input: NativeNavigationCommand): Promise<NativeNavigationSnapshot | null>;
  /** Causal signal from Web confirming `pageId` at `revision` has painted in WebKit,
   *  releasing any pending Web snapshot handoff and binding scroll edge effects. */
  didCommitPage(input: { session: string; revision: number; pageId: string }): Promise<void>;
  /** The viewer's avatar for the Me tab, as base64 image bytes; absent clears it. */
  avatar(base64?: string): Promise<void>;
  /** Cuts out Web popover/dropdown rects from active native overlays so Web
   *  popovers appear over live native content instead of hiding it. */
  setOverlayCutouts?: (cutouts: OverlayCutout[]) => Promise<void>;
  reset(session: string): Promise<void>;
  subscribe(handler: (event: NativeNavigationEvent) => void): Promise<() => void>;
}

/** Native message stream contract (compact + wide multi-pane). Web owns all data,
 *  convergence, pagination, permissions, and i18n; native parses raw Markdown via
 *  swift-markdown on a background queue and drives UICollectionView scrolling and
 *  same-frame keyboard clearance. */
export interface StreamFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  cornerRadius?: number;
}

export interface MessageStreamPalette {
  dark: boolean;
  background: string;
  elevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  ownBubble: string;
  ownText: string;
  otherSurface: string;
  accent: string;
  danger: string;
  highlightFlash: string;
}

export interface StreamScrollCommand {
  kind: "bottom" | "row";
  animated?: boolean;
  id?: string;
  align?: "start" | "center";
  flash?: boolean;
}

export interface StreamEdges {
  hasMoreBefore: boolean;
  loadingBefore: boolean;
  hasMoreAfter: boolean;
  loadingAfter: boolean;
  isAtTail: boolean;
  hasNewerLiveGap: boolean;
  jumpToLatestLabel: string;
}

export interface StreamSelectionState {
  active: boolean;
  selectedIds: string[];
}

export interface StreamEmptyState {
  title: string;
  description?: string;
}

export interface StreamAuthor {
  kind: "human" | "agent" | "system";
  id: string;
  handle: string;
  displayName: string;
  avatarPath?: string;
  fallbackGlyph?: string;
}

export interface StreamMentionRef {
  kind: "human" | "agent";
  id: string;
  label: string;
}

export interface StreamChannelRef {
  id: string;
  title: string;
}

export interface StreamTaskRef {
  id: string;
  number: number;
  title: string;
  status: string;
  statusColor: string;
}

export interface StreamLocatorRef {
  kind: "workspace" | "channel" | "direct_pair";
  label: string;
  clickable: boolean;
  dimmed?: boolean;
}

export interface StreamMessageRefs {
  mentions?: Record<string, StreamMentionRef>;
  channels?: Record<string, StreamChannelRef>;
  conversations?: Record<string, StreamChannelRef>;
  tasks?: Record<string, StreamTaskRef>;
  locators?: Record<string, StreamLocatorRef>;
}

export interface StreamAttachmentItem {
  id: string;
  kind: "image" | "html" | "file";
  filename: string;
  sizeLabel: string;
  mimeType?: string;
  width?: number;
  height?: number;
  downloadPath: string;
}

export interface StreamReactionItem {
  emoji: string;
  count: number;
  reacted: boolean;
}

export interface StreamLinkedTask {
  id: string;
  number: number;
  title: string;
  status: string;
  statusColor: string;
  assigneeName?: string;
  canMutate: boolean;
}

export interface StreamOptionItem {
  id: string;
  label: string;
  selected: boolean;
  count?: number;
}

export interface StreamMessageOptions {
  multi: boolean;
  disabled: boolean;
  items: StreamOptionItem[];
  otherLabel?: string;
  otherPlaceholder?: string;
  answeredOther?: string;
  answererLabel?: string;
  submitLabel?: string;
  withdrawLabel?: string;
  canWithdraw: boolean;
}

export interface StreamThreadReplyPreviewLine {
  messageId: string;
  authorName: string;
  authorAvatarPath?: string;
  excerpt?: string;
  attachmentLabel?: string;
}

export interface StreamThreadSummary {
  rootMessageId: string;
  firstUnreadMessageId?: string;
  countLabel: string;
  unreadLabel?: string;
  lastReplyLabel?: string;
  unread: boolean;
  participantAvatarPaths: string[];
  previews?: StreamThreadReplyPreviewLine[];
}

export interface StreamReplyPreview {
  authorName: string;
  excerpt: string;
  targetMessageId: string;
}

export interface StreamMessageData {
  messageId: string;
  clientId?: string;
  state: "committed" | "pending" | "failed";
  failedLabel?: string;
  retryLabel?: string;
  isOwn: boolean;
  grouped: boolean;
  author: StreamAuthor;
  timeLabel: string;
  editedLabel?: string;
  content: string;
  taskReferences: "resolve" | "raw";
  refs: StreamMessageRefs;
  attachments?: StreamAttachmentItem[];
  reactions?: StreamReactionItem[];
  linkedTask?: StreamLinkedTask;
  options?: StreamMessageOptions;
  threadSummary?: StreamThreadSummary;
  replyPreview?: StreamReplyPreview;
}

export interface StreamSystemAction {
  kind: "task" | "message" | "channel" | "conversation" | "author";
  id: string;
  authorKind?: "human" | "agent";
}

export interface StreamSystemSegment {
  text: string;
  tone?: "muted" | "primary" | "badge";
  badgeColor?: string;
  action?: StreamSystemAction;
}

export interface StreamTaskEventLine {
  cubeKind: string;
  cubeColor: string;
  taskNumberLabel: string;
  taskTitle?: string;
  metaText?: string;
  degradedMetaText?: string;
  taskId?: string;
}

export interface StreamCollapsibleMarkdown {
  badgeLabel: string;
  previewLine: string;
  markdown: string;
  refs?: StreamMessageRefs;
  defaultExpanded?: boolean;
}

export interface StreamSystemRowData {
  layout: "inline" | "info";
  segments: StreamSystemSegment[];
  timeLabel?: string;
  taskEvent?: StreamTaskEventLine;
  collapsibleMarkdown?: StreamCollapsibleMarkdown;
}

export interface StreamActivityClusterData {
  rows: StreamSystemRowData[];
}

export interface StreamRowSnapshot {
  kind: "day_divider" | "unread_divider" | "message" | "system_row" | "activity_cluster";
  id: string;
  v?: string;
  label?: string;
  message?: StreamMessageData;
  systemRow?: StreamSystemRowData;
  cluster?: StreamActivityClusterData;
}

export interface MessageStreamLayout {
  key: string;
  frame: StreamFrame | null;
  visible: boolean;
}

export interface MessageStreamChrome {
  restAt: "bottom" | "top";
  palette: MessageStreamPalette;
  edges: StreamEdges;
  selection?: StreamSelectionState;
  loading?: boolean;
  empty?: StreamEmptyState;
}

export interface MessageStreamSync {
  key: string;
  base: number;
  revision: number;
  chrome?: MessageStreamChrome;
  order?: string[];
  upserts?: StreamRowSnapshot[];
  removes?: string[];
  scroll?: StreamScrollCommand;
}

export type MessageStreamLayoutAck = { revision?: number } | void;

export type MessageStreamAck = { revision: number } | { resync: true };

export type MessageStreamEvent =
  | { kind: "reachTop"; key: string }
  | { kind: "reachBottom"; key: string }
  | { kind: "atBottomChange"; key: string; atBottom: boolean }
  | { kind: "topRowChange"; key: string; rowId: string }
  | { kind: "jumpToLatest"; key: string }
  | { kind: "longPress"; key: string; messageId: string; x: number; y: number }
  | { kind: "tapAuthorName"; key: string; handle: string }
  | { kind: "tapAuthorAvatar"; key: string; authorKind: "human" | "agent"; id: string }
  | {
      kind: "tapRef";
      key: string;
      refKind: "mention" | "channel" | "conv" | "task" | "locator" | "url";
      id: string;
    }
  | { kind: "tapAttachment"; key: string; messageId: string; attachmentId: string }
  | { kind: "tapReaction"; key: string; messageId: string; emoji: string }
  | { kind: "tapLinkedTask"; key: string; taskId: string }
  | { kind: "tapLinkedTaskStatus"; key: string; taskId: string; status: string }
  | { kind: "tapOption"; key: string; messageId: string; optionId: string }
  | {
      kind: "submitOptions";
      key: string;
      messageId: string;
      optionIds: string[];
      other?: string | null;
    }
  | { kind: "withdrawAnswer"; key: string; messageId: string }
  | { kind: "tapThreadSummary"; key: string; rootMessageId: string; jumpToMessageId?: string }
  | { kind: "tapLocateMessage"; key: string; messageId: string }
  | { kind: "toggleSelect"; key: string; messageId: string }
  | { kind: "retryPending"; key: string; clientId: string }
  | { kind: "codeCopied"; key: string };

export interface MessageStreamCapability {
  layout(state: MessageStreamLayout): Promise<MessageStreamLayoutAck>;
  sync(patch: MessageStreamSync): Promise<MessageStreamAck>;
  remove(key: string): Promise<void>;
  presentTextSelection?(input: { text: string; title: string; closeLabel: string }): Promise<void>;
  subscribe(handler: (event: MessageStreamEvent) => void): Promise<() => void>;
}

/** A picture where the list shows one: an image (a server path), else the
 *  initial on `tone` (a hex colour) or on a neutral ground. */
export interface ChatListAvatar {
  image?: string;
  initial: string;
  tone?: string;
  shape: "circle" | "rounded";
}

export interface ChatListBadge {
  /** `loud` shows the count, `quiet` a dot. */
  tier: "loud" | "quiet";
  count: number;
}

/** A conversation as the native chat list draws it. Every string is final. */
export interface ChatListRow {
  id: string;
  title: string;
  /** The project a channel is in, beside the title. */
  subtitle?: string;
  /** The latest line under the title, with who wrote it when the row does not say. */
  preview?: { text: string; sender?: string; thread: boolean };
  time?: string;
  badge?: ChatListBadge;
  muted: boolean;
  pinned: boolean;
  /** The conversation currently open beside the sidebar on wide layouts. */
  selected?: boolean;
  /** False suppresses the long-press context menu (navigation entries). Defaults to true. */
  menu?: boolean;
  /** A glyph before the title (semantic icon identifier, drawn as a template). */
  glyph?: string;
  avatar?: ChatListAvatar;
  /** A quiet word after the title (a deleted counterpart). */
  marker?: string;
}

export interface ChatListAction {
  id: string;
  label: string;
  icon: string;
}

export interface ChatListHeader {
  title: string;
  avatar?: ChatListAvatar;
  /** Tapping the header folds the section; `expanded` is its current state. */
  collapsible: boolean;
  expanded: boolean;
  unread?: number;
  /** An agent works here; shown when nothing is unread. */
  active: boolean;
  muted: boolean;
  /** A long press asks for the section's menu. */
  menu: boolean;
  actions: ChatListAction[];
}

export interface ChatListSection {
  id: string;
  /** None draws the rows without a header. */
  header?: ChatListHeader;
  rows: ChatListRow[];
  /** Stands in for rows: placeholder rows while loading, or a line of text. */
  placeholder?: { loading: true } | { text: string };
}

export interface ChatListFilter {
  /** Null is the chip that shows everything. */
  id: string | null;
  label: string;
  selected: boolean;
}

export interface ChatListFilterMenuItem {
  id: string;
  label: string;
  icon: string;
  selected: boolean;
  count?: string;
}

export interface ChatListFilterMenu {
  label: string;
  active: boolean;
  items: ChatListFilterMenuItem[];
}

/** Native-owned wide-layout sidebar dock (unfolded iPhone Duo / iPad).
 *  UIKit owns the sidebar column, its theme card chrome, and the draggable
 *  split divider; Web reserves `padding-inline-start` via
 *  `--native-sidebar-reserved` and renders no DOM `<aside>` or splitter. */
export interface ChatListDock {
  /** Whether the sidebar column is currently open. */
  visible: boolean;
  /** Persisted width in pt (Tree and Recent each keep their own stored width). */
  width: number;
  minWidth: number;
  maxWidth: number;
  /** Offset from `safeArea.leading` to the sidebar's leading edge (0 on Duo; rail + padding on iPad). */
  leading: number;
  /** Additional top offset below the native bar (e.g. unified sheet border on iPad Iris). */
  topInset: number;
  /** Inset from the host bottom edge (0 on Duo; frame padding on iPad). */
  bottom: number;
  /** Gap between sidebar and detail column (0 on Duo / Iris; 6–8pt on card themes). */
  gap: number;
  /** Inner horizontal inset for rows, pills, headers, filters, and footer. */
  inset: number;
  /** Corner radius of the sidebar surface (0 on Duo; pane/sheet radius on iPad). */
  cornerRadius: number;
  /** True for standalone cards (rounds all 4 corners); false on unified sheets like Iris (left corners only). */
  roundsTrailingCorners: boolean;
  /** Card border width in pt (0 when borderless). */
  borderWidth: number;
  borderColor?: string;
  /** Draw a 1pt vertical hairline along the trailing seam (Duo and Iris). */
  hairline: boolean;
  hairlineColor?: string;
  /** Neutral grip pill color shown while dragging the native split divider. */
  gripColor?: string;
}

/** The Chats list, drawn natively either across the compact Chats root or
 *  as a native-owned docked split sidebar on wide touch layouts (iPad, open Duo). */
export interface ChatListState {
  /** The page overlay key, which names the slot it fills. */
  key: string;
  visible: boolean;
  /** Native-owned split dock specification on wide touch layouts; null/undefined fills the compact page. */
  dock?: ChatListDock | null;
  /** `recent` draws two-line rows with pictures; `tree` single-line rows under section headers. */
  style: "tree" | "recent";
  /** Chips above the rows; empty shows none. */
  filters: ChatListFilter[];
  /** Overflow menu at the trailing end of the filter bar (Saved / Archived on iPad Recent). */
  filterMenu?: ChatListFilterMenu;
  /** Floating primary footer button pinned at the bottom of a docked sidebar (e.g. New project). */
  footerAction?: ChatListAction;
  sections: ChatListSection[];
  /** Placeholder rows in place of the whole list. */
  loading: boolean;
  /** Page canvas color (`--bg-base`), matching the active web theme surface. */
  background?: string;
  /** Spoken labels for what rows show as marks. */
  copy: { unread: string; muted: string; starred: string; thread: string; loading: string };
}

export type ChatListEvent =
  | { kind: "open"; key: string; id: string }
  | { kind: "toggle"; key: string; id: string }
  | { kind: "filter"; key: string; id: string | null }
  | { kind: "menu"; key: string; id: string; x: number; y: number }
  | { kind: "sectionMenu"; key: string; id: string; x: number; y: number }
  | { kind: "sectionAction"; key: string; section: string; id: string }
  | { kind: "footerAction"; key: string; id: string }
  | { kind: "resize"; key: string; width: number };

export interface ChatListCapability {
  /** Shows the list for `state.key`, or updates the one showing. */
  sync(state: ChatListState): Promise<void>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: ChatListEvent) => void): Promise<() => void>;
}

export interface MePageActivityCell {
  date: string;
  count: number;
  level: number;
  visible: boolean;
  label: string;
  month?: string;
}

export interface MePageActivityState {
  status: "loading" | "ready" | "error";
  total: string;
  suffix: string;
  errorLabel: string;
  retryLabel: string;
  /** CSS hex/rgb color for the highest intensity level (`--message-activity-color`). */
  color: string;
  cells: MePageActivityCell[];
}

export interface MePageRow {
  id: "members" | "computers" | "settings";
  title: string;
  icon: string;
  detail?: string;
}

export interface MePageState {
  key: string;
  visible: boolean;
  /** Shown as an in-page large title when no compact native bar draws it (open Duo). */
  headerTitle?: string;
  user: {
    displayName: string;
    handle: string;
    avatar?: string;
    initial: string;
    editLabel: string;
  } | null;
  activity: MePageActivityState | null;
  rows: MePageRow[];
}

export type MePageEvent =
  | { kind: "open"; key: string; id: "edit" | "members" | "computers" | "settings" }
  | { kind: "retryActivity"; key: string };

/** Native iOS Me tab page, styled in native insetGrouped iOS chrome. */
export interface MePageCapability {
  sync(state: MePageState): Promise<void>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: MePageEvent) => void): Promise<() => void>;
}

export interface NavRailItem {
  id: string;
  label: string;
  icon: string;
  selected?: boolean;
  dot?: boolean;
  placement: "top" | "bottom";
}

export interface NavRailPalette {
  background: string;
  icon: string;
  activeIcon: string;
  activeFill: string;
  dot: string;
  itemRadius: number;
}

export interface NavRailState {
  visible: boolean;
  frame: { left: number; top: number; width: number; height: number };
  items: NavRailItem[];
  palette: NavRailPalette;
}

export type NavRailEvent = { kind: "select"; id: string };

/** Native iPad wide navigation rail hosted in the outer native shell. */
export interface NavRailCapability {
  sync(state: NavRailState): Promise<void>;
  remove(): Promise<void>;
  subscribe(handler: (event: NavRailEvent) => void): Promise<() => void>;
}

export interface ChannelHeaderMember {
  id: string;
  kind: "agent" | "human";
  label: string;
  avatar?: string;
  initial: string;
  statusColor?: string;
}

export interface ChannelHeaderAction {
  id: string;
  label: string;
  icon: string;
  selected?: boolean;
  dot?: boolean;
  disabled?: boolean;
}

export interface ChannelHeaderTab {
  id: string;
  label: string;
  icon: string;
  selected: boolean;
  dot?: boolean;
  inlineCloseLabel?: string;
  removeLabel?: string;
}

export interface ChannelHeaderAddTabMenu {
  label: string;
  items: Array<{ id: string; label: string; icon: string }>;
}

export interface ChannelHeaderPalette {
  background: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  unread: string;
  hoverFill: string;
  badgeFill: string;
  accentBadgeFill: string;
  topLeadingRadius: number;
  topTrailingRadius: number;
  borderWidth: number;
}

export interface ChannelHeaderTitleMenuItem {
  id: string;
  label: string;
  icon?: string;
}

export interface ChannelHeaderMemberPickerCandidate {
  id: string;
  kind: "agent" | "human";
  label: string;
  handle: string;
  avatar?: string;
  initial: string;
}

export interface ChannelHeaderMemberPickerGroup {
  label: string;
  items: ChannelHeaderMemberPickerCandidate[];
}

export interface ChannelHeaderMemberPickerState {
  title: string;
  searchPlaceholder: string;
  noMatchesLabel: string;
  loading: boolean;
  busy: boolean;
  emptyHint: string;
  error?: string;
  groups: ChannelHeaderMemberPickerGroup[];
}

export interface ChannelHeaderState {
  key: string;
  visible: boolean;
  frame: { left: number; top: number; width: number; height: number };
  backLabel?: string;
  identity: { kind: "glyph"; icon: string } | { kind: "avatar"; image?: string; initial: string };
  title: string;
  subtitle?: string;
  titleInteractive?: boolean;
  titleMenu?: ChannelHeaderTitleMenuItem[];
  statusPill?: { label: string; tone: "neutral" | "accent" };
  linkAction?: { id: string; label: string };
  members?: ChannelHeaderMember[];
  memberOverflowCount?: number;
  memberOverflowLabel?: string;
  addMemberLabel?: string;
  addMemberPicker?: ChannelHeaderMemberPickerState;
  actions: ChannelHeaderAction[];
  tabs?: ChannelHeaderTab[];
  addTabs?: ChannelHeaderAddTabMenu;
  palette: ChannelHeaderPalette;
}

export type ChannelHeaderEvent =
  | { kind: "back"; key: string }
  | { kind: "title"; key: string }
  | { kind: "titleMenu"; key: string; id: string }
  | { kind: "member"; key: string; memberKind: "agent" | "human"; id: string }
  | { kind: "memberOverflow"; key: string }
  | { kind: "addMember"; key: string; x: number; y: number }
  | { kind: "pickMember"; key: string; memberKind: "agent" | "human"; id: string }
  | { kind: "dismissMemberPicker"; key: string }
  | { kind: "linkAction"; key: string; id: string }
  | { kind: "action"; key: string; id: string }
  | { kind: "tab"; key: string; id: string }
  | { kind: "closeTab"; key: string; id: string }
  | { kind: "addTab"; key: string; id: string };

/** Native wide channel/thread pane header + view tab strip for iPad and open Duo. */
export interface ChannelHeaderCapability {
  sync(state: ChannelHeaderState): Promise<void>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: ChannelHeaderEvent) => void): Promise<() => void>;
}
