import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { rewriteShorthandReferences } from "@silverhand/shared/reference-markdown";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { useComposerDirectory } from "@/features/messages/hooks/use-composer-directory";
import {
  canResolveShorthandNow,
  detectTrigger,
  EMPTY_PICKER,
  formatPickInsertion,
  type ActiveTrigger,
  type ComposerMentionSource,
  type PickerItem,
} from "@/features/messages/model/composer-picker";
import { pickerViewOf, type PickerView } from "@/features/messages/model/composer-picker-rows";

/**
 * Resolves the authoritative `@` mention directory for an artifact comment composer.
 *
 * When the artifact belongs to a workspace (`workspaceId != null`), that workspace
 * is always authoritative (even if viewed cross-channel via a deep link). Otherwise
 * (e.g. a DM artifact) we inherit the enclosing conversation's directory so the
 * DM counterpart agent and viewer's owned agents stay addressable.
 */
export function resolveArtifactComposerDirectory(
  workspaceId: string | null | undefined,
  inheritedDirectory?: ComposerDirectory,
): ComposerDirectory {
  if (workspaceId) {
    return {
      kind: "workspace",
      workspaceId,
      workspaceName: null,
      hasChannelNamespace: false,
    };
  }
  if (inheritedDirectory) {
    return inheritedDirectory;
  }
  return { kind: "viewer", counterpartAgent: null };
}

/** Splices a picked `@` mention candidate over its active trigger span. */
export function spliceMentionPick(
  text: string,
  trigger: Pick<ActiveTrigger, "pos" | "query">,
  item: PickerItem,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.pos);
  const after = text.slice(trigger.pos + 1 + trigger.query.length);
  const insertion = `${formatPickInsertion(item)} `;
  return {
    text: before + insertion + after,
    caret: before.length + insertion.length,
  };
}

/** Inserts an `@` trigger at `caret`, adding a leading space after word/path chars. */
export function spliceMentionTrigger(text: string, caret: number): { text: string; caret: number } {
  const pos = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, pos);
  const lead = /[\w/]$/.test(before) ? " " : "";
  const nextText = `${before}${lead}@${text.slice(pos)}`;
  return {
    text: nextText,
    caret: before.length + lead.length + 1,
  };
}

export interface ArtifactMentionDirectory {
  offersMentions: boolean;
  mentionSource: ComposerMentionSource;
  agentAvatarUrls: Map<string, string | null>;
  humanAvatarUrls: Map<string, string | null>;
  /**
   * Resolves `@handle` shorthands into canonical `<silverhand://...>` tokens.
   * Returns synchronously when the mention roster is already known (or no `@`
   * shorthands exist), and asynchronously settles the roster otherwise.
   */
  resolveBodySyncOrAsync: (content: string) => string | Promise<string>;
}

export function useArtifactMentionDirectory({
  conversationId,
  workspaceId,
  directory,
}: {
  conversationId: string;
  workspaceId?: string | null;
  directory?: ComposerDirectory;
}): ArtifactMentionDirectory {
  const effectiveDirectory = useMemo(
    () => resolveArtifactComposerDirectory(workspaceId, directory),
    [workspaceId, directory],
  );
  const sources = useComposerDirectory(effectiveDirectory, conversationId);
  const offersMentions = effectiveDirectory.kind !== "withheld";

  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;

  const resolveBodySyncOrAsync = useCallback((content: string): string | Promise<string> => {
    const { mentionSource, refetchMentionResolver } = sourcesRef.current;
    if (canResolveShorthandNow(content, mentionSource.sourceKnown)) {
      return rewriteShorthandReferences(content, mentionSource.resolveShorthand);
    }
    return refetchMentionResolver()
      .catch(() => null)
      .then((resolver) => (resolver ? rewriteShorthandReferences(content, resolver) : content));
  }, []);

  return useMemo(
    () => ({
      offersMentions,
      mentionSource: sources.mentionSource,
      agentAvatarUrls: sources.agentAvatarUrls,
      humanAvatarUrls: sources.humanAvatarUrls,
      resolveBodySyncOrAsync,
    }),
    [
      offersMentions,
      sources.mentionSource,
      sources.agentAvatarUrls,
      sources.humanAvatarUrls,
      resolveBodySyncOrAsync,
    ],
  );
}

