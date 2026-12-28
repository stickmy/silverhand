import { useEffect, useRef, useState, type RefObject } from "react";
import { attachmentMediaKind, type QuotedMessagePreviewDto } from "@silverhand/shared";
import type {
  ComposerAttachment,
  ComposerEvent,
  ComposerMenuItem,
  ComposerPicker,
  ComposerPickerIcon,
  ComposerQuotePreview,
  ComposerSecondaryAction,
  ComposerState,
} from "@silverhand/client";
import { presentAuthor } from "../model/author-presentation";
import { formatQuotedPreviewText } from "../quote-reply-to-composer";
import {
  AttachFileIcon,
  BotIcon,
  CameraIcon,
  HashIcon,
  ImageIcon,
  MentionIcon,
  UserIcon,
} from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { usePaneOverlayMode } from "@/components/layout/pane-overlay-state";
import { measurePaneRect, observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { useCompactLayout } from "@/navigation/layout";
import { usePageLive, usePageOverlayKey } from "@/navigation/page-stack";
import { getOptionalPlatform } from "@/platform";
import { agentAvatarImage } from "@/components/agent-avatar";
import { useMaxAttachmentBytes } from "@/features/session/server-environment";
import {
  releaseNativeDraftFiles,
  type CachedPendingAttachment as PendingAttachment,
  type NativeDraftFile,
} from "../composer-draft-cache";
import { formatBytes } from "../model/format-bytes";
import type { PickerItem } from "../model/composer-picker";
import { avatarUrlOf, type PickerView } from "../model/composer-picker-rows";
import { useOpenAgentActivity } from "./use-open-agent-activity";
import { useNativeComposerActivity } from "./use-native-composer-activity";
import { t } from "@/lib/i18n";

/** Whether the composer is drawn natively (iOS). */
export function useNativeComposerPlatform(): boolean {
  return getOptionalPlatform()?.composer !== undefined;
}

const activeSlotOwners = new Map<string, symbol>();

export function claimNativeComposerSlot(
  capability: NonNullable<ReturnType<typeof getOptionalPlatform>>["composer"],
  key: string,
  pane: HTMLElement | null,
): () => void {
  const token = Symbol(key);
  activeSlotOwners.set(key, token);
  return () => {
    queueMicrotask(() => {
      if (activeSlotOwners.get(key) !== token) {
        return;
      }
      activeSlotOwners.delete(key);
      clearMetrics(pane);
      if (capability) {
        void capability.remove(key).catch(() => {});
      }
    });
  };
}

type PaneFrame = { left: number; width: number; bottom: number };

/** The pane `host` sits in, as native lays a composer over it: null in the
 * compact layout, where the composer spans the screen, and undefined until
 * measured, as a screen-wide composer would replace the other pane's. */
function usePaneFrame(
  host: RefObject<HTMLElement | null>,
  enabled: boolean,
): PaneFrame | null | undefined {
  const compact = useCompactLayout();
  const [frame, setFrame] = useState<PaneFrame | undefined>(undefined);

  useEffect(() => {
    const pane = host.current?.closest<HTMLElement>("[data-panel]");
    if (!enabled || compact || !pane) {
      setFrame(undefined);
      return;
    }
    const measure = () => {
      const rect = measurePaneRect(pane);
      const left = Math.round(rect.left);
      const width = Math.round(rect.width);
      const bottom = Math.max(0, Math.round(window.innerHeight - rect.bottom));
      setFrame((previous) =>
        previous?.left === left && previous.width === width && previous.bottom === bottom
          ? previous
          : { left, width, bottom },
      );
    };
    return observePaneGeometry(pane, measure);
  }, [host, enabled, compact]);

  return compact ? null : frame;
}

const METRICS = ["rest", "reserve", "overlay", "picker"] as const;

/** Sets the composer's metrics on its pane, which the page clears
 * (`--native-composer-*`, mobile.css). Native measures from the window's
 * bottom, and the pane's end may sit above it (iPad's frame). */
function writeMetrics(
  host: HTMLElement | null,
  pane: HTMLElement | null,
  metrics: Extract<ComposerEvent, { kind: "metrics" }>,
): void {
  if (!host || !pane) {
    return;
  }
  const gap = Math.max(0, window.innerHeight - host.getBoundingClientRect().bottom);
  for (const name of METRICS) {
    const property = `--native-composer-${name}`;
    const value = name === "picker" ? metrics[name] : Math.max(0, metrics[name] - gap);
    pane.style.setProperty(property, `${value}px`);
  }
}

function clearMetrics(pane: HTMLElement | null): void {
  if (!pane) {
    return;
  }
  for (const name of METRICS) {
    pane.style.removeProperty(`--native-composer-${name}`);
  }
}

interface NativeComposerOptions {
  /** An element inside the composer's pane, whose page clears the composer. */
  host: RefObject<HTMLElement | null>;
  /** False while something covers the composer. */
  shown: boolean;
  draftKey: string;
  /** Null while the conversation does not exist yet (a direct-message draft). */
  conversationId: string | null;
  placeholder: string;
  enabled: boolean;
  canSend: boolean;
  /** Accessible label for the send button (defaults to `messages.send`). */
  sendLabel?: string;
  /** Optional secondary circular button rendered beside Send (e.g. Save draft). */
  secondaryAction?: ComposerSecondaryAction;
  /** Set false to hide the `+` attachment menu when text-only (defaults to true). */
  offersAttachments?: boolean;
  offersMentions: boolean;
  offersChannels: boolean;
  /** Set false to suppress the conversation's running-agent activity pill above this composer. */
  showActivity?: boolean;
  /** Request keyboard focus automatically when this composer becomes shown. */
  autoFocus?: boolean;
  /** The height of the page's controls floating above the composer. */
  accessoryHeight: number;
  /** The open `@` / `#` picker; null while none is open. */
  picker: PickerView | null;
  agentAvatarUrls: Map<string, string | null>;
  humanAvatarUrls: Map<string, string | null>;
  /** Limits the activity line to these agents; null shows all. */
  activityAgentIds: readonly string[] | null | undefined;
  /** Draft attachments rendered natively above the composer. */
  attachments?: readonly PendingAttachment[];
  /** Active quote-reply preview rendered natively above the composer. */
  quoteReply?: QuotedMessagePreviewDto | null;
  /** Custom quote preview (e.g. an artifact anchor) when not quoting a chat message. */
  customQuote?: ComposerQuotePreview | null;
  /** Keeps attachment removal disabled while a send is in flight. */
  removeAttachmentsDisabled?: boolean;
  draft: string;
  caret: number;
  onChange: (text: string, caret: number, composing: boolean) => void;
  onSend: (text: string, caret: number) => void;
  onSecondaryAction?: (id: string, text: string, caret: number) => void;
  onPick: (item: PickerItem) => void;
  onTrigger: (kind: "@" | "#") => void;
  onNativeFiles?: (files: NativeDraftFile[]) => void;
  /** Cards for files native has chosen before staging finishes (`filesPending`).
   *  Without them each file arrives through `onNativeFiles` once staged. */
  onReserveFiles?: (entries: { filename: string; contentType: string }[]) => string[];
  onFillNativeFile?: (key: string, file: NativeDraftFile) => void;
  onFailFile?: (key: string, reason?: "too_large") => void;
  onRemoveAttachment?: (key: string) => void;
  onPreviewAttachment?: (key: string) => void;
  onInsertAttachmentLabel?: (key: string) => void;
  onCancelQuoteReply?: () => void;
}

function nativeQuoteOf(quote: QuotedMessagePreviewDto): ComposerQuotePreview {
  const presentation = quote.author ? presentAuthor(quote.author) : null;
  const authorName = presentation?.label ?? "";
  const authorAvatarPath =
    quote.author && quote.author.status === "active"
      ? (quote.author.avatar_url ?? undefined)
      : undefined;
  const authorInitial = Array.from(authorName.trim())[0]?.toUpperCase() ?? "?";
  return {
    messageId: quote.id,
    authorName,
    authorAvatarPath,
    authorInitial,
    excerpt: formatQuotedPreviewText(quote),
    cancelLabel: t("messages.cancelQuoteReply"),
  };
}

function addMenu(
  offersAttachments: boolean,
  offersMentions: boolean,
  offersChannels: boolean,
): ComposerMenuItem[] {
  const items: ComposerMenuItem[] = [];
  if (offersAttachments) {
    items.push(
      {
        id: "camera",
        label: t("messages.takePhoto"),
        icon: iconMarkup(CameraIcon),
        pick: "camera",
      },
      { id: "photos", label: t("messages.photos"), icon: iconMarkup(ImageIcon), pick: "photos" },
      { id: "files", label: t("messages.files"), icon: iconMarkup(AttachFileIcon), pick: "files" },
    );
  }
  if (offersMentions) {
    items.push({
      id: "mention",
      label: t("messages.mentionAMember"),
      icon: iconMarkup(MentionIcon),
    });
  }
  if (offersChannels) {
    items.push({
      id: "channel",
      label: t("messages.referenceAChannel"),
      icon: iconMarkup(HashIcon),
    });
  }
  return items;
}

/** The picker's rows for native to draw, faces resolved to images or glyphs. */
function nativePickerOf(
  view: PickerView,
  agentAvatarUrls: Map<string, string | null>,
  humanAvatarUrls: Map<string, string | null>,
): ComposerPicker {
  const rows = view.rows.map(({ key, item, title, handle, detail, section, dimmed }) => {
    const url = avatarUrlOf(item, agentAvatarUrls, humanAvatarUrls);
    const image = item.kind === "agent" ? agentAvatarImage(item.agent.runtime, url) : url;
    const icon: ComposerPickerIcon =
      item.kind === "channel"
        ? { glyph: iconMarkup(HashIcon) }
        : image
          ? { image }
          : { glyph: iconMarkup(item.kind === "agent" ? BotIcon : UserIcon), ground: true };
    return { id: key, title, handle, detail, section, dimmed, icon };
  });
  // One line under the native list: the source's state outranks the count.
  return { rows, footer: view.status?.label ?? view.more ?? undefined };
}

function nativeAttachmentsOf(
  items: readonly PendingAttachment[],
  removeDisabled: boolean,
): ComposerAttachment[] {
  return items.map((item) => {
    const uploading = item.state === "uploading";
    const mediaKind = attachmentMediaKind(item.contentType, item.filename) ?? "file";
    const isImage = mediaKind === "image";
    const hasVisualPreview = Boolean((isImage || mediaKind === "video") && item.previewUrl);
    const canPreview = Boolean(isImage && item.previewUrl);
    const canInsertLabel = Boolean(!removeDisabled && item.label && item.state !== "error");

    return {
      id: item.key,
      filename: item.filename,
      sizeLabel: uploading ? undefined : formatBytes(item.size),
      label: item.label,
      state: item.state,
      error: item.error,
      preview: hasVisualPreview ? item.previewUrl : undefined,
      isImage,
      mediaKind,
      canPreview,
      canInsertLabel,
      canRemove: !removeDisabled,
      removeLabel: t("messages.removeAttachment"),
      previewLabel: canPreview ? t("messages.previewImage") : undefined,
      insertLabel:
        canInsertLabel && item.label ? t("messages.insertInto", { label: item.label }) : undefined,
    };
  });
}

/**
 * Hands text editing to the native composer while this page is on screen.
 * The draft stays here: native reports each edit, and an edit made here
 * (a pick, a quote, a send clearing it) goes back as the text native shows.
 */
export function useNativeComposer(options: NativeComposerOptions): {
  focusText: (text: string, caret: number) => void;
} {
  const { draft, caret, picker } = options;
  const platform = getOptionalPlatform();
  const capability = platform?.composer;
  const compact = useCompactLayout();
  const live = usePageLive();
  const overlayMode = usePaneOverlayMode();
  const ownsPageStack = Boolean(platform?.navigation?.ownsPageStack);
  const stackMounted = live || (compact && ownsPageStack);
  const native = useNativeComposerPlatform();
  const wanted = overlayMode === "active" && options.shown && stackMounted && native;
  const activity = useNativeComposerActivity(
    options.conversationId,
    options.activityAgentIds,
    native && options.showActivity !== false,
  );
  const openAgentActivity = useOpenAgentActivity();
  const key = usePageOverlayKey(options.draftKey);
  const frame = usePaneFrame(options.host, wanted);
  const maxAttachmentBytes = useMaxAttachmentBytes();
  const shown = wanted && frame !== undefined;
  const state: ComposerState = {
    key,
    placeholder: options.placeholder,
    enabled: options.enabled,
    canSend: options.canSend,
    sendLabel: options.sendLabel ?? t("messages.send"),
    addLabel: t("messages.add"),
    secondaryAction: options.secondaryAction,
    add: addMenu(
      options.offersAttachments !== false,
      options.offersMentions,
      options.offersChannels,
    ),
    accessoryHeight: options.accessoryHeight,
    picker: picker
      ? nativePickerOf(picker, options.agentAvatarUrls, options.humanAvatarUrls)
      : undefined,
    activity,
    attachments:
      options.attachments && options.attachments.length > 0
        ? nativeAttachmentsOf(options.attachments, Boolean(options.removeAttachmentsDisabled))
        : undefined,
    quote:
      options.customQuote ?? (options.quoteReply ? nativeQuoteOf(options.quoteReply) : undefined),
    frame: frame ?? undefined,
    maxAttachmentBytes: maxAttachmentBytes ?? undefined,
  };
  const latest = useRef({ ...options, openAgentActivity });
  latest.current = { ...options, openAgentActivity };
  // The text native shows, so its own edits are not sent back to it.
  const shownText = useRef<string | null>(null);
  const serialized = JSON.stringify(state);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    const host = options.host.current;
    const pane = host?.closest<HTMLElement>("[data-panel]") ?? null;
    const releaseSlot = claimNativeComposerSlot(capability, key, pane);
    // Native ids of files announced in `filesPending`, to the cards held for them.
    const reservedKeys = new Map<string, string>();
    const listening = capability.subscribe((event) => {
      if (event.key !== key) {
        return;
      }
      if (event.kind === "metrics") {
        writeMetrics(host, pane, event);
      } else if (event.kind === "change") {
        shownText.current = event.text;
        latest.current.onChange(event.text, event.caret, event.composing);
      } else if (event.kind === "send") {
        shownText.current = event.text;
        latest.current.onSend(event.text, event.caret);
      } else if (event.kind === "secondaryAction") {
        shownText.current = event.text;
        latest.current.onSecondaryAction?.(event.id, event.text, event.caret);
      } else if (event.kind === "pick") {
        const row = latest.current.picker?.rows.find((candidate) => candidate.key === event.id);
        if (row) {
          latest.current.onPick(row.item);
        }
      } else if (event.kind === "activity") {
        latest.current.openAgentActivity(event.id);
      } else if (event.kind === "attachmentRemove") {
        latest.current.onRemoveAttachment?.(event.id);
      } else if (event.kind === "attachmentPreview") {
        latest.current.onPreviewAttachment?.(event.id);
      } else if (event.kind === "attachmentInsertLabel") {
        latest.current.onInsertAttachmentLabel?.(event.id);
      } else if (event.kind === "quoteCancel") {
        latest.current.onCancelQuoteReply?.();
      } else if (event.kind === "add") {
        if (event.id === "mention" || event.id === "channel") {
          latest.current.onTrigger(event.id === "mention" ? "@" : "#");
        }
      } else if (event.kind === "filesPending") {
        const keys =
          latest.current.onReserveFiles?.(
            event.files.map((file) => ({ filename: file.name, contentType: file.type })),
          ) ?? [];
        event.files.forEach((file, index) => {
          const reserved = keys[index];
          if (reserved) {
            reservedKeys.set(file.id, reserved);
          }
        });
      } else if (event.kind === "filesFailed") {
        for (const id of event.ids) {
          const reserved = reservedKeys.get(id);
          reservedKeys.delete(id);
          if (reserved) {
            latest.current.onFailFile?.(reserved, event.reason);
          }
        }
      } else if (event.kind === "files") {
        const loose: NativeDraftFile[] = [];
        for (const file of event.files) {
          const nativeFile: NativeDraftFile = {
            nativeRef: file.nativeRef,
            filename: file.name,
            contentType: file.type || "application/octet-stream",
            size: file.size,
            previewDataUrl: file.previewDataUrl,
          };
          const reserved = file.id === undefined ? undefined : reservedKeys.get(file.id);
          if (file.id !== undefined) {
            reservedKeys.delete(file.id);
          }
          if (reserved && latest.current.onFillNativeFile) {
            latest.current.onFillNativeFile(reserved, nativeFile);
          } else {
            loose.push(nativeFile);
          }
        }
        if (loose.length > 0) {
          if (latest.current.onNativeFiles) {
            latest.current.onNativeFiles(loose);
          } else {
            releaseNativeDraftFiles(loose.map((item) => item.nativeRef));
          }
        }
      }
    });
    return () => {
      void listening.then((remove) => {
        remove();
      });
      shownText.current = null;
      releaseSlot();
    };
  }, [capability, shown, key, options.host]);

  // After the listener above, so it hears native's first metrics.
  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    void capability.sync(JSON.parse(serialized) as ComposerState).catch(() => {});
  }, [capability, shown, serialized]);

  const autoFocused = useRef(false);
  useEffect(() => {
    if (!shown) {
      autoFocused.current = false;
    }
  }, [shown, key]);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    const wantsFocus = Boolean(options.autoFocus && live && !autoFocused.current);
    if (!wantsFocus && draft === shownText.current) {
      return;
    }
    if (wantsFocus) {
      autoFocused.current = true;
    }
    shownText.current = draft;
    void capability.setText({ key, text: draft, caret, focus: wantsFocus }).catch(() => {});
  }, [capability, shown, live, key, draft, caret, options.autoFocus]);

  return {
    focusText: (text, nextCaret) => {
      if (!shown || !live || !capability) {
        return;
      }
      shownText.current = text;
      void capability.setText({ key, text, caret: nextCaret, focus: true }).catch(() => {});
    },
  };
}

