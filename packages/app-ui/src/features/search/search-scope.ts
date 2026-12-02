import type { WorkspaceFilterValue } from "@/features/workspaces/workspace-filter-select";
import type { SenderFilterValue } from "./sender-filter-select";
import type { TimeRange } from "./time-range-select";

/** Narrowing scope when search is opened from a specific channel, DM, or thread. */
export interface SearchScope {
  conversationId: string;
  label: string;
  kind: "channel" | "direct" | "thread";
  visibility?: "public" | "private";
  workspaceId?: string;
  threadRootId?: string;
}

export interface SearchFilterState {
  workspace: WorkspaceFilterValue;
  sender: SenderFilterValue;
  time: TimeRange;
}

export const SEARCH_FILTER_DEFAULT: SearchFilterState = {
  workspace: "all",
  sender: "all",
  time: "all",
};

export interface OpenSearchRequest {
  scope?: SearchScope | null;
  query?: string;
}

const OPEN_SEARCH_EVENT = "silverhand:open-search";

/** Request the active wide-layout floating search popover to open (optionally scoped). */
export function requestOpenSearch(request: OpenSearchRequest = {}): void {
  window.dispatchEvent(new CustomEvent<OpenSearchRequest>(OPEN_SEARCH_EVENT, { detail: request }));
}

export function subscribeOpenSearch(handler: (request: OpenSearchRequest) => void): () => void {
  const listener = (event: Event) => {
    handler((event as CustomEvent<OpenSearchRequest>).detail ?? {});
  };
  window.addEventListener(OPEN_SEARCH_EVENT, listener);
  return () => window.removeEventListener(OPEN_SEARCH_EVENT, listener);
}
