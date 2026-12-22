import { useCallback } from "react";
import {
  clearLastChatPlaceIfDirectPair,
  holdEmptyChatRoute,
} from "@/features/app-shell/place-memory";
import { useNavActions } from "@/router";
import { useSetDirectPairHidden } from "./hooks";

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