export interface MentionPickerController {
  pickerShown: boolean;
  pickerView: PickerView;
  active: number;
  setActive: (index: number) => void;
  insertPick: (item: PickerItem) => void;
  insertMentionTrigger: (currentText: string, currentCaret: number) => void;
  dismiss: () => void;
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

/**
 * Headless `@`-only mention picker controller shared by Web textareas and the
 * iOS native Liquid Glass composer in Artifact comments.
 */
export function useMentionPicker({
  text,
  caret,
  composing,
  offersMentions,
  mentionSource,
  onApplyEdit,
}: {
  text: string;
  caret: number;
  composing: boolean;
  offersMentions: boolean;
  mentionSource: ComposerMentionSource;
  onApplyEdit: (nextText: string, nextCaret: number) => void;
}): MentionPickerController {
  const [active, setActive] = useState(0);
  const [dismissedPos, setDismissedPos] = useState<number | null>(null);

  const trigger = useMemo<ActiveTrigger | null>(() => {
    if (!offersMentions || composing) return null;
    const detected = detectTrigger(text, caret);
    return detected?.kind === "@" ? detected : null;
  }, [offersMentions, composing, text, caret]);

  const { items, hiddenCount } = useMemo(
    () => (trigger ? mentionSource.select(trigger.query) : EMPTY_PICKER),
    [trigger, mentionSource],
  );

  const pickerView = useMemo(
    () =>
      pickerViewOf({
        items,
        hiddenCount,
        channelStatus: "complete",
        peopleSections: offersMentions,
        showChannelWorkspace: false,
      }),
    [items, hiddenCount, offersMentions],
  );

  const dismissed = trigger !== null && dismissedPos === trigger.pos;
  const pickerShown = Boolean(trigger && items.length > 0 && !dismissed);

  useEffect(() => {
    if (active >= items.length) {
      setActive(0);
    }
  }, [items.length, active]);

  useEffect(() => {
    setActive(0);
  }, [trigger?.pos]);

  useEffect(() => {
    if (!trigger) {
      if (dismissedPos !== null) setDismissedPos(null);
      return;
    }
    if (dismissedPos !== null && dismissedPos !== trigger.pos) {
      setDismissedPos(null);
    }
  }, [trigger, dismissedPos]);

  const latestRef = useRef({ text, trigger, onApplyEdit });
  latestRef.current = { text, trigger, onApplyEdit };

  const insertPick = useCallback((item: PickerItem) => {
    const { text: currentText, trigger: currentTrigger, onApplyEdit: apply } = latestRef.current;
    if (!currentTrigger) return;
    const next = spliceMentionPick(currentText, currentTrigger, item);
    apply(next.text, next.caret);
  }, []);

  const insertMentionTrigger = useCallback((currentText: string, currentCaret: number) => {
    setDismissedPos(null);
    const next = spliceMentionTrigger(currentText, currentCaret);
    latestRef.current.onApplyEdit(next.text, next.caret);
  }, []);

  const dismiss = useCallback(() => {
    const currentTrigger = latestRef.current.trigger;
    if (currentTrigger) {
      setDismissedPos(currentTrigger.pos);
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!pickerShown) return false;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        return true;
      }
      if (items.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActive((i) => (i + 1) % items.length);
          return true;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActive((i) => (i - 1 + items.length) % items.length);
          return true;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          if (composing || e.nativeEvent.isComposing) return false;
          e.preventDefault();
          const pick = items[active];
          if (pick) insertPick(pick);
          return true;
        }
      }
      return false;
    },
    [active, composing, dismiss, insertPick, items, pickerShown],
  );

  return {
    pickerShown,
    pickerView,
    active,
    setActive,
    insertPick,
    insertMentionTrigger,
    dismiss,
    handleKeyDown,
  };
}

/**
 * Wires `@` mention autocomplete onto a controlled Web `<textarea>` with caret
 * tracking, CJK IME composition safety, keyboard navigation, and toolbar trigger.
 */
export function useWebMentionTextarea({
  value,
  onChange,
  textareaRef,
  mention,
}: {
  value: string;
  onChange: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  mention: ArtifactMentionDirectory;
}) {
  const [caret, setCaret] = useState(value.length);
  const [composing, setComposing] = useState(false);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const applyEdit = useCallback(
    (nextText: string, nextCaret: number) => {
      onChangeRef.current(nextText);
      setCaret(nextCaret);
      window.requestAnimationFrame(() => {
        const node = textareaRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(nextCaret, nextCaret);
        setCaret(nextCaret);
      });
    },
    [textareaRef],
  );

  const picker = useMentionPicker({
    text: value,
    caret,
    composing,
    offersMentions: mention.offersMentions,
    mentionSource: mention.mentionSource,
    onApplyEdit: applyEdit,
  });

  const handleChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value;
    const nextCaret = e.target.selectionStart ?? nextValue.length;
    onChangeRef.current(nextValue);
    setCaret(nextCaret);
  }, []);

  const syncCaret = useCallback((el: HTMLTextAreaElement) => {
    setCaret(el.selectionStart ?? 0);
  }, []);

  const triggerMention = useCallback(() => {
    const node = textareaRef.current;
    const pos = node?.selectionStart ?? caret;
    picker.insertMentionTrigger(value, pos);
  }, [caret, picker, textareaRef, value]);

  return {
    picker,
    triggerMention,
    textareaHandlers: {
      onChange: handleChange,
      onKeyUp: (e: KeyboardEvent<HTMLTextAreaElement>) => syncCaret(e.currentTarget),
      onClick: (e: MouseEvent<HTMLTextAreaElement>) => syncCaret(e.currentTarget),
      onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => syncCaret(e.currentTarget),
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: () => setComposing(false),
    },
  };
}
