import { AnimatePresence } from "motion/react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { AttachFileIcon, HashIcon, MentionIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { pendingAttachmentsBlockSend } from "@/features/messages/composer-draft-cache";
import { onQuoteToComposer, spliceQuoteIntoDraft } from "@/features/messages/quote-to-composer";
import { onQuoteReplyInComposer } from "@/features/messages/quote-reply-to-composer";
import { ComposerQuoteBar } from "./quote-reply-preview";
import { onMentionInComposer } from "@/features/messages/mention-to-composer";
import { draftRecipients } from "@/features/messages/model/composer-notify";
import { useEventCallback } from "@/hooks/use-event-callback";
import { usePageLive } from "@/navigation/page-stack";
import { useComposerDirectory } from "../hooks/use-composer-directory";
import { useChannelComposerDraft } from "../hooks/use-composer-draft";
import { useNativeComposer, useNativeComposerPlatform } from "../hooks/use-native-composer";
import {
  detectTrigger,
  formatPickInsertion,
  selectPickerView,
  type PickerItem,
} from "../model/composer-picker";
import { MAX_ATTACHMENTS, shouldInterceptOversizedPaste } from "../model/oversize-paste";
import { ComposerActivityHeader } from "./composer-activity-header";
import { PickerMenu } from "./composer-picker-menu";
import { pickerViewOf } from "../model/composer-picker-rows";
import { Lightbox } from "./lightbox";
import {
  AttachmentChip,
  PendingAttachmentMotion,
  PendingAttachmentTray,
} from "./pending-attachment-tray";
import { t } from "@/lib/i18n";

export { effectiveContentType } from "../hooks/use-composer-draft";

interface ComposerProps {
  conversationId: string;
  /** Where `@` and `#` candidates come from, projected once by the pane owner. */
  directory: ComposerDirectory;
  /** Replies into this root's reply cluster, with a draft of its own. */
  threadRootId?: string;
  disabled: boolean;
  archived?: boolean;
  /** The conversation can never accept another message (a direct pair whose
   *  counterpart is gone). */
  readOnly?: boolean;
  /** Limits the activity bubble to these agents; null shows all. */
  activityAgentIds?: readonly string[] | null;
  /** Another view covers the composer (a view tab in front of the chat). */
  covered?: boolean;
}

const MAX_TEXTAREA_HEIGHT = 192; // Tailwind max-h-48.

/** The toolbar's icon buttons: quiet, ground only on hover. The composer shell
 *  is already the frame. */
export const COMPOSER_TOOL_CLASS =
  "inline-flex size-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-elevated hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Message composer with `@` mention and `#` channel pickers.
 *
 * `@` or `#` opens the picker unless the character before it ends another
 * token (an email, a path); CJK prose needs no space. While the picker has
 * matches, Enter and Tab pick instead of sending.
 */
