import type { ServerInfo } from "@silverhand/shared";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  BannerEvent,
  BannerNotice,
  ReleaseNotice,
  ReleaseNoticeEvent,
  ToastEvent,
  ToastNotice,
  ComposerEvent,
  ComposerState,
  MessageStreamEvent,
  MessageStreamAck,
  MessageStreamLayout,
  MessageStreamLayoutAck,
  ChatListEvent,
  MePageEvent,
  NavRailEvent,
  ChannelHeaderEvent,
  ContextMenu,
  ContextMenuChoice,
  TitlebarEvent,
  TitlebarState,
  PageBarEvent,
  PageBarState,
  SelectionBarEvent,
  SelectionBarState,
  AuthScreenEvent,
  AuthScreenState,
  FilterSheetEvent,
  FilterSheetState,
  ConfirmDialogOptions,
  CreateSheetEvent,
  ProjectSettingsEvent,
  ModalSheetEvent,
  BackendProxyRequest,
  BackendProxyResponse,
  ClientAuthResult,
  InvitePreviewCall,
  InvitePreviewCallResult,
  PasswordRecoveryCall,
  PasswordRecoveryResult,
  NativeNavigationCommand,
  NativeNavigationEvent,
  NativeNavigationSnapshot,
  OverlayCutout,
} from "@silverhand/client";

