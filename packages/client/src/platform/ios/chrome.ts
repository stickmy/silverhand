/** Native iOS floating chrome: Composer, SelectionBar, Banner, Toast,
 *  wide NavRail, and wide ChannelHeader. */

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
/** Secondary action rendered beside the native send button (e.g. "Save draft"). */
export interface ComposerSecondaryAction {
  id: string;
  label: string;
  /** Compiled glyph identifier in `Assets.xcassets/Glyphs`. */
  icon: string;
  enabled: boolean;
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
  /** Optional secondary circular action button rendered to the left of Send. */
  secondaryAction?: ComposerSecondaryAction;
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
  /** Draft attachments floating above the composer; absent while none are attached. */
  attachments?: ComposerAttachment[];
  /** Active quote-reply preview floating above the composer; absent when not quoting. */
  quote?: ComposerQuotePreview;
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
  /** Server-advertised attachment byte limit for native pre-read checks; omitted while unknown. */
  maxAttachmentBytes?: number;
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
  /** Every agent running; with more than one a tap offers them to choose. */
  agents: ComposerActivityAgent[];
}
export interface ComposerActivityAgent {
  id: string;
  face: ComposerPickerIcon;
  title: string;
  detail: string;
  since: number;
}
/** One draft attachment chip rendered above the native composer. */
export interface ComposerAttachment {
  id: string;
  filename: string;
  /** Formatted file size once read; omitted while uploading. */
  sizeLabel?: string;
  /** Compose-time reference label (e.g. `Image #1`), set in monospace. */
  label?: string;
  state: "uploading" | "done" | "error";
  /** Upload/read error message, shown in error state. */
  error?: string;
  /** Local image or video poster preview URL (rasterized to base64 PNG before crossing the bridge). */
  preview?: string;
  isImage: boolean;
  /** Coarse media kind for native chip iconography and video play badge. */
  mediaKind?: "image" | "video" | "audio" | "file";
  canPreview: boolean;
  canInsertLabel: boolean;
  canRemove: boolean;
  removeLabel: string;
  previewLabel?: string;
  insertLabel?: string;
}
export interface ComposerQuotePreview {
  messageId: string;
  authorName: string;
  authorAvatarPath?: string;
  authorInitial: string;
  excerpt: string;
  cancelLabel: string;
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
  /** Carries the text when the optional secondary action button is tapped. */
  | { kind: "secondaryAction"; key: string; id: string; text: string; caret: number }
  | { kind: "add"; key: string; id: string }
  | { kind: "pick"; key: string; id: string }
  | { kind: "activity"; key: string; id: string }
  | { kind: "attachmentRemove"; key: string; id: string }
  | { kind: "attachmentPreview"; key: string; id: string }
  | { kind: "attachmentInsertLabel"; key: string; id: string }
  | { kind: "quoteCancel"; key: string }
  | { kind: "join"; key: string }
  /** Files the user chose, announced before staging finishes so their cards show
   * at once; each later arrives in `files` under its `id`, or in `filesFailed`. */
  | { kind: "filesPending"; key: string; files: { id: string; name: string; type: string }[] }
  | {
      kind: "files";
      key: string;
      files: {
        id?: string;
        name: string;
        type: string;
        size: number;
        nativeRef: string;
        /** Tiny inline thumbnail data URL for image chips so full bytes never cross the bridge. */
        previewDataUrl?: string;
      }[];
    }
  | { kind: "filesFailed"; key: string; ids: string[]; reason?: "too_large" }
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
  /** Releases staged native file handles once uploaded or discarded. */
  releaseFiles?(refs: string[]): Promise<void>;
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
/** A persistent bottom-center glass pill native draws above the tab bar and
 *  bottom chrome (for example, a new-version changelog prompt). Unlike a toast,
 *  it stays until the user opens or dismisses it. */
export interface ReleaseNotice {
  id: string;
  /** Compiled glyph identifier from `Assets.xcassets/Glyphs`, e.g. `"changelog"`. */
  glyph?: string;
  /** Short primary label, e.g. `"v1.0 更新日志"`. */
  title: string;
  /** Compact trailing action pill label, e.g. `"查看"`. */
  actionLabel: string;
  /** Accessibility label for the close button. */
  dismissLabel: string;
  /** Resolved CSS accent color so icon and action pill follow the active theme. */
  accentColor?: string;
}
export type ReleaseNoticeEvent = { kind: "open" | "dismiss"; id: string };
export interface ReleaseNoticeCapability {
  show(notice: ReleaseNotice): Promise<void>;
  /** Without an id, dismisses whatever is showing. */
  dismiss(id?: string): Promise<void>;
  subscribe(handler: (event: ReleaseNoticeEvent) => void): Promise<() => void>;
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
