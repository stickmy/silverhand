/** Native iOS full-pane surfaces: AuthScreen, MessageStream, ChatList,
 *  and MePage. Web owns data, convergence, permissions, and i18n. */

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
  /** Optional summary shown when arriving via an invite link (e.g. "Invited to Project"). */
  inviteBanner?: string;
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
      inviteBanner?: string;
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
  kind: "image" | "audio" | "video" | "html" | "file";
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
  authorAvatarPath?: string;
  authorInitial?: string;
  excerpt: string;
  targetMessageId: string;
  unavailable?: boolean;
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

export interface MessageStreamWallpaper {
  /** Asset name inside `Assets.xcassets/Wallpapers/<preset>`. */
  preset: string;
  /** Seamless tile side length in points. */
  tileSize: number;
  /** Stroke tint color for the monochrome template SVG tile. */
  patternColor: string;
  /** Calibrated pattern opacity in `[0, 1]`. */
  patternOpacity: number;
  /** Optional diagonal gradient stops (2–3 CSS colors) for soft wash mode. */
  gradientColors?: string[];
  /** Optional soft radial ambient glow color (used on dark wash palettes). */
  glowColor?: string;
}

export interface MessageStreamChrome {
  restAt: "bottom" | "top";
  palette: MessageStreamPalette;
  wallpaper?: MessageStreamWallpaper;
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
  /** Trailing swipe-to-star / unstar accessibility label when the row supports starring. */
  starLabel?: string;
  /** Whether the row is currently starred (drives `star.fill` vs `star.slash.fill` on swipe). */
  starred?: boolean;
  /** Trailing swipe-to-dismiss accessibility label when the row supports closing (e.g., DM rows). */
  dismissLabel?: string;
}

export interface ChatListAction {
  id: string;
  label: string;
  icon: string;
  /** Toggle state for filter-like actions (e.g. Unread only). */
  active?: boolean;
}

/** Top header bar of a docked wide sidebar (title + trailing icon actions,
 *  matching Desktop and Duo Members/Computers `<Sidebar>`). */
export interface ChatListSidebarHeader {
  title: string;
  actions: ChatListAction[];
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
  /** Inner horizontal inset for rows, pills, headers, and filters. */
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
  /** Top header bar pinned above a docked wide sidebar (title + icon actions). */
  sidebarHeader?: ChatListSidebarHeader;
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
  | { kind: "headerAction"; key: string; id: string }
  | { kind: "star"; key: string; id: string }
  | { kind: "dismiss"; key: string; id: string }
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
  id: "members" | "computers" | "join-invite" | "settings";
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
  | {
      kind: "open";
      key: string;
      id: "edit" | "members" | "computers" | "join-invite" | "settings";
    }
  | { kind: "retryActivity"; key: string };

/** Native iOS Me tab page, styled in native insetGrouped iOS chrome. */
export interface MePageCapability {
  sync(state: MePageState): Promise<void>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: MePageEvent) => void): Promise<() => void>;
}
