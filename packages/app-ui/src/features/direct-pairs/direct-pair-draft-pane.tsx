import { MobileNavigationSlot } from "@/components/layout/mobile-header-slot";
import { useNativeBar } from "@/components/layout/native-page-bar";
import { DirectDraftSkeleton } from "./direct-draft-skeleton";
import { getCurrentUserId } from "@/features/session/current-user";
import { AnimatePresence } from "motion/react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { AttachFileIcon } from "@/icons";
import { COMPOSER_TOOL_CLASS, resizeTextarea } from "@/features/messages/components/composer";
import {
  formatAttachmentLimit,
  useDeferredComposerDraft,
  type ComposerSendPayload,
} from "@/features/messages/hooks/use-composer-draft";
import {
  useMaxAttachmentBytes,
  useMaxFirstSendAttachmentBytes,
} from "@/features/session/server-environment";
import { Lightbox } from "@/features/messages/components/lightbox";
import {
  AttachmentChip,
  PendingAttachmentMotion,
  PendingAttachmentTray,
} from "@/features/messages/components/pending-attachment-tray";
import {
  directDraftKey,
  pendingAttachmentsBlockSend,
} from "@/features/messages/composer-draft-cache";
import { MAX_ATTACHMENTS } from "@/features/messages/model/oversize-paste";
import {
  useNativeComposer,
  useNativeComposerPlatform,
} from "@/features/messages/hooks/use-native-composer";
import { DirectMessageBeginning } from "@/features/conversation-shell/components/channel-view/channel-intro";
import {
  ConversationHeaderIdentity,
  useHeaderIdentityIcon,
} from "@/features/conversation-shell/components/channel-view/conversation-header-identity";
import { focusAgentSideSection } from "@/features/agents/components/agent-view";
import { useNav } from "@/router";
import { paneChrome } from "@/components/layout/pane-chrome";
import { ApiError } from "@/lib/api";
import type { DirectMessageTarget } from "./target";
import { useDraftCounterpart } from "./use-draft-counterpart";

import { decideDraftHandoff, useDirectPairs, useInitiateDirectMessage } from "./hooks";
import { t } from "@/lib/i18n";

interface DirectPairDraftPaneProps {
  target: DirectMessageTarget;
  onOpenPair: (conversationId: string) => void;
}

