import { type RefObject, useEffect } from "react";
import { usePageLive } from "@/navigation/page-stack";

/**
 * Wire ⌘F / Ctrl+F to open conversation-scoped search for the focused pane.
 * When both a channel and a thread panel are on screen, the focused panel wins;
 * when focus is nowhere specific (`body` / `null`), the primary channel handles it.
 */
export function useSearchHotkey(opts: {
  rootRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  isPrimary?: boolean;
  onOpen: () => void;
}): void {
  const { rootRef, enabled, isPrimary = false, onOpen } = opts;
  const live = usePageLive();

  useEffect(() => {
    if (!enabled || !live) {
      return;
    }

    const handler = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "f") {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (!meta || event.altKey || event.shiftKey) {
        return;
      }

      const root = rootRef.current;
      if (!root) {
        return;
      }

      const active = document.activeElement;
      const inThisPane = active instanceof Node && root.contains(active);
      const focusOutside = !active || active === document.body;
      if (inThisPane || (isPrimary && focusOutside)) {
        event.preventDefault();
        onOpen();
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [rootRef, enabled, live, isPrimary, onOpen]);
}
