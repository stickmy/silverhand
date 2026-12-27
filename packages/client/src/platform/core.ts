import type {
  ConnectionPolicy,
  ConnectionInfo,
  ProfileSaveWithTestResult,
  ClearProfileResult,
} from "../connection/types.js";
import type {
  ClientAuthState,
  ClientAuthResult,
  InvitePreviewCall,
  InvitePreviewCallResult,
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
import type {
  AppUpdateCapability,
  BootCapability,
  MenuBarCapability,
  NotificationCapability,
  ShellCapability,
} from "./desktop.js";
import type {
  BannerCapability,
  ChannelHeaderCapability,
  ComposerCapability,
  NavRailCapability,
  ReleaseNoticeCapability,
  SelectionBarCapability,
  ToastCapability,
} from "./ios/chrome.js";
import type {
  NavigationCapability,
  PageBarCapability,
  TitlebarCapability,
} from "./ios/navigation.js";
import type {
  AvatarMakerCapability,
  ConfirmDialogCapability,
  ContextMenuCapability,
  CreateSheetCapability,
  FilterSheetCapability,
  ModalSheetCapability,
  ProjectSettingsSheetCapability,
} from "./ios/sheets.js";
import type {
  AuthScreenCapability,
  ChatListCapability,
  MePageCapability,
  MessageStreamCapability,
} from "./ios/surfaces.js";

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
  previewInvite?(input: InvitePreviewCall): Promise<InvitePreviewCallResult>;
  backendRequest(input: BackendProxyRequest): Promise<BackendProxyResponse>;
  backendUpload(input: BackendUploadRequest): Promise<BackendProxyResponse>;
  /** Direct authenticated streaming URL (with Range support) for inline
   *  `<audio>` / `<video>` elements when the host provides a privileged media
   *  transport (e.g. Desktop `silverhand-media://`). Omit or return `null` to
   *  fall back to blob-URL fetching. */
  getAttachmentMediaUrl?(attachmentId: string, revision?: string): string | null;
  recordEventWsDiagnostic(input: EventWsDiagnostic): Promise<void>;
  getServerConnectionProfile(): Promise<ServerConnectionProfileView | null>;
  saveServerConnectionProfile(input: { serverUrl: string }): Promise<ProfileSaveWithTestResult>;
  clearServerConnectionProfile(): Promise<ClearProfileResult>;
  onEpochUpdateRequired(handler: () => void): () => void;
  openEventSocket(url: string): EventSocket;
}

export type LocalFileOpenReason =
  | "invalid_path"
  | "unsafe_extension"
  | "not_found"
  | "not_a_file"
  | "open_failed"
  | "unsupported_platform";

export type LocalFileOpenResult = { ok: true } | { ok: false; reason: LocalFileOpenReason };

export interface FileCapability {
  openExternal(url: string): Promise<void>;
  /** Open a local filesystem link (`file:///` or absolute path) via the OS
   *  default viewer, subject to main-process safety gates (canonical realpath,
   *  regular file, safe-open extension allowlist, no remote host). Omitted on
   *  platforms without local filesystem access (Web / iOS). */
  openLocalFile?(href: string): Promise<LocalFileOpenResult>;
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
    image: { pngBytes: Uint8Array } | { attachmentId: string } | { nativeRef: string };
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
  /** Opens a ticket-scoped Artifact preview URL in an isolated native WebView
   *  sheet (nonPersistent data store; top-level CSP sandbox enforced by server). */
  previewArtifactUrl?(input: { url: string; title: string; closeLabel: string }): Promise<void>;
  /** Streams an audio/video attachment in a native player sheet (AVPlayerViewController
   *  on iOS using authenticated HTTP Range streaming). Resolves when dismissed. */
  previewMediaAttachment?(input: {
    attachmentId: string;
    filename: string;
    mimeType?: string;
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

export interface DeepLinkCapability {
  /** Subscribe to incoming OS deep link URLs (e.g. `silverhand://invite?...`). */
  onDeepLink(handler: (url: string) => void): () => void;
  /** Read and clear any cold-start or cross-reload pending deep link URL. */
  consumePendingDeepLink(): Promise<string | null>;
  /** Persist a deep link URL across a server-switch reload or relaunch. */
  setPendingDeepLink?(url: string | null): Promise<void>;
}

/** Installed once by an application entry point, before mounting the UI. */
export interface ClientPlatform {
  client: ClientAdapter;
  files: FileCapability;
  deepLink?: DeepLinkCapability;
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
  releaseNotice?: ReleaseNoticeCapability;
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
  /** The running build's platform line for platform-scoped release notes. */
  appPlatform?: "desktop" | "ios";
  /** The running build's release version; omitted where the host has none. */
  getAppVersion?(): Promise<string>;
}