export interface NativeSocketEvent {
  id: string;
  type: "open" | "message" | "close" | "error";
  data?: string;
  code?: number;
}
export interface NativeBridge {
  navigationBadges(input: {
    session: string;
    chat?: boolean;
    activity?: boolean;
    tasks?: boolean;
  }): Promise<void>;
  navigationCommand(
    command: NativeNavigationCommand,
  ): Promise<{ snapshot?: NativeNavigationSnapshot }>;
  navigationDidCommitPage(input: {
    session: string;
    revision: number;
    pageId: string;
  }): Promise<void>;
  navigationReset(input: { session: string }): Promise<void>;
  navigationAvatar(input: { base64?: string }): Promise<void>;
  overlayCutouts(input: { cutouts: OverlayCutout[] }): Promise<void>;
  /** The language the page resolved; native tabs and sheets follow it. */
  setLocale(input: { locale: "en" | "zh" }): Promise<void>;
  /** The wide layout's native titlebar; a null state removes it. */
  titlebar(input: { state: TitlebarState | null }): Promise<void>;
  titlebarEndSearch(input: { clear: boolean }): Promise<void>;
  /** A compact page's header as the native navigation bar; icons are semantic
   * glyph identifiers resolved natively. A null state removes it. */
  pageBar(input: { pageKey?: string; state: PageBarState | null }): Promise<void>;
  /** The compact composer; menu icons are semantic glyph identifiers resolved natively. */
  composerSync(input: { state: ComposerState }): Promise<void>;
  /** Releases staged native file handles once uploaded or discarded. */
  composerReleaseFiles(input: { refs: string[] }): Promise<void>;
  /** Removes the composer if it shows draft `key`; without a key, whatever it shows. */
  composerRemove(input: { key?: string }): Promise<void>;
  /** Incremental sync for one native message stream pane. */
  messageStreamLayout(input: MessageStreamLayout): Promise<MessageStreamLayoutAck>;
  messageStreamSync(input: { json: string }): Promise<MessageStreamAck>;
  /** Removes the native message stream for pane `key`. */
  messageStreamRemove(input: { key?: string }): Promise<void>;
  /** The compact Chats list for page overlay `key`, sent whole as JSON. */
  chatListSync(input: { json: string }): Promise<void>;
  chatListRemove(input: { key: string }): Promise<void>;
  /** The native Me tab page for page overlay `key`, sent whole as JSON. */
  mePageSync(input: { json: string }): Promise<void>;
  mePageRemove(input: { key: string }): Promise<void>;
  /** The native iPad wide navigation rail, sent whole as JSON. */
  navRailSync(input: { json: string }): Promise<void>;
  navRailRemove(): Promise<void>;
  /** The native wide channel/thread pane header + view tab strip, sent whole as JSON. */
  channelHeaderSync(input: { json: string }): Promise<void>;
  channelHeaderRemove(input: { key: string }): Promise<void>;
  /** Shows a read-only selectable native text sheet for partial text selection. */
  messageStreamSelectText(input: {
    text: string;
    title: string;
    closeLabel: string;
  }): Promise<void>;
  /** Shows an HTML attachment in an isolated native WKWebView sheet. */
  previewHtml(input: {
    attachmentId: string;
    html: string;
    title: string;
    closeLabel: string;
    shareLabel: string;
  }): Promise<void>;
  /** Shows a ticket-scoped Artifact preview URL in an isolated native WKWebView sheet. */
  previewArtifactUrl(input: { url: string; title: string; closeLabel: string }): Promise<void>;
  /** Streams an audio/video attachment in a native AVPlayerViewController. */
  previewMedia(input: { attachmentId: string; filename: string; mimeType?: string }): Promise<void>;
  /** The compact message-selection bar, in the composer's place. */
  selectionBarSync(input: { state: SelectionBarState }): Promise<void>;
  /** Removes the selection bar if it shows pane `key`. */
  selectionBarRemove(input: { key: string }): Promise<void>;
  /** A notice over the bars; glyph icons are asset identifiers. */
  bannerShow(input: BannerNotice): Promise<void>;
  toastShow(input: ToastNotice): Promise<void>;
  toastDismiss(input: { id?: string }): Promise<void>;
  releaseNoticeShow(input: ReleaseNotice): Promise<void>;
  releaseNoticeDismiss(input: { id?: string }): Promise<void>;
  composerSetText(input: {
    key: string;
    text: string;
    caret: number;
    focus: boolean;
  }): Promise<void>;
  addListener(
    event: "navigation",
    handler: (event: NativeNavigationEvent) => void,
  ): Promise<PluginListenerHandle>;
  getProfile(): Promise<{ server_url: string; updated_at: number } | { server_url: null }>;
  saveProfile(input: {
    serverUrl: string;
  }): Promise<{ server_url: string; updated_at: number; info: ServerInfo }>;
  clearProfile(): Promise<{ cleared: boolean }>;
  authState(): Promise<{
    serverUrl: string;
    info: BackendProxyResponse;
    me?: BackendProxyResponse;
  }>;
  serverInfo(): Promise<BackendProxyResponse>;
  authenticate(input: { action: "login" | "signup"; body: string }): Promise<ClientAuthResult>;
  passwordRecovery(input: PasswordRecoveryCall): Promise<PasswordRecoveryResult>;
  previewInvite(input: InvitePreviewCall): Promise<InvitePreviewCallResult>;
  consumePendingDeepLink(): Promise<{ url: string | null }>;
  setPendingDeepLink(input: { url: string | null }): Promise<void>;
  logout(): Promise<void>;
  request(input: BackendProxyRequest): Promise<BackendProxyResponse & { bodyBase64?: string }>;
  upload(input: {
    path: string;
    fields: Array<{ name: string; value: string }>;
    files: Array<
      | { fieldName: string; filename: string; contentType: string; base64: string }
      | { fieldName: string; filename: string; contentType: string; nativeRef: string }
    >;
  }): Promise<BackendProxyResponse>;
  openSocket(input: { id: string; url: string }): Promise<void>;
  sendSocket(input: { id: string; data: string }): Promise<void>;
  closeSocket(input: { id: string }): Promise<void>;
  saveAttachment(input: { filename: string; base64: string }): Promise<{ completed: boolean }>;
  sharePng(input: { base64: string }): Promise<{ completed: boolean }>;
  /** An image in a native sheet with a share action: inline, or an attachment
   * native downloads while the sheet shows. */
  previewPng(input: {
    base64?: string;
    attachmentId?: string;
    nativeRef?: string;
    title: string;
    shareLabel: string;
    closeLabel: string;
  }): Promise<{ shared: boolean }>;
  /** Whether this iOS draws `contextMenuShow`. */
  contextMenuAvailable(): Promise<{ available: boolean }>;
  /** The system context menu; `choice` is absent when it was dismissed. */
  contextMenuShow(input: { menu: ContextMenu }): Promise<{ choice?: ContextMenuChoice }>;
  /** The native avatar editor; both fields are absent when it was dismissed. */
  avatarMakerEdit(input: {
    config: { parts: Record<string, number>; bg: number };
  }): Promise<{ config?: { parts: Record<string, number>; bg: number }; base64?: string }>;
  /** The compact sign-in sheet; a newer state updates the one showing. */
  authScreenShow(input: { state: AuthScreenState }): Promise<void>;
  authScreenHide(): Promise<void>;
  /** The filter sheet; a newer state updates the one showing. */
  filterSheetShow(input: { state: FilterSheetState }): Promise<void>;
  filterSheetHide(): Promise<void>;
  confirmDialogShow(input: ConfirmDialogOptions): Promise<{ confirmed: boolean }>;
  createSheetShow(input: { json: string }): Promise<void>;
  createSheetHide(): Promise<void>;
  projectSettingsSheetShow(input: { json: string }): Promise<void>;
  projectSettingsSheetHide(): Promise<void>;
  modalSheetShow(input: { json: string }): Promise<void>;
  modalSheetHide(): Promise<void>;
  openExternal(input: { url: string }): Promise<void>;
  appVersion(): Promise<{ version: string }>;
  addListener(
    event: "socket",
    handler: (event: NativeSocketEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(event: "sessionInvalidated", handler: () => void): Promise<PluginListenerHandle>;
  addListener(
    event: "keyboardChanged",
    handler: (state: { docked: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(event: "foreground", handler: () => void): Promise<PluginListenerHandle>;
  addListener(
    event: "titlebar",
    handler: (event: TitlebarEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "pageBar",
    handler: (event: PageBarEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "composer",
    handler: (event: ComposerEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "messageStream",
    handler: (event: MessageStreamEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "chatList",
    handler: (event: ChatListEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "mePage",
    handler: (event: MePageEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "navRail",
    handler: (event: NavRailEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "channelHeader",
    handler: (event: ChannelHeaderEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "selectionBar",
    handler: (event: SelectionBarEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "banner",
    handler: (event: BannerEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(event: "toast", handler: (event: ToastEvent) => void): Promise<PluginListenerHandle>;
  addListener(
    event: "releaseNotice",
    handler: (event: ReleaseNoticeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "authScreen",
    handler: (event: AuthScreenEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "filterSheet",
    handler: (event: FilterSheetEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "createSheet",
    handler: (event: CreateSheetEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "projectSettingsSheet",
    handler: (event: ProjectSettingsEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "modalSheet",
    handler: (event: ModalSheetEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "fold",
    handler: (
      state: { axis: "vertical" | "horizontal"; start: number; end: number } | { axis?: undefined },
    ) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "barMetrics",
    handler: (metrics: { bottom: number; tabs: number; vertical: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "deepLink",
    handler: (payload: { url: string }) => void,
  ): Promise<PluginListenerHandle>;
}
export const nativeBridge = registerPlugin<NativeBridge>("SilverhandClient");
