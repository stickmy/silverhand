import { useCallback } from "react";
import {
  clearLastChatPlaceIfDirectPair,
  holdEmptyChatRoute,
} from "@/features/app-shell/place-memory";
import { clearComposerDraft, directDraftKey } from "@/features/messages/composer-draft-cache";
import { useNavActions } from "@/router";
import { useSetDirectPairHidden } from "./hooks";
import type { DirectMessageTarget } from "./target";

/**
 * Close/hide a direct message from the sidebar.
 *
 * When closing the currently selected DM, clear its remembered place and hold
 * bare `/chat` on the empty stage so `useChatRouteRecovery` neither bounces
 * straight back into the closing DM (which would trigger `useAutoUnhideDirectPair`
 * and undo the close) nor jumps to an unrelated workspace channel.
 */
export function useCloseDirectPair(): (conversationId: string, selected: boolean) => void {
  const nav = useNavActions();
  const setDirectPairHidden = useSetDirectPairHidden();

  return useCallback(
    (conversationId: string, selected: boolean) => {
      clearLastChatPlaceIfDirectPair(conversationId);
      if (selected) {
        holdEmptyChatRoute(conversationId);
        nav.toChat();
      }
      setDirectPairHidden.mutate({ conversationId, hidden: true });
    },
    [nav, setDirectPairHidden],
  );
}

/**
 * Close an unminted DM draft from the sidebar.
 *
 * Pure frontend state for a pre-mint draft (no backend conversation exists):
 * discards any unsent draft text/attachments for this target, holds bare
 * `/chat` on the empty stage so route recovery stays put just like closing a
 * formal DM, and leaves the draft route. If a real pair materialized underneath
 * while the draft stayed open (`existingConversationId`), hides that pair too
 * so the single merged row disappears cleanly.
 */
export function useCloseDirectDraft(): (
  target: DirectMessageTarget,
  existingConversationId?: string,
) => void {
  const nav = useNavActions();
  const setDirectPairHidden = useSetDirectPairHidden();

  return useCallback(
    (target: DirectMessageTarget, existingConversationId?: string) => {
      const key = directDraftKey(target);
      clearComposerDraft(key);
      holdEmptyChatRoute(key);
      if (existingConversationId) {
        clearLastChatPlaceIfDirectPair(existingConversationId);
      }
      nav.toChat();
      if (existingConversationId) {
        setDirectPairHidden.mutate({ conversationId: existingConversationId, hidden: true });
      }
    },
    [nav, setDirectPairHidden],
  );
}
