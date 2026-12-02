import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { SearchIdentities } from "@silverhand/shared";
import { TitlebarSearch, UnifiedSearchPageContent } from "./titlebar-search";
import { t } from "@/lib/i18n";

const state = vi.hoisted(() => ({
  identities: undefined as SearchIdentities | undefined,
  error: false,
  filters: {} as Record<string, unknown>,
  enabled: undefined as boolean | undefined,
  clicks: [] as (() => void)[],
}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: (value: unknown) => actual.useState(value === "" ? "Discover" : value),
  };
});
vi.mock("@radix-ui/react-popover", () => {
  const Wrapper = ({ children }: { children: ReactNode }) => children;
  return { Root: Wrapper, Trigger: Wrapper, Portal: Wrapper, Content: Wrapper, Anchor: Wrapper };
});
vi.mock("@radix-ui/react-select", () => {
  const Wrapper = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Root: Wrapper,
    Trigger: Wrapper,
    Icon: Wrapper,
    Portal: Wrapper,
    Content: Wrapper,
    Viewport: Wrapper,
    Group: Wrapper,
    Label: Wrapper,
    Item: Wrapper,
    ItemText: Wrapper,
    ItemIndicator: Wrapper,
  };
});
vi.mock("@/features/search/hooks", () => ({
  useMessageSearch: (filters: Record<string, unknown>, options?: { enabled?: boolean }) => {
    state.filters = filters;
    state.enabled = options?.enabled;
    return {
      data: { results: [], identities: state.identities },
      isLoading: false,
      isError: state.error,
      isFetching: false,
      refetch: vi.fn(),
    };
  },
}));
vi.mock("@/features/workspaces/hooks", () => ({ useWorkspaces: () => ({ data: [] }) }));
vi.mock("@/features/agents/hooks/hooks", () => ({ useAgents: () => ({ data: [] }) }));
vi.mock("@/features/users/hooks", () => ({
  useUsers: () => ({ data: [] }),
  useUsersById: () => new Map(),
  makeUserNameResolver: () => () => "User",
}));
vi.mock("@/features/direct-pairs/hooks", () => ({ useDirectPairs: () => [] }));
vi.mock("@/features/conversations/latest/use-recent-conversations", () => ({
  useRecentConversations: () => [],
}));
vi.mock("@/features/users/avatar-hooks", () => ({ useUserAvatarObjectUrls: () => new Map() }));
vi.mock("@/features/agents/hooks/avatar-hooks", () => ({
  useAgentAvatarObjectUrls: () => new Map(),
}));
vi.mock("@/features/messages/hooks/author-avatar-hooks", () => ({
  useAuthorAvatarObjectUrls: () => ({ agentAvatarUrls: new Map(), humanAvatarUrls: new Map() }),
}));
vi.mock("@/features/search/search-result-item", async () => {
  const actual =
    await vi.importActual<typeof import("./search-result-item")>("./search-result-item");
  return {
    ...actual,
    SearchResultItem: (props: Parameters<typeof actual.SearchResultItem>[0]) => {
      state.clicks.push(props.onClick);
      return actual.SearchResultItem(props);
    },
  };
});
const nav = {
  onJumpMessage: vi.fn(),
  onOpenConversation: vi.fn(),
  onOpenWorkspace: vi.fn(),
  onOpenDirectPair: vi.fn(),
  onOpenDirectDraft: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  state.clicks = [];
  state.error = false;
  state.enabled = undefined;
  state.identities = {
    status: "searched",
    humans: {
      results: [
        {
          kind: "human",
          id: "same",
          name: "person",
          display_name: "Discover Human",
          avatar_url: null,
          runtime: null,
        },
      ],
      total: 1,
      truncated: false,
    },
    agents: {
      results: [
        {
          kind: "agent",
          id: "same",
          name: "agent",
          display_name: "Discover Agent",
          avatar_url: null,
          runtime: "codex",
        },
      ],
      total: 1,
      truncated: false,
    },
  };
});
it("uses server identities for titlebar rows and typed DM navigation with an empty directory", () => {
  const html = renderToStaticMarkup(createElement(TitlebarSearch, { nav }));
  expect(state.filters.include_identities).toBe(true);
  expect(html).toContain("Discover Human");
  expect(html).toContain("Discover Agent");
  state.clicks[0]!();
  state.clicks[1]!();
  expect(nav.onOpenDirectDraft.mock.calls).toEqual([
    [{ kind: "human", id: "same" }],
    [{ kind: "agent", id: "same" }],
  ]);
});
it("shows search failure instead of presenting stale identities or a false no-results state", () => {
  state.error = true;
  const html = renderToStaticMarkup(createElement(TitlebarSearch, { nav }));
  expect(html).toContain(t("search.searchFailed"));
  expect(html).not.toContain("Discover Human");
  expect(html).not.toContain(t("search.noResults"));
});
it("scopes mobile isomorphic search to conversation and thread without identities", () => {
  renderToStaticMarkup(
    createElement(UnifiedSearchPageContent, {
      nav,
      initialQuery: "needle",
      initialScope: {
        conversationId: "conv-1",
        threadRootId: "root-9",
        label: "Thread: daemon sdk",
        kind: "thread",
      },
    }),
  );
  expect(state.filters.conversation_id).toBe("conv-1");
  expect(state.filters.thread_root_id).toBe("root-9");
  expect(state.filters.stream).toBe("thread");
  expect(state.filters.include_identities).toBe(false);
  expect(state.enabled).toBe(true);
});
