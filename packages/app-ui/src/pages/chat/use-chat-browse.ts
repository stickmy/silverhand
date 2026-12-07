import { useState } from "react";
import { SAVED_FILTER_DEFAULT, type SavedFilterState } from "@/pages/chat/saved-list-view";

/** Session filters survive presentation changes. */
export function useChatBrowse() {
  const [savedFilter, setSavedFilter] = useState<SavedFilterState>(SAVED_FILTER_DEFAULT);

  return {
    savedFilter,
    setSavedFilter,
  };
}