export function Composer({
  conversationId,
  directory,
  threadRootId,
  disabled: disabledProp,
  archived = false,
  readOnly = false,
  activityAgentIds,
  covered = false,
}: ComposerProps): JSX.Element {
  // Every send and attach path gates on one flag; only the placeholder tells
  // the reasons apart.
  const disabled = disabledProp || archived || readOnly;
  const pageLive = usePageLive();
  const sources = useComposerDirectory(directory, conversationId);
  const composer = useChannelComposerDraft({
    conversationId,
    threadRootId,
    disabled,
    mentionSource: sources.mentionSource,
    refetchMentionResolver: sources.refetchMentionResolver,
  });
  const { draftKey, draft, caret, pending } = composer;

  // `isComposing` is unreliable on some CJK IMEs: the Enter that confirms a
  // candidate can arrive with it false, so composition is tracked explicitly.
  const [composing, setComposing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [active, setActive] = useState(0);
  // Escape hides the picker for the trigger at this position.
  const [dismissedPos, setDismissedPos] = useState<number | null>(null);
  const [previewing, setPreviewing] = useState<{
    url: string;
    alt: string;
    file?: File;
    nativeRef?: string;
    attachmentId?: string;
  } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const offersMentions = directory.kind !== "withheld";
  const offersChannels = sources.channelSource.offersChannels;
  const trigger = useMemo(
    () => (composing ? null : detectTrigger(draft, caret)),
    [draft, caret, composing],
  );
  const { items, hiddenCount, channelStatus } = useMemo(
    () => selectPickerView(trigger, sources.mentionSource, sources.channelSource),
    [trigger, sources.mentionSource, sources.channelSource],
  );
  const peopleSections = directory.kind !== "withheld" && trigger?.kind === "@";
  // Cross-workspace channel rows name their workspace.
  const showChannelWorkspace = directory.kind === "viewer" && trigger?.kind === "#";
  // `#` opens on zero rows while its source loads, so loading does not read as
  // "no channels"; `@` opens only on rows.
  const menuOpen = !!trigger && (items.length > 0 || channelStatus !== "complete");
  const dismissed = trigger != null && dismissedPos === trigger.pos;
  const pickerShown = menuOpen && !dismissed;
  const pickerView = useMemo(
    () => pickerViewOf({ items, hiddenCount, channelStatus, peopleSections, showChannelWorkspace }),
    [items, hiddenCount, channelStatus, peopleSections, showChannelWorkspace],
  );
  const sendDisabled =
    disabled ||
    composer.sending ||
    pendingAttachmentsBlockSend(pending) ||
    (!draft.trim() && pending.filter((p) => p.state === "done").length === 0);

  const recipients = useMemo(
    () => draftRecipients(draft, sources.mentionSource.resolveShorthand),
    [draft, sources.mentionSource.resolveShorthand],
  );

  const native = useNativeComposerPlatform();
  const nativeHostRef = useRef<HTMLDivElement>(null);
  const placeholder = archived
    ? t("messages.thisConversationIsArchived")
    : readOnly
      ? "This conversation is read-only"
      : disabled
        ? t("messages.thisConversationIsClosed")
        : t("messages.message");
  const nativeComposer = useNativeComposer({
    host: nativeHostRef,
    shown: native && !covered,
    draftKey,
    conversationId,
    placeholder,
    enabled: !disabled,
    canSend: !sendDisabled,
    offersMentions,
    offersChannels,
    accessoryHeight: 0,
    picker: pickerShown ? pickerView : null,
    agentAvatarUrls: sources.agentAvatarUrls,
    humanAvatarUrls: sources.humanAvatarUrls,
    activityAgentIds,
    attachments: pending,
    quoteReply: composer.quoteReply,
    draft,
    caret,
    onChange: (text, nextCaret, nextComposing) => {
      setComposing(nextComposing);
      composer.updateDraft(text, nextCaret);
    },
    onSend: (text, nextCaret) => {
      setComposing(false);
      if (text !== composer.current().text) {
        composer.updateDraft(text, nextCaret);
      }
      composer.submit();
    },
    onPick: insertPick,
    onTrigger: insertTrigger,
    onNativeFiles: (files) => composer.addNativeFiles(files),
    onReserveFiles: (entries) => composer.reservePending(entries),
    onFillNativeFile: (key, file) => composer.fillPendingNative(key, file),
    onFailFile: (key, reason) => composer.failPending(key, reason),
    onRemoveAttachment: (key) => composer.removePending(key),
    onPreviewAttachment: (key) => {
      const item = pending.find((candidate) => candidate.key === key);
      if (item?.contentType.startsWith("image/") && item.previewUrl) {
        setPreviewing({
          url: item.previewUrl,
          alt: item.filename,
          file: item.file,
          nativeRef: item.nativeRef,
          attachmentId: item.attachment?.id,
        });
      }
    },
    onInsertAttachmentLabel: (key) => {
      const item = pending.find((candidate) => candidate.key === key);
      if (item?.label && item.state !== "error") {
        insertLabel(item.label);
      }
    },
    onCancelQuoteReply: () => composer.setQuoteReply(null),
  });

  useEffect(() => {
    resizeTextarea(ref.current);
  }, [draft]);

  useEffect(() => {
    if (active >= items.length) {
      setActive(0);
    }
  }, [items.length, active]);

  useEffect(() => {
    setActive(0);
  }, [trigger?.pos, trigger?.kind]);

  useEffect(() => {
    if (!trigger) {
      if (dismissedPos !== null) {
        setDismissedPos(null);
      }
      return;
    }
    if (dismissedPos !== null && dismissedPos !== trigger.pos) {
      setDismissedPos(null);
    }
  }, [trigger, dismissedPos]);

  useEffect(() => {
    if (disabled || !pageLive) {
      return;
    }
    return onQuoteToComposer(draftKey, (text) => {
      const { text: current, caret: currentCaret } = composer.current();
      const pos = ref.current?.selectionStart ?? currentCaret;
      const next = spliceQuoteIntoDraft(current, pos, text);
      applyEdit(next.text, next.caret);
    });
  }, [draftKey, disabled, pageLive]);

  const insertMention = useEventCallback((handle: string) => insertAtCaret(`@${handle} `, /\S$/));
  useEffect(() => {
    if (disabled || !pageLive) {
      return;
    }
    return onMentionInComposer(draftKey, insertMention);
  }, [draftKey, disabled, pageLive, insertMention]);

  const applyQuoteReply = useEventCallback((preview: NonNullable<typeof composer.quoteReply>) => {
    composer.setQuoteReply(preview);
    if (native) {
      const { text: current, caret: currentCaret } = composer.current();
      nativeComposer.focusText(current, currentCaret);
    } else {
      requestAnimationFrame(() => ref.current?.focus());
    }
  });
  useEffect(() => {
    if (disabled || !pageLive) {
      return;
    }
    return onQuoteReplyInComposer(draftKey, applyQuoteReply);
  }, [draftKey, disabled, pageLive, applyQuoteReply]);

  /** Applies an edit made outside typing, then puts focus and the caret back
   *  after React writes the value (a selection set before that is lost). */
  function applyEdit(nextDraft: string, nextCaret: number): void {
    composer.updateDraft(nextDraft, nextCaret);
    if (native) {
      nativeComposer.focusText(nextDraft, nextCaret);
      return;
    }
    requestAnimationFrame(() => {
      const node = ref.current;
      if (!node) {
        return;
      }
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
      composer.updateCaret(nextCaret);
    });
  }

  /** Inserts `text` at the caret; `pad` adds a space before it when it would
   *  otherwise join the previous word. */
  function insertAtCaret(text: string, pad: RegExp): void {
    const { text: current, caret: currentCaret } = composer.current();
    const pos = ref.current?.selectionStart ?? currentCaret;
    const before = current.slice(0, pos);
    const lead = pad.test(before) ? " " : "";
    applyEdit(before + lead + text + current.slice(pos), before.length + lead.length + text.length);
  }

  function insertPick(item: PickerItem): void {
    if (!trigger) {
      return;
    }
    const before = draft.slice(0, trigger.pos);
    const after = draft.slice(trigger.pos + 1 + trigger.query.length);
    // The trailing space ends the handle, so the next keystroke does not
    // continue it.
    const insertion = `${formatPickInsertion(item)} `;
    applyEdit(before + insertion + after, (before + insertion).length);
  }

  function insertTrigger(kind: "@" | "#"): void {
    setDismissedPos(null);
    insertAtCaret(kind, /[\w/]$/);
  }

  /** The label stays plain text: deleting it keeps the attachment. */
  function insertLabel(label: string): void {
    insertAtCaret(`${label} `, /\S$/);
  }

  function onDrop(e: DragEvent<HTMLFormElement>): void {
    e.preventDefault();
    setDragOver(false);
    if (disabled) {
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      composer.addFiles(e.dataTransfer.files);
    }
  }

  function onDragOver(e: DragEvent<HTMLFormElement>): void {
    if (disabled) {
      return;
    }
    if (Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      setDragOver(true);
    }
  }

  function onDragLeave(e: DragEvent<HTMLFormElement>): void {
    // Child traversal fires dragleave too; only leaving the form counts.
    if (e.currentTarget === e.target) {
      setDragOver(false);
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>): void {
    if (disabled) {
      return;
    }
    // Only files are intercepted, so a plain text paste and IME stay native.
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      composer.addFiles(files);
      return;
    }
    // A multi-megabyte paste becomes a text attachment instead of entering the
    // textarea. At capacity it falls through; the send path converts it then.
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (shouldInterceptOversizedPaste(text, composer.current().pendingCount)) {
      e.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      composer.addFiles([new File([text], `pasted-text-${stamp}.txt`, { type: "text/plain" })]);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (menuOpen && !dismissed) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (trigger) {
          setDismissedPos(trigger.pos);
        }
        return;
      }
      if (items.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActive((i) => (i + 1) % items.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActive((i) => (i - 1 + items.length) % items.length);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          if (composing || e.nativeEvent.isComposing) {
            return;
          }
          e.preventDefault();
          const pick = items[active];
          if (pick) {
            insertPick(pick);
          }
          return;
        }
      }
    }

    if (e.key === "Escape" && composer.quoteReply) {
      e.preventDefault();
      composer.setQuoteReply(null);
      return;
    }

    if (e.key !== "Enter" || e.shiftKey) {
      return;
    }
    if (composing || e.nativeEvent.isComposing) {
      return;
    }
    e.preventDefault();
    composer.submit();
  }

  function onSubmit(e: FormEvent): void {
    e.preventDefault();
    composer.submit();
  }

  const tray = (
    <AnimatePresence initial={false} key={draftKey}>
      {pending.length > 0 ? (
        <PendingAttachmentTray key="attachments">
          <AnimatePresence initial={false} mode="popLayout" propagate>
            {pending.map((p) => (
              <PendingAttachmentMotion key={p.key}>
                <AttachmentChip
                  item={p}
                  onRemove={() => composer.removePending(p.key)}
                  onInsertLabel={
                    p.label && p.state !== "error" ? () => insertLabel(p.label!) : undefined
                  }
                  onPreview={
                    p.contentType.startsWith("image/") && p.previewUrl
                      ? () => setPreviewing({ url: p.previewUrl!, alt: p.filename, file: p.file })
                      : undefined
                  }
                />
              </PendingAttachmentMotion>
            ))}
          </AnimatePresence>
        </PendingAttachmentTray>
      ) : null}
    </AnimatePresence>
  );
  const picker =
    pickerShown && !native ? (
      <PickerMenu
        view={pickerView}
        active={active}
        onPick={insertPick}
        onHover={setActive}
        agentAvatarUrls={sources.agentAvatarUrls}
        humanAvatarUrls={sources.humanAvatarUrls}
      />
    ) : null;
  const lightbox = (
    <Lightbox
      open={previewing !== null}
      onOpenChange={(open) => {
        if (!open) {
          setPreviewing(null);
        }
      }}
      src={previewing?.url ?? ""}
      alt={previewing?.alt ?? ""}
      file={previewing?.file}
      nativeRef={previewing?.nativeRef}
      attachmentId={previewing?.attachmentId}
    />
  );

  if (native) {
    // The native composer and its attachment tray float over the page; this
    // holds the pane measurement anchor and the native preview trigger.
    return (
      <div ref={nativeHostRef} data-native-composer aria-hidden={covered || undefined}>
        {lightbox}
      </div>
    );
  }

  return (
    <form
      data-composer
      onSubmit={onSubmit}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      className={
        "shrink-0 border-t border-border-subtle bg-(--pane-bg) px-3 py-3 " +
        (dragOver ? "[outline:2px_solid_var(--border-focus)] -outline-offset-2" : "")
      }
    >
      <div data-composer-stack className="relative">
        {covered ? null : (
          // Above the attachments and the shell, out of flow so a run starting
          // or ending never resizes the message list. Hidden under a covering tab.
          <ComposerActivityHeader
            conversationId={conversationId}
            restrictToAgentIds={activityAgentIds}
          />
        )}
        {tray}
        <div data-composer-frame className="relative">
          {picker}
          <div
            data-composer-shell
            className="flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-bg-floating focus-within:border-border-focus"
          >
            {composer.quoteReply ? (
              <ComposerQuoteBar
                quote={composer.quoteReply}
                onCancel={() => composer.setQuoteReply(null)}
              />
            ) : null}
            <div data-composer-editor>
              <textarea
                ref={ref}
                value={draft}
                data-composer-input
                onChange={(e) => {
                  composer.updateDraft(
                    e.target.value,
                    e.target.selectionStart ?? e.target.value.length,
                  );
                }}
                onKeyUp={(e) => composer.updateCaret(e.currentTarget.selectionStart ?? 0)}
                onClick={(e) => composer.updateCaret(e.currentTarget.selectionStart ?? 0)}
                onSelect={(e) => composer.updateCaret(e.currentTarget.selectionStart ?? 0)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                disabled={disabled}
                placeholder={placeholder}
                className="block max-h-48 min-h-15 w-full resize-none bg-transparent px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  composer.addFiles(e.target.files);
                }
                // Reset, so choosing the same file again still fires.
                e.target.value = "";
              }}
            />
            <div
              data-composer-toolbar
              className="flex items-center justify-between gap-2 px-2 py-1.5"
            >
              {/* `@` and `#` are absent, not disabled, where the arm offers no
                candidates: a picker that opens on nothing is worse than none. */}
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={disabled || pending.length >= MAX_ATTACHMENTS}
                  title={t("messages.attachAFile")}
                  className={COMPOSER_TOOL_CLASS}
                >
                  <AttachFileIcon className="size-4" />
                </button>
                {offersMentions ? (
                  <button
                    type="button"
                    onClick={() => insertTrigger("@")}
                    disabled={disabled}
                    title={t("messages.mentionAMember")}
                    aria-label={t("messages.mentionAMember")}
                    data-composer-tool="mention"
                    className={COMPOSER_TOOL_CLASS}
                  >
                    <MentionIcon className="size-4" />
                  </button>
                ) : null}
                {offersChannels ? (
                  <button
                    type="button"
                    onClick={() => insertTrigger("#")}
                    disabled={disabled}
                    title={t("messages.referenceAChannel")}
                    aria-label={t("messages.referenceAChannel")}
                    data-composer-tool="channel"
                    className={COMPOSER_TOOL_CLASS}
                  >
                    <HashIcon className="size-4" />
                  </button>
                ) : null}
              </div>
              {recipients.length > 0 ? (
                <span
                  data-composer-notify
                  className="ml-auto min-w-0 truncate text-(length:--text-meta) text-text-muted"
                >
                  {t("messages.willNotify", { names: recipients.map((h) => `@${h}`).join(" ") })}
                </span>
              ) : null}
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={sendDisabled}
                title={t("messages.sendEnter")}
                data-composer-action="send"
                data-sticker
                data-sticker-size="md"
                className="h-7"
              >
                {t("messages.send")}
              </Button>
            </div>
          </div>
        </div>
      </div>
      {lightbox}
    </form>
  );
}

export function resizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) {
    return;
  }
  el.style.height = "auto";
  const nextHeight = Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT);
  el.style.height = `${nextHeight}px`;
  el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
}
