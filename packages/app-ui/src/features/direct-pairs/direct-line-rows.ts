import type { DirectMessageTarget } from "./target";
import type { DirectPairCounterpart, DirectPairListItem } from "@silverhand/shared";

/** The open pre-mint line: route state, not a stored conversation. */
export interface DirectLineDraft {
  target: DirectMessageTarget;
  /** The participant read as a counterpart, used only when no
   *  pair carries a richer one yet. */
  counterpart: DirectPairCounterpart;
}

interface DirectLineRowBase {
  /** Stable across convergence: the pair's conversation id whenever there is a
   *  pair, so a draft row becoming a pair row is the same row. */
  key: string;
  counterpart: DirectPairCounterpart;
  unread: number;
  selected: boolean;
}

export type DirectLineRow =
  /** An existing line. Opening it navigates to the pair. */
  | (DirectLineRowBase & { kind: "pair"; conversationId: string })
  /** The line being started. Opening it stays on the draft — including when a
   *  pair already exists, which is the whole point of this arm. */
  | (DirectLineRowBase & {
      kind: "draft";
      target: DirectMessageTarget;
      /** Present when a real pair already materialized for this target while the
       *  draft stayed open (unsent text or failed first send). */
      existingConversationId?: string;
    });

/**
 * Whether a pair is shown in the sidebar DIRECT MESSAGES / Recent list. A
 * `deleted` counterpart (#task:2094) or a pair this viewer explicitly closed
 * (`hidden === true`, #task:3301) is excluded from the sidebar while staying on
 * the complete `/api/direct-pairs` identity directory so deep links, search,
 * Saved, and profile popovers can still open and restore it.
 */
export function directLinePairVisibleInSidebar(pair: DirectPairListItem): boolean {
  return pair.counterpart.status !== "deleted" && pair.hidden !== true;
}

/**
 * Merge the pair list with the open draft into the rows the section renders.
 *
 * Order is the server's (`created_at`, oldest first). A draft that matched a pair
 * keeps THAT PAIR'S position — it is the same line, so it must not jump; a draft
 * with no pair is appended, where a line just being opened belongs.
 *
 * The two selection inputs are mutually exclusive by ROUTE, not by a rule here:
 * A pre-mint draft route puts nothing in the open-conversation id, so `draft` and
 * a non-null `selectedConversationId` never arrive together.
 */
export function mergeDirectLineRows({
  pairs,
  draft,
  selectedConversationId,
}: {
  pairs: readonly DirectPairListItem[];
  draft: DirectLineDraft | null;
  selectedConversationId: string | null;
}): DirectLineRow[] {
  let draftMerged = false;
  const visiblePairs = pairs.filter(directLinePairVisibleInSidebar);
  const rows: DirectLineRow[] = visiblePairs.map((pair) => {
    const isDraftsPair =
      draft !== null &&
      pair.counterpart.kind === draft.target.kind &&
      pair.counterpart.id === draft.target.id;
    if (isDraftsPair && draft !== null) {
      draftMerged = true;
      return {
        kind: "draft",
        key: pair.conversation_id,
        target: draft.target,
        existingConversationId: pair.conversation_id,
        counterpart: pair.counterpart,
        unread: pair.unread_count,
        // The draft pane IS the open pane whenever a draft is passed, so this is
        // not a second selection rule — it is that fact, rendered.
        selected: true,
      };
    }
    return {
      kind: "pair",
      key: pair.conversation_id,
      conversationId: pair.conversation_id,
      counterpart: pair.counterpart,
      unread: pair.unread_count,
      selected: selectedConversationId !== null && pair.conversation_id === selectedConversationId,
    };
  });
  if (draft !== null && !draftMerged) {
    rows.push({
      kind: "draft",
      key: `draft:${draft.target.kind}:${draft.target.id}`,
      target: draft.target,
      counterpart: draft.counterpart,
      // No messages exist yet, by construction.
      unread: 0,
      selected: true,
    });
  }
  return rows;
}