export function DirectPairDraftPane({ target, onOpenPair }: DirectPairDraftPaneProps): JSX.Element {
  const targetQuery = useDraftCounterpart(target);
  const counterpart = targetQuery.counterpart;
  const initiate = useInitiateDirectMessage(target);
  const maxAttachmentBytes = useMaxAttachmentBytes();
  const maxFirstSendAttachmentBytes = useMaxFirstSendAttachmentBytes();
  const [totalLimitError, setTotalLimitError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<{
    url: string;
    alt: string;
    file?: File;
    nativeRef?: string;
  } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attemptRef = useRef<{ id: string; userId: string; target: DirectMessageTarget }>();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pairs = useDirectPairs();
  const existingPair = pairs.find(
    (pair) => pair.counterpart.kind === target.kind && pair.counterpart.id === target.id,
  );

  // While the send is in flight the draft is frozen: the request already holds
  // its text and files, so an edit now would be lost or sent unseen.
  const sending = initiate.isPending;

  const sendFirstMessage = ({ content, attachments }: ComposerSendPayload): void => {
    const userId = getCurrentUserId();
    if (!userId) return;
    if (maxFirstSendAttachmentBytes !== null && attachments.length > 0) {
      const totalBytes = attachments.reduce((sum, item) => sum + item.size, 0);
      if (totalBytes > maxFirstSendAttachmentBytes) {
        setTotalLimitError(
          t("directPairs.totalAttachmentsTooLarge", {
            limit: formatAttachmentLimit(maxFirstSendAttachmentBytes),
          }),
        );
        return;
      }
    }
    setTotalLimitError(null);
    if (
      !attemptRef.current ||
      attemptRef.current.userId !== userId ||
      attemptRef.current.target.kind !== target.kind ||
      attemptRef.current.target.id !== target.id
    ) {
      attemptRef.current = { id: crypto.randomUUID(), userId, target };
    }
    void initiate
      .mutateAsync({
        content,
        client_message_id: attemptRef.current.id,
        attachments,
      })
      .then((ack) => {
        if (getCurrentUserId() !== userId) return;
        attemptRef.current = undefined;
        composer.clear();
        onOpenPair(ack.message.conversation_id);
      })
      .catch(() => {
        // The draft stays exactly as typed and the reason renders below the
        // composer from `initiate.error`. Both survive a pair appearing
        // underneath us mid-failure, because the handoff rule stays put while
        // either is live.
      });
  };

  const composer = useDeferredComposerDraft({
    draftKey: directDraftKey(target),
    disabled: sending,
    sending,
    send: sendFirstMessage,
    onEdit: () => {
      attemptRef.current = undefined;
      setTotalLimitError(null);
    },
  });
  const { draftKey, draft, caret, pending: files } = composer;

  // The line can come into existence without this pane's help — the participant
  // messaged the viewer first while the draft sat open, or our own first send
  // MINTED the pair and then failed to persist the message. Whether that means
  // "hand over" is one pure rule ({@link decideDraftHandoff}), not conditions
  // spread through this effect: the pane holds two things that exist nowhere else
  // (the unsent text and the unread failure), and an automatic handoff while
  // either is live discards it.
  const trimmed = draft.trim();
  const handoff = decideDraftHandoff({
    existingPairId: existingPair?.conversation_id ?? null,
    draftDirty: trimmed.length > 0 || files.length > 0,
    sendPending: initiate.isPending,
    sendFailed: initiate.isError || totalLimitError !== null,
  });
  const handoffTo = handoff.kind === "handoff" ? handoff.conversationId : null;
  useEffect(() => {
    if (handoffTo === null) return;
    onOpenPair(handoffTo);
  }, [handoffTo, onOpenPair]);

  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [draft]);

  const sendDisabled =
    (trimmed.length === 0 && files.length === 0) || sending || pendingAttachmentsBlockSend(files);
  // Same label rule the pair's own header will use once it exists
  // (`presentCounterpart`): the display name when the participant set one, the handle
  // otherwise — so the title does not change under the user on convergence.
  const title =
    counterpart?.status === "active" ? counterpart.display_name.trim() || counterpart.name : "";
  // The same title capsule the pair's own bar shows: the face and name, opening
  // the agent's Activity or the human's profile.
  const nav = useNav();
  const titleIcon = useHeaderIdentityIcon("counterpart", counterpart ?? null);
  const active = counterpart?.status === "active" ? counterpart : null;
  const native = useNativeBar(
    counterpart
      ? {
          title,
          titleAction: active
            ? active.kind === "agent"
              ? t("directPairs.opensActivity")
              : t("directPairs.opensProfile")
            : null,
          titleIcon: active ? titleIcon : undefined,
          actions: [],
          tabs: null,
          addTabs: null,
        }
      : null,
    {
      title: () => {
        if (active?.kind === "agent") {
          focusAgentSideSection(active.id, "activity");
          nav.openAgentPanel(active.id);
        } else if (active) {
          nav.openHumanPanel(active.id);
        }
      },
    },
  );

  const nativeComposer = useNativeComposerPlatform();
  const [accessoryHeight, setAccessoryHeight] = useState(0);
  const accessoryRef = useRef<HTMLDivElement>(null);
  const nativeHostRef = useRef<HTMLDivElement>(null);
  const nativeComposerApi = useNativeComposer({
    host: nativeHostRef,
    shown: nativeComposer && counterpart !== null,
    draftKey,
    conversationId: null,
    placeholder: t("directPairs.message"),
    enabled: !sending,
    canSend: !sendDisabled,
    offersMentions: false,
    offersChannels: false,
    accessoryHeight,
    picker: null,
    agentAvatarUrls: NO_AVATARS,
    humanAvatarUrls: NO_AVATARS,
    activityAgentIds: null,
    attachments: files,
    removeAttachmentsDisabled: sending,
    draft,
    caret,
    onChange: (text, nextCaret) => {
      composer.updateDraft(text, nextCaret);
    },
    onSend: (text, nextCaret) => {
      if (text !== composer.current().text) {
        composer.updateDraft(text, nextCaret);
      }
      composer.submit();
    },
    onPick: () => {},
    onTrigger: () => {},
    onNativeFiles: (list) => composer.addNativeFiles(list),
    onReserveFiles: (entries) => composer.reservePending(entries),
    onFillNativeFile: (key, file) => composer.fillPendingNative(key, file),
    onFailFile: (key, reason) => composer.failPending(key, reason),
    onRemoveAttachment: (key) => composer.removePending(key),
    onPreviewAttachment: (key) => {
      const item = files.find((candidate) => candidate.key === key);
      if (item?.contentType.startsWith("image/") && item.previewUrl) {
        setPreviewing({
          url: item.previewUrl,
          alt: item.filename,
          file: item.file,
          nativeRef: item.nativeRef,
        });
      }
    },
    onInsertAttachmentLabel: (key) => {
      const item = files.find((candidate) => candidate.key === key);
      if (item?.label && item.state !== "error" && !sending) {
        insertLabel(item.label);
      }
    },
  });

  useEffect(() => {
    const node = accessoryRef.current;
    if (!node) {
      return;
    }
    const observer = new ResizeObserver(() => setAccessoryHeight(Math.ceil(node.offsetHeight)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [nativeComposer, counterpart]);

  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    composer.submit();
  };

  const insertLabel = (label: string): void => {
    if (sending) return;
    const { text: currentText, caret: currentCaret } = composer.current();
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? currentCaret;
    const before = currentText.slice(0, pos);
    const insertion = `${before.length > 0 && !/\s$/.test(before) ? " " : ""}${label} `;
    const nextDraft = before + insertion + currentText.slice(pos);
    const nextCaret = before.length + insertion.length;
    composer.updateDraft(nextDraft, nextCaret);
    if (nativeComposer) {
      nativeComposerApi.focusText(nextDraft, nextCaret);
      return;
    }
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = e.clipboardData?.files;
    if (!pasted || pasted.length === 0) return;
    e.preventDefault();
    composer.addFiles(pasted);
  };

  const onDrop = (e: DragEvent<HTMLFormElement>): void => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) composer.addFiles(e.dataTransfer.files);
  };

  const onDragOver = (e: DragEvent<HTMLFormElement>): void => {
    if (sending || !Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    setDragOver(true);
  };

  const onDragLeave = (e: DragEvent<HTMLFormElement>): void => {
    if (e.currentTarget === e.target) setDragOver(false);
  };

  // IME-safe Enter, the same rule the real composer follows: a candidate-
  // confirming Enter must never send. Tracked via composition events because
  // `isComposing` alone is unreliable on some Chinese/Japanese IMEs.
  const [composing, setComposing] = useState(false);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== "Enter") return;
    if (e.shiftKey) return;
    if (composing || e.nativeEvent.isComposing) return;
    e.preventDefault();
    composer.submit();
  };

  const errorBannerText =
    totalLimitError ??
    (initiate.isError
      ? friendlyInitiateError(
          initiate.error,
          title,
          files.length > 0,
          maxAttachmentBytes,
          maxFirstSendAttachmentBytes,
        )
      : null);
  const sendError = errorBannerText ? (
    <div className="mb-2 text-xs text-error" role="alert">
      {errorBannerText}
    </div>
  ) : null;
  const tray = (
    <AnimatePresence initial={false}>
      {files.length > 0 ? (
        <PendingAttachmentTray key="attachments">
          <AnimatePresence initial={false} mode="popLayout" propagate>
            {files.map((item) => (
              <PendingAttachmentMotion key={item.key}>
                <AttachmentChip
                  item={item}
                  onRemove={() => composer.removePending(item.key)}
                  removeDisabled={sending}
                  onInsertLabel={
                    sending || item.state === "error" || !item.label
                      ? undefined
                      : () => insertLabel(item.label!)
                  }
                  onPreview={
                    item.contentType.startsWith("image/") && item.previewUrl
                      ? () =>
                          setPreviewing({
                            url: item.previewUrl!,
                            alt: item.filename,
                            file: item.file,
                            nativeRef: item.nativeRef,
                          })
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
  const lightbox = (
    <Lightbox
      open={previewing !== null}
      onOpenChange={(open) => {
        if (!open) setPreviewing(null);
      }}
      src={previewing?.url ?? ""}
      alt={previewing?.alt ?? ""}
      file={previewing?.file}
      nativeRef={previewing?.nativeRef}
    />
  );

  if (targetQuery.isLoading) {
    return (
      <main data-panel="chat" className="flex h-full min-w-0 flex-1 flex-col" style={paneChrome}>
        <DirectDraftSkeleton />
      </main>
    );
  }
  if (!counterpart) {
    // The route names a participant the viewer cannot read — the same answered
    // absence the pair arm renders, in the same words.
    return (
      <main
        data-panel="chat"
        className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-text-muted"
        style={paneChrome}
      >
        {t("directPairs.thisConversationIsntAvailable")}
      </main>
    );
  }

  return (
    <main
      data-panel="chat"
      className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      style={paneChrome}
    >
      {native.active ? (
        native.clearance
      ) : (
        <header
          data-conversation-header
          className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border-subtle px-4"
        >
          <MobileNavigationSlot />
          <ConversationHeaderIdentity
            identity="counterpart"
            title={title}
            counterpart={counterpart}
          />
        </header>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div aria-hidden className="flex-1" />
        <DirectMessageBeginning title={title} counterpart={counterpart} hasMessages={false} />
      </div>

      {nativeComposer ? (
        // The native composer and its attachment tray float over the page; this
        // holds the pane measurement anchor and any send error banner.
        <div ref={nativeHostRef} data-native-composer>
          <div ref={accessoryRef} data-native-composer-accessory>
            {sendError}
          </div>
        </div>
      ) : (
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
          {sendError}
          {tray}
          <div
            data-composer-shell
            className="flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-(--composer-bg) focus-within:border-border-focus"
          >
            <div data-composer-editor>
              <textarea
                ref={textareaRef}
                autoFocus
                value={draft}
                data-composer-input
                disabled={sending}
                onChange={(e) => {
                  composer.updateDraft(
                    e.target.value,
                    e.target.selectionStart ?? e.target.value.length,
                  );
                }}
                onSelect={(e) => {
                  composer.updateCaret(e.currentTarget.selectionStart ?? draft.length);
                }}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                aria-label={t("directPairs.messageNamed", { name: title })}
                placeholder={t("directPairs.message")}
                className="block max-h-48 min-h-15 w-full resize-none bg-transparent px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) composer.addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <div data-composer-toolbar className="flex items-center justify-between px-2 py-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={sending || files.length >= MAX_ATTACHMENTS}
                title={t("directPairs.attachAFile")}
                aria-label={t("directPairs.attachAFile")}
                className={COMPOSER_TOOL_CLASS}
              >
                <AttachFileIcon className="size-4" />
              </button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={sendDisabled}
                title={t("directPairs.sendEnter")}
                data-composer-action="send"
                data-sticker
                data-sticker-size="md"
                className="h-7"
              >
                {sending ? t("directPairs.sending") : t("directPairs.send")}
              </Button>
            </div>
          </div>
        </form>
      )}
      {lightbox}
    </main>
  );
}

const NO_AVATARS = new Map<string, string | null>();

function apiErrorCode(error: ApiError): string | null {
  try {
    const parsed = JSON.parse(error.body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

/** Surface the server's admission result; a visible profile is not authorization. */
function friendlyInitiateError(
  error: Error,
  target: string,
  hasFiles: boolean,
  maxAttachmentBytes: number | null,
  maxFirstSendAttachmentBytes: number | null,
): string {
  if (error instanceof ApiError) {
    if (error.kind === "backend_unreachable") {
      return t("directPairs.cantReachTheServer");
    }
    if (error.status === 403) return t("directPairs.cantStart", { name: target });
    if (error.status === 404) return t("directPairs.noLongerAvailable", { name: target });
    if (error.status === 413) {
      if (!hasFiles) return t("directPairs.thatMessageIsToo");
      if (maxFirstSendAttachmentBytes !== null && apiErrorCode(error) === "attachments_too_large") {
        return t("directPairs.totalAttachmentsTooLarge", {
          limit: formatAttachmentLimit(maxFirstSendAttachmentBytes),
        });
      }
      return maxAttachmentBytes !== null
        ? t("messages.fileTooLarge", { limit: formatAttachmentLimit(maxAttachmentBytes) })
        : t("directPairs.attachmentsMustBe10");
    }
    if (error.status === 400 && hasFiles) return t("directPairs.oneOfTheAttachments");
    if (error.status === 400) return t("directPairs.thatMessageCantBe");
  }
  return t("directPairs.couldNotSendPlease");
}