export interface NativeJoinBarOptions {
  host: RefObject<HTMLElement | null>;
  shown: boolean;
  draftKey: string;
  label: string;
  joining: boolean;
  disabled: boolean;
  onJoin: () => void;
}

/**
 * Hands the non-member public-channel Join capsule to the native composer
 * overlay for pane `draftKey`. Shares slot ownership with `useNativeComposer`
 * so joining morphs the native capsule into the message composer in-place
 * without dropping bottom clearance.
 */
export function useNativeJoinBar(options: NativeJoinBarOptions): void {
  const platform = getOptionalPlatform();
  const capability = platform?.composer;
  const compact = useCompactLayout();
  const live = usePageLive();
  const overlayMode = usePaneOverlayMode();
  const ownsPageStack = Boolean(platform?.navigation?.ownsPageStack);
  const stackMounted = live || (compact && ownsPageStack);
  const native = useNativeComposerPlatform();
  const wanted =
    overlayMode === "active" &&
    options.shown &&
    stackMounted &&
    native &&
    options.draftKey.length > 0;
  const key = usePageOverlayKey(options.draftKey);
  const frame = usePaneFrame(options.host, wanted);
  const shown = wanted && frame !== undefined;
  const state: ComposerState = {
    key,
    placeholder: "",
    enabled: !options.disabled && !options.joining,
    canSend: false,
    sendLabel: "",
    addLabel: "",
    add: [],
    accessoryHeight: 0,
    join: {
      label: options.label,
      busy: options.joining,
    },
    frame: frame ?? undefined,
  };
  const latest = useRef(options);
  latest.current = options;
  const serialized = JSON.stringify(state);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    const host = options.host.current;
    const pane = host?.closest<HTMLElement>("[data-panel]") ?? null;
    const releaseSlot = claimNativeComposerSlot(capability, key, pane);
    const listening = capability.subscribe((event) => {
      if (event.key !== key) {
        return;
      }
      if (event.kind === "metrics") {
        writeMetrics(host, pane, event);
      } else if (event.kind === "join") {
        if (!latest.current.disabled && !latest.current.joining) {
          latest.current.onJoin();
        }
      }
    });
    return () => {
      void listening.then((remove) => {
        remove();
      });
      releaseSlot();
    };
  }, [capability, shown, key, options.host]);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    void capability.sync(JSON.parse(serialized) as ComposerState).catch(() => {});
  }, [capability, shown, serialized]);
}
