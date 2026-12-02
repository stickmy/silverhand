import { useState } from "react";
import { SAVED_FILTER_DEFAULT, type SavedFilterState } from "@/pages/chat/saved-list-view";
import {
  ARCHIVED_FILTER_DEFAULT,
  type ArchivedFilterState,
} from "@/pages/chat/archived-channels-panel";

/** Session filters survive presentation changes. */
export function useChatBrowse() {
  const [savedFilter, setSavedFilter] = useState<SavedFilterState>(SAVED_FILTER_DEFAULT);

  const [archivedFilter, setArchivedFilter] =
    useState<ArchivedFilterState>(ARCHIVED_FILTER_DEFAULT);

  return {
    savedFilter,
    setSavedFilter,
    archivedFilter,
    setArchivedFilter,
  };
}
