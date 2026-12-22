import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowDownIcon,
  ArrowRightToLineIcon,
  ArrowUpIcon,
  ClockIcon,
  CloseIcon,
  EnterIcon,
  HashIcon,
  InviteLinkIcon,
  LayersIcon,
  LockIcon,
  MembersIcon,
  MessageResultIcon,
  SearchIcon,
  ThreadIcon,
} from "@/icons";
import type { TitlebarCapability } from "@silverhand/client";
import {
  parseInviteInput,
  type AgentDto,
  type SearchIdentity,
  type SearchResultDto,
  type UserDto,
} from "@silverhand/shared";
import { useOptionalInviteCoordinator } from "@/features/invites/invite-coordinator";

import { AVATAR_PX } from "@/components/avatar-scale";
import { ChannelIcon } from "@/components/channel-icon";
import { EmptyState } from "@/components/ui/empty-state";
import { SEARCH_FILTER_TRIGGER_CLASS } from "@/components/ui/filter-select";
import { useSidebarStyle } from "@/features/conversation-shell/use-sidebar-style";
import { ChannelAvatar } from "@/features/conversations/components/channel-avatar";
import { recentTimeLabel } from "@/features/conversations/latest/recent-rows";
import {
  useRecentConversations,
  type RecentConversation,
} from "@/features/conversations/latest/use-recent-conversations";
import {
  collectCounterpartAvatarSources,
  presentCounterpart,
} from "@/features/direct-pairs/counterpart-presentation";
import { AuthorAvatarView } from "@/features/messages/components/author-avatar-view";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { useAuthorAvatarObjectUrls } from "@/features/messages/hooks/author-avatar-hooks";
import { useUsers, useUsersById, makeUserNameResolver } from "@/features/users/hooks";
import { cn } from "@/lib/cn";
import { useStreamCover } from "@/lib/stream-cover-scope";
import { usePageLive, usePageSettled } from "@/navigation/page-stack";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { useWorkspaces, type WorkspaceListItem } from "@/features/workspaces/hooks";
import {
  WorkspaceFilterSelect,
  workspaceFilterId,
  type WorkspaceFilterValue,
} from "@/features/workspaces/workspace-filter-select";
import { useMessageSearch } from "@/features/search/hooks";
import { SearchResultItem, type SearchItem } from "@/features/search/search-result-item";
import { SearchResultsSkeleton } from "@/features/search/search-results-skeleton";
import {
  SenderFilterSelect,
  parseSenderFilter,
  type SenderFilterValue,
} from "@/features/search/sender-filter-select";
import {
  TimeRangeSelect,
  timeRangeBounds,
  type TimeRange,
} from "@/features/search/time-range-select";
import {
  SEARCH_FILTER_DEFAULT,
  subscribeOpenSearch,
  type SearchFilterState,
  type SearchScope,
} from "@/features/search/search-scope";
import { t, useLocale } from "@/lib/i18n";

const EMPTY_AGENTS: AgentDto[] = [];
const EMPTY_USERS: UserDto[] = [];
const EMPTY_WORKSPACES: WorkspaceListItem[] = [];

export interface TitlebarSearchNav {
  onJumpMessage: (params: {
    workspaceId?: string;
    channelId: string;
    threadRootId?: string | null;
    messageId: string;
  }) => void;
  onOpenConversation: (workspaceId: string, channelId: string) => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onOpenDirectPair: (conversationId: string) => void;
  onOpenDirectDraft: (target: DirectMessageTarget) => void;
}

type FlatRow =
  | { kind: "recent"; key: string; conversation: RecentConversation }
  | { kind: "channel"; key: string; result: Extract<SearchResultDto, { type: "conversation" }> }
  | { kind: "workspace"; key: string; result: Extract<SearchResultDto, { type: "workspace" }> }
  | { kind: "identity"; key: string; candidate: SearchIdentity }
  | { kind: "message"; key: string; result: Extract<SearchResultDto, { type: "message" }> };

type FilterKind = "all" | "channels" | "people" | "messages";

const filterTabs = (): Array<{ value: FilterKind; label: string }> => [
  { value: "all", label: t("search.all") },
  { value: "people", label: t("search.humanAgents") },
  { value: "channels", label: t("search.channels") },
  { value: "messages", label: t("search.messages") },
];

function isDropdownOutsideTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-dropdown-frame]") !== null;
}

/**
 * Unified floating search modal, opened by ⌘K or the sidebar search field. Serves global search (⌘K),
 * conversation/thread-scoped search (channel/thread search button or ⌘F), and
 * project/sender/time filtering in one surface.
 */
export function TitlebarSearch({ nav }: { nav: TitlebarSearchNav }): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  useStreamCover(open);
  const search = useTitlebarSearchModel({
    nav,
    onDone: () => setOpen(false),
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const { resetForOpen, setActiveIndex } = search;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== "k") {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (!meta || event.altKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      resetForOpen({ scope: null });
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [resetForOpen]);

  useEffect(() => {
    return subscribeOpenSearch((request) => {
      resetForOpen({
        scope: request.scope ?? null,
        query: request.query,
      });
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    });
  }, [resetForOpen]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          resetForOpen({ scope: null });
        } else {
          setActiveIndex(0);
        }
        setOpen(next);
      }}
    >
      <Popover.Anchor className="pointer-events-none fixed top-[calc((var(--window-strip-height)-1.75rem)/2)] left-1/2 h-0 w-[clamp(420px,52vw,720px)] -translate-x-1/2" />
      {open
        ? createPortal(
            <div
              aria-hidden
              data-search-backdrop=""
              className="no-drag fixed inset-0 z-[calc(var(--z-popover)_-_1)] bg-overlay-backdrop animate-in fade-in-0 duration-150"
            />,
            document.body,
          )
        : null}
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="center"
          sideOffset={0}
          avoidCollisions={false}
          data-popover-frame="search"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onPointerDownOutside={(event) => {
            if (isDropdownOutsideTarget(event.target)) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (isDropdownOutsideTarget(event.target)) {
              event.preventDefault();
            }
          }}
          className={RESULTS_FRAME}
        >
          <SearchHeader search={search} inputRef={inputRef} mode="popover" />
          <TitlebarSearchResults search={search} mode="popover" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The same unified search for a native titlebar (iPad / open iPhone Duo): the
 * system search field sends global text and keys; channel/thread search or Duo's
 * vertical bar search button opens the same floating popover with its own field
 * and scope chip.
 */
export function NativeTitlebarSearch({
  nav,
  titlebar,
}: {
  nav: TitlebarSearchNav;
  titlebar: TitlebarCapability;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const [ownField, setOwnField] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(
    (clear: boolean): void => {
      setOpen(false);
      void titlebar.endSearch({ clear }).catch(() => {});
    },
    [titlebar],
  );

  const search = useTitlebarSearchModel({
    nav,
    onDone: () => close(true),
  });
  const pressRef = useRef(search.press);
  pressRef.current = search.press;
  const { setQuery, resetForOpen } = search;

  useEffect(() => {
    const listening = titlebar.subscribe((event) => {
      if (event.kind === "searchOpen") {
        resetForOpen({ scope: null });
        setOwnField(true);
        setOpen(true);
      } else if (event.kind === "searchFocus") {
        resetForOpen({ scope: null });
        setOwnField(false);
        setOpen(true);
      } else if (event.kind === "searchQuery") {
        setQuery(event.query);
        setOpen(true);
      } else if (event.kind === "searchKey") {
        if (event.key === "escape") {
          setOpen(false);
          void titlebar.endSearch({ clear: false }).catch(() => {});
        } else {
          pressRef.current(event.key);
        }
      }
    });
    return () => {
      void listening.then((remove) => remove());
    };
  }, [titlebar, setQuery, resetForOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== "k") {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (!meta || event.altKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      resetForOpen({ scope: null });
      setOwnField(true);
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [resetForOpen]);

  useEffect(() => {
    return subscribeOpenSearch((request) => {
      resetForOpen({
        scope: request.scope ?? null,
        query: request.query,
      });
      setOwnField(true);
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    });
  }, [resetForOpen]);

  useStreamCover(open);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          if (ownField) {
            search.setQuery("");
          }
          close(false);
        }
      }}
    >
      {/* Stands where the native field ends, so the results open beneath it. */}
      <Popover.Anchor className="pointer-events-none fixed top-(--native-bar-bottom,env(safe-area-inset-top,0px)) left-1/2 h-0 w-[clamp(420px,52vw,720px)] -translate-x-1/2" />
      <Popover.Portal>
        <Popover.Content
          align="center"
          sideOffset={6}
          data-popover-frame="search"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (ownField) {
              inputRef.current?.focus();
            }
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => {
            if (isDropdownOutsideTarget(event.target)) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (isDropdownOutsideTarget(event.target)) {
              event.preventDefault();
            }
          }}
          className={RESULTS_FRAME}
        >
          <SearchHeader search={search} inputRef={inputRef} showInput={ownField} mode="popover" />
          <TitlebarSearchResults search={search} mode="popover" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Full-page isomorphic form of the floating search modal, used on compact
 * mobile layouts where search pushes as a native-stack page over the channel.
 */
export function UnifiedSearchPageContent({
  nav,
  initialScope = null,
  initialQuery = "",
}: {
  nav: TitlebarSearchNav;
  initialScope?: SearchScope | null;
  initialQuery?: string;
}): JSX.Element {
  useLocale();
  const live = usePageLive();
  const settled = usePageSettled();
  const inputRef = useRef<HTMLInputElement>(null);
  const autoFocusedRef = useRef(false);
  const search = useTitlebarSearchModel({
    nav,
    initialScope,
    initialQuery,
    onDone: () => {},
  });

  // On iOS WKWebView the native text caret tracks screen coordinates
  // asynchronously across processes, so focusing during PageStack's slide-in
  // transform makes the caret lag and jump across the placeholder. Wait until
  // the push animation settles and paint one un-transformed frame first.
  useEffect(() => {
    if (!live) {
      if (document.activeElement === inputRef.current) {
        inputRef.current?.blur();
      }
      return;
    }

    if (!settled || autoFocusedRef.current) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      autoFocusedRef.current = true;
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [live, settled]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SearchHeader search={search} inputRef={inputRef} mode="page" />
      <TitlebarSearchResults search={search} mode="page" />
    </div>
  );
}

const RESULTS_FRAME =
  "no-drag z-(--z-popover) w-[clamp(420px,52vw,720px)] max-w-[calc(100vw-24px)] overflow-hidden bg-bg-floating shadow-modal outline-none";

type SearchKey = "up" | "down" | "tab" | "backtab" | "enter";

function ScopeFilterPill({
  scope,
  onClear,
  className,
}: {
  scope: SearchScope;
  onClear: () => void;
  className?: string;
}): JSX.Element {
  return (
    <span
      data-search-filter=""
      data-filter-trigger=""
      data-filtered=""
      className={cn(SEARCH_FILTER_TRIGGER_CLASS, "gap-1.5", className)}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {scope.kind === "thread" ? (
          <ThreadIcon className="size-3.5 shrink-0 opacity-75" />
        ) : scope.kind === "channel" ? (
          scope.visibility === "private" ? (
            <LockIcon className="size-3.5 shrink-0 opacity-75" />
          ) : (
            <HashIcon className="size-3.5 shrink-0 opacity-75" />
          )
        ) : null}
        <span className="min-w-0 truncate">{scope.label}</span>
      </span>
      <button
        type="button"
        onClick={onClear}
        aria-label={t("search.removeScope")}
        title={t("search.removeScope")}
        className="-mr-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100 focus-outline"
      >
        <CloseIcon className="size-3" />
      </button>
    </span>
  );
}

/** Unified top query zone: optional input and scope/filter controls,
 *  separated from the results area by a single bottom hairline. */
function SearchHeader({
  search,
  inputRef,
  showInput = true,
  mode,
}: {
  search: TitlebarSearchModel;
  inputRef: React.RefObject<HTMLInputElement>;
  showInput?: boolean;
  mode: "popover" | "page";
}): JSX.Element {
  return (
    <div
      data-search-divider="b"
      className={cn("shrink-0 border-b border-border-subtle pb-2.5", !showInput && "pt-2")}
    >
      {showInput ? <SearchInputRow search={search} inputRef={inputRef} /> : null}
      <SearchFilterBar search={search} mode={mode} />
    </div>
  );
}

/** The search input row at the top of both popover and mobile page forms. */
function SearchInputRow({
  search,
  inputRef,
}: {
  search: TitlebarSearchModel;
  inputRef: React.RefObject<HTMLInputElement>;
}): JSX.Element {
  const composingRef = useRef(false);

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    // While an IME composition is active, Enter / arrows belong to the
    // candidate window, not the result list (`keyCode === 229` covers browsers
    // that fire keydown before `compositionend`).
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    const key =
      event.key === "ArrowDown"
        ? "down"
        : event.key === "ArrowUp"
          ? "up"
          : event.key === "Tab"
            ? event.shiftKey
              ? "backtab"
              : "tab"
            : event.key === "Enter"
              ? "enter"
              : null;
    if (key && search.press(key)) {
      event.preventDefault();
    }
  };

  const placeholder = t("common.search");

  return (
    <div className="px-3 pt-3 pb-2">
      <div
        data-search-input=""
        className={cn(
          "flex h-9 items-center gap-2 rounded-(--control-radius) border-(length:--control-border-width) border-border bg-bg-floating px-2.5 transition-colors",
          "hover:border-(--border-control-hover) focus-within:border-border-focus",
        )}
      >
        <SearchIcon className="size-4 shrink-0 text-text-muted" />
        <input
          ref={inputRef}
          value={search.query}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={onInputKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-text-primary caret-text-primary placeholder:text-text-muted focus:outline-none"
        />
        {search.isFetching ? (
          <span className="shrink-0 text-xs text-text-muted">{t("search.searching")}</span>
        ) : null}
        {search.query.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              search.setQuery("");
              inputRef.current?.focus();
            }}
            aria-label={t("search.clearSearch")}
            title={t("search.clearSearch")}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
          >
            <CloseIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Compact project / sender / time filter bar shared across popover and mobile page. */
function SearchFilterBar({
  search,
  mode,
}: {
  search: TitlebarSearchModel;
  mode: "popover" | "page";
}): JSX.Element {
  const triggerSize =
    mode === "popover" ? "h-7 w-auto max-w-44 px-2" : "h-8 shrink-0 w-auto max-w-44 px-2.5";
  const contentZ = mode === "popover" ? "z-(--z-popover-nested)" : undefined;

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 px-3",
        mode === "popover" ? "flex-wrap" : "scrollbar-hide overflow-x-auto",
      )}
    >
      {search.scope ? (
        <ScopeFilterPill scope={search.scope} onClear={search.clearScope} className={triggerSize} />
      ) : (
        <WorkspaceFilterSelect
          value={search.filters.workspace}
          workspaces={search.workspaces}
          variant="search"
          allIcon={<LayersIcon className="size-3.5 shrink-0 opacity-70" />}
          onChange={search.setWorkspaceFilter}
          triggerClassName={triggerSize}
          contentClassName={contentZ}
        />
      )}

      <SenderFilterSelect
        value={search.filters.sender}
        agents={search.agents}
        users={search.users}
        userResolver={search.userResolver}
        variant="search"
        onChange={search.setSenderFilter}
        triggerClassName={triggerSize}
        contentClassName={contentZ}
      />

      <TimeRangeSelect
        value={search.filters.time}
        variant="search"
        onChange={search.setTimeRange}
        triggerClassName={triggerSize}
        contentClassName={contentZ}
      />

      {search.hasFilters ? (
        <button
          type="button"
          onClick={search.resetFilters}
          className="ml-auto shrink-0 rounded-(--chip-radius) px-2 py-1 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          {t("search.clearFilters")}
        </button>
      ) : null}
    </div>
  );
}

function SearchTypeTabs({
  search,
  mode,
}: {
  search: TitlebarSearchModel;
  mode: "popover" | "page";
}): JSX.Element {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1.5 px-3.5 pt-2.5 pb-1",
        mode === "popover" ? "flex-wrap" : "scrollbar-hide overflow-x-auto",
      )}
    >
      {filterTabs().map((tab) => {
        const selected = search.filter === tab.value;
        return (
          <button
            key={tab.value}
            type="button"
            onClick={() => search.setFilter(tab.value)}
            data-filter-chip=""
            data-search-tab=""
            data-selected={selected ? "" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center whitespace-nowrap rounded-(--chip-radius) text-xs font-medium leading-none transition-colors focus-outline",
              mode === "popover" ? "h-7 px-2.5" : "h-8 px-3",
            )}
          >
            <span className="inline-flex items-baseline gap-1.5 leading-none">
              <span>{tab.label}</span>
              <span className="font-normal tabular-nums opacity-65">
                {search.counts[tab.value]}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

type TitlebarSearchModel = ReturnType<typeof useTitlebarSearchModel>;

/** Query, filters, scope, results, and keyboard cursor shared by popover and mobile page. */
function useTitlebarSearchModel({
  nav,
  initialScope = null,
  initialQuery = "",
  onDone,
}: {
  nav: TitlebarSearchNav;
  initialScope?: SearchScope | null;
  initialQuery?: string;
  onDone: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<SearchScope | null>(initialScope);
  const [filters, setFilters] = useState<SearchFilterState>(SEARCH_FILTER_DEFAULT);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [activeIndex, setActiveIndex] = useState(0);

  const trimmed = query.trim();
  const [submittedQuery, setSubmittedQuery] = useState(initialQuery.trim());
  useEffect(() => {
    if (!trimmed) {
      setSubmittedQuery("");
      return;
    }
    if (trimmed === submittedQuery) return;
    const timer = window.setTimeout(() => setSubmittedQuery(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [trimmed, submittedQuery]);
  const queryPending = trimmed !== submittedQuery;

  const workspacesQuery = useWorkspaces();
  const workspaces = workspacesQuery.data ?? EMPTY_WORKSPACES;
  const agentsQuery = useAgents();
  const agents = agentsQuery.data ?? EMPTY_AGENTS;
  const usersQuery = useUsers();
  const users = usersQuery.data ?? EMPTY_USERS;
  const usersById = useUsersById();
  const userResolver = useMemo(() => makeUserNameResolver(usersById), [usersById]);

  const workspaceIdFilter = scope ? undefined : (workspaceFilterId(filters.workspace) ?? undefined);
  const senderQuery = useMemo(() => parseSenderFilter(filters.sender), [filters.sender]);
  const timeQuery = useMemo(() => timeRangeBounds(filters.time), [filters.time]);

  const inviteCoordinator = useOptionalInviteCoordinator();
  const parsedInviteUrl = useMemo(
    () =>
      inviteCoordinator &&
      (trimmed.startsWith("https://") ||
        trimmed.startsWith("http://") ||
        trimmed.toLowerCase().startsWith("silverhand://"))
        ? parseInviteInput(trimmed, { allowInsecureRemote: true })
        : null,
    [inviteCoordinator, trimmed],
  );

  const hasFilters =
    (!scope && filters.workspace !== "all") || filters.sender !== "all" || filters.time !== "all";
  const hasIntent = trimmed.length > 0 || hasFilters;
  const searchEnabled = !queryPending && hasIntent && !parsedInviteUrl;

  const { data, isLoading, isFetching, isError, refetch } = useMessageSearch(
    {
      q: submittedQuery,
      include_identities: !scope,
      workspace_id: workspaceIdFilter,
      conversation_id: scope?.conversationId,
      thread_root_id: scope?.threadRootId,
      stream: scope?.threadRootId ? "thread" : undefined,
      user_id: senderQuery.userId,
      agent_id: senderQuery.agentId,
      from: timeQuery.from,
      to: timeQuery.to,
      limit: 50,
    },
    { enabled: searchEnabled },
  );

  const currentData = searchEnabled ? data : undefined;
  const identities = isError || scope ? undefined : currentData?.identities;
  const results = useMemo(() => currentData?.results ?? [], [currentData]);

  const channels = useMemo(
    () =>
      results.filter(
        (r): r is Extract<SearchResultDto, { type: "conversation" }> => r.type === "conversation",
      ),
    [results],
  );
  const workspaceHits = useMemo(
    () =>
      results.filter(
        (r): r is Extract<SearchResultDto, { type: "workspace" }> => r.type === "workspace",
      ),
    [results],
  );
  const messages = useMemo(
    () =>
      results.filter(
        (r): r is Extract<SearchResultDto, { type: "message" }> => r.type === "message",
      ),
    [results],
  );
  const identityRows = useMemo(
    () => (identities ? [...identities.humans.results, ...identities.agents.results] : []),
    [identities],
  );

  // Byline avatar bytes come strictly from each message hit's own author DTO,
  // never a directory join (#task:1792 B2).
  const messageAuthors = useMemo(() => messages.map((m) => m.message.author), [messages]);
  const { agentAvatarUrls, humanAvatarUrls } = useAuthorAvatarObjectUrls(messageAuthors);

  // Before a query or filter on global search, list recent conversations.
  const allRecent = useRecentConversations();
  const recent = useMemo(() => allRecent.slice(0, RECENT_LIMIT), [allRecent]);
  const recentSources = useMemo(
    () =>
      collectCounterpartAvatarSources(
        recent.flatMap((row) => (row.kind === "direct" ? [row] : [])),
      ),
    [recent],
  );
  const recentAgentAvatars = useAgentAvatarObjectUrls(recentSources.agents);
  const recentHumanAvatars = useUserAvatarObjectUrls(recentSources.users);

  const effectiveTab: FilterKind = scope ? "messages" : filter;

  // One flat ordered list drives both sections and the keyboard cursor, so the
  // highlighted row and the row Enter opens never disagree.
  const sections = useMemo(() => {
    if (!hasIntent) {
      return scope ? [] : recentSection(recent);
    }
    return buildSections(effectiveTab, channels, workspaceHits, identityRows, messages);
  }, [hasIntent, scope, recent, effectiveTab, channels, workspaceHits, identityRows, messages]);
  const flatRows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);

  useEffect(() => {
    setActiveIndex(0);
  }, [submittedQuery, filter, scope, filters]);

  useEffect(() => {
    if (activeIndex >= flatRows.length) {
      setActiveIndex(Math.max(0, flatRows.length - 1));
    }
  }, [activeIndex, flatRows.length]);

  const pairs = useDirectPairs();

  const resetForOpen = useCallback((opts: { scope: SearchScope | null; query?: string }) => {
    setScope(opts.scope);
    setSubmittedQuery(opts.query?.trim() ?? "");
    if (opts.query !== undefined) {
      setQuery(opts.query);
    } else {
      setQuery("");
    }
    setFilters(SEARCH_FILTER_DEFAULT);
    setFilter("all");
    setActiveIndex(0);
  }, []);

  const clearScope = useCallback(() => {
    setScope(null);
    setFilter("all");
    setActiveIndex(0);
  }, []);

  const setWorkspaceFilter = useCallback((workspace: WorkspaceFilterValue) => {
    setFilters((prev) => ({ ...prev, workspace }));
  }, []);

  const setSenderFilter = useCallback((sender: SenderFilterValue) => {
    setFilters((prev) => ({ ...prev, sender }));
  }, []);

  const setTimeRange = useCallback((time: TimeRange) => {
    setFilters((prev) => ({ ...prev, time }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(SEARCH_FILTER_DEFAULT);
  }, []);

  const finish = (): void => {
    setQuery("");
    onDone();
  };

  const runRow = (row: FlatRow): void => {
    if (row.kind === "recent") {
      const conversation = row.conversation;
      if (conversation.kind === "channel") {
        nav.onOpenConversation(conversation.workspaceId, conversation.id);
      } else {
        nav.onOpenDirectPair(conversation.id);
      }
    } else if (row.kind === "message") {
      const place = row.result.conversation;
      if (place.placement_kind === "workspace") {
        nav.onJumpMessage({
          workspaceId: place.workspace.id,
          channelId: place.channel_id,
          threadRootId: row.result.message.thread_root_id,
          messageId: row.result.message.id,
        });
      } else {
        nav.onJumpMessage({
          channelId: place.channel_id,
          threadRootId: row.result.message.thread_root_id,
          messageId: row.result.message.id,
        });
      }
    } else if (row.kind === "channel") {
      if (row.result.conversation.placement_kind === "workspace") {
        nav.onOpenConversation(
          row.result.conversation.workspace.id,
          row.result.conversation.channel_id,
        );
      }
    } else if (row.kind === "workspace") {
      nav.onOpenWorkspace(row.result.workspace.id);
    } else {
      const identity = row.candidate;
      const target: DirectMessageTarget = { kind: row.candidate.kind, id: identity.id };
      const existing = pairs.find(
        (pair) => pair.counterpart.kind === target.kind && pair.counterpart.id === target.id,
      );

      if (existing) {
        nav.onOpenDirectPair(existing.conversation_id);
      } else {
        nav.onOpenDirectDraft(target);
      }
    }

    finish();
  };

  const openParsedInvite = (): void => {
    if (!parsedInviteUrl || !inviteCoordinator) return;
    inviteCoordinator.openJoinByLinkDialog(trimmed);
    finish();
  };

  /** Moves the cursor, switches the result type or opens the active row. */
  const press = (key: SearchKey): boolean => {
    if (key === "enter" && parsedInviteUrl && inviteCoordinator) {
      openParsedInvite();
      return true;
    }
    if (key === "enter" && queryPending) {
      setSubmittedQuery(trimmed);
      return true;
    }
    if (key === "down") {
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, flatRows.length - 1)));
      return true;
    }
    if (key === "up") {
      setActiveIndex((i) => Math.max(i - 1, 0));
      return true;
    }
    if (key === "tab" || key === "backtab") {
      if (!hasIntent || scope) {
        return false;
      }
      const tabs = filterTabs();
      const current = tabs.findIndex((tab) => tab.value === filter);
      const step = key === "backtab" ? -1 : 1;
      const nextTab = tabs[(current + step + tabs.length) % tabs.length];
      if (nextTab) {
        setFilter(nextTab.value);
      }
      return true;
    }
    const row = flatRows[activeIndex];
    if (!row) {
      return false;
    }
    runRow(row);
    return true;
  };

  const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const workspaceHitOwnerAgents = useMemo(() => {
    if (workspaceHits.length === 0) {
      return EMPTY_AGENTS;
    }
    const owners: AgentDto[] = [];
    for (const hit of workspaceHits) {
      const ownerId = hit.workspace.owner_agent_id;
      if (!ownerId) {
        continue;
      }
      const agent = agentsById.get(ownerId);
      if (agent) {
        owners.push(agent);
      }
    }
    return owners;
  }, [workspaceHits, agentsById]);
  const identityHumanSources = useMemo(
    () => identityRows.flatMap((c) => (c.kind === "human" ? [c] : [])),
    [identityRows],
  );
  const identityAgentSources = useMemo(
    () => identityRows.flatMap((c) => (c.kind === "agent" ? [c] : [])),
    [identityRows],
  );
  const ownerAgentAvatars = useAgentAvatarObjectUrls(workspaceHitOwnerAgents);
  const identityHumanAvatars = useAgentAvatarObjectUrls(identityHumanSources);
  const identityAgentAvatars = useAgentAvatarObjectUrls(identityAgentSources);

  return {
    query,
    setQuery,
    trimmed,
    submittedQuery,
    scope,
    clearScope,
    filters,
    hasFilters,
    hasIntent,
    setWorkspaceFilter,
    setSenderFilter,
    setTimeRange,
    resetFilters,
    resetForOpen,
    workspaces,
    agents,
    users,
    userResolver,
    filter,
    setFilter,
    activeIndex,
    setActiveIndex,
    counts: {
      all: channels.length + workspaceHits.length + identityRows.length + messages.length,
      channels: channels.length + workspaceHits.length,
      people: identityRows.length,
      messages: messages.length,
    } satisfies Record<FilterKind, number>,
    identities,
    sections,
    flatRows,
    isLoading: isLoading || (hasIntent && queryPending),
    isFetching,
    isError,
    refetch,
    parsedInviteUrl,
    openParsedInvite,
    runRow,
    press,
    avatars: {
      recentAgentAvatars,
      recentHumanAvatars,
      agentsById,
      ownerAgentAvatars,
      agentAvatarUrls,
      humanAvatarUrls,
      identityHumanAvatars,
      identityAgentAvatars,
    },
  };
}

/** Result-type tabs, result sections, and popover keyboard footer. */
function TitlebarSearchResults({
  search,
  mode,
}: {
  search: TitlebarSearchModel;
  mode: "popover" | "page";
}): JSX.Element {
  const listRef = useRef<HTMLDivElement>(null);
  const { activeIndex, flatRows, identities, sections, hasIntent, scope, parsedInviteUrl } = search;

  useEffect(() => {
    if (mode !== "popover") {
      return;
    }
    const active = listRef.current?.querySelector<HTMLElement>("[data-active]");
    active?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, mode]);

  const showTypeTabs = !scope && hasIntent && !parsedInviteUrl;
  const hideEmptyList =
    Boolean(parsedInviteUrl) || (!hasIntent && (Boolean(scope) || sections.length === 0));

  return (
    <>
      {parsedInviteUrl ? (
        <div
          data-search-divider={hideEmptyList ? undefined : "b"}
          className={cn("shrink-0 px-2 py-2", !hideEmptyList && "border-b border-border-subtle")}
        >
          <button
            type="button"
            data-search-row=""
            data-active={mode === "popover" ? "" : undefined}
            onClick={() => search.openParsedInvite()}
            className="flex w-full items-center gap-2.5 rounded-(--control-radius) px-2.5 py-2 text-left text-sm transition-colors hover:bg-bg-hover focus-outline"
          >
            <InviteLinkIcon className="size-4 shrink-0 text-text-secondary" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-text-primary">{t("invites.searchJoinRow")}</div>
              <div className="truncate text-xs text-text-muted">
                {t("invites.searchJoinSubtitle", {
                  target: parsedInviteUrl.serverUrl ?? parsedInviteUrl.code,
                })}
              </div>
            </div>
          </button>
        </div>
      ) : null}

      {showTypeTabs ? <SearchTypeTabs search={search} mode={mode} /> : null}

      {search.isError ? (
        <div role="alert" className="shrink-0 px-3.5 py-2 text-sm text-text-muted">
          {t("search.searchFailed")}{" "}
          <button type="button" className="underline" onClick={() => void search.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}

      {identities && (identities.humans.truncated || identities.agents.truncated) ? (
        <p className="shrink-0 px-3.5 pt-2 text-xs text-text-muted">{t("search.showingUpTo20")}</p>
      ) : null}

      {hideEmptyList && mode === "popover" ? null : (
        <div
          ref={listRef}
          className={cn(
            "search-list scrollbar-hide overflow-y-auto",
            mode === "popover"
              ? "max-h-[min(56vh,420px)] px-1.5"
              : "flex min-h-0 flex-1 flex-col px-2",
            showTypeTabs ? "pt-1 pb-2" : "py-2",
          )}
        >
          {hasIntent && search.isLoading && flatRows.length === 0 ? (
            <SearchResultsSkeleton />
          ) : hideEmptyList ? null : sections.length === 0 &&
            !search.isFetching &&
            !search.isError ? (
            <SearchEmptyState text={t("search.noResults")} fill={mode !== "popover"} />
          ) : (
            sections.map((section) => (
              <section key={section.key} className="mb-2.5 last:mb-0">
                <header className="flex items-center gap-1.5 px-2.5 py-1 text-(length:--text-badge) font-semibold uppercase tracking-wider text-text-muted">
                  {section.icon}
                  <span>{section.label}</span>
                  {section.key !== "recent" ? (
                    <span className="text-text-muted/70">{section.rows.length}</span>
                  ) : null}
                </header>
                <ul
                  data-search-row-list={section.key === "messages" ? "messages" : "compact"}
                  className={
                    section.key === "messages" ? "flex flex-col gap-1" : "flex flex-col gap-0.5"
                  }
                >
                  {section.rows.map((row) => {
                    const index = flatRows.indexOf(row);
                    const active = mode === "popover" && index === activeIndex;
                    return (
                      <li key={row.key}>
                        {row.kind === "recent" ? (
                          <RecentConversationRow
                            conversation={row.conversation}
                            active={active}
                            agentAvatarUrls={search.avatars.recentAgentAvatars}
                            humanAvatarUrls={search.avatars.recentHumanAvatars}
                            onMouseEnter={() => search.setActiveIndex(index)}
                            onClick={() => search.runRow(row)}
                          />
                        ) : (
                          <TitlebarSearchRow
                            row={row}
                            query={search.submittedQuery}
                            active={active}
                            {...search.avatars}
                            onMouseEnter={() => search.setActiveIndex(index)}
                            onClick={() => search.runRow(row)}
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      )}

      {mode === "popover" ? (
        <div
          data-search-divider={hideEmptyList ? undefined : "t"}
          className={cn(
            "flex items-center justify-between gap-3 px-3.5 py-2 text-(length:--text-meta) text-text-muted",
            !hideEmptyList && "border-t border-border-subtle",
          )}
        >
          <span className="flex items-center gap-3">
            <FooterHint keys={[<EnterIcon className="size-3" />]} label={t("search.open")} />
            <FooterHint
              keys={[<ArrowUpIcon className="size-3" />, <ArrowDownIcon className="size-3" />]}
              label={t("search.navigate")}
            />
            {!scope ? (
              <FooterHint
                keys={[<ArrowRightToLineIcon className="size-3" />]}
                label={t("search.switchType")}
              />
            ) : null}
            <FooterHint keys={["esc"]} label={t("common.close")} />
          </span>
        </div>
      ) : null}
    </>
  );
}

const RECENT_LIMIT = 8;

function recentSection(recent: readonly RecentConversation[]): Section[] {
  if (recent.length === 0) {
    return [];
  }

  return [
    {
      key: "recent",
      label: t("search.recent"),
      icon: <ClockIcon className="size-3" />,
      rows: recent.map((conversation): FlatRow => ({
        kind: "recent",
        key: `recent:${conversation.id}`,
        conversation,
      })),
    },
  ];
}

function RecentConversationRow({
  conversation,
  active,
  agentAvatarUrls,
  humanAvatarUrls,
  onMouseEnter,
  onClick,
}: {
  conversation: RecentConversation;
  active: boolean;
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
  onMouseEnter: () => void;
  onClick: () => void;
}): JSX.Element {
  const tree = useSidebarStyle() === "tree";
  const counterpart =
    conversation.kind === "direct" ? presentCounterpart(conversation.counterpart) : null;
  const title = conversation.kind === "channel" ? conversation.title : counterpart!.label;
  const at = conversation.latest?.created_at ?? null;

  return (
    <button
      type="button"
      onMouseEnter={onMouseEnter}
      onClick={onClick}
      data-search-row=""
      data-active={active ? "" : undefined}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-(--floating-item-radius) px-2.5 py-2 text-left transition-colors"
    >
      {tree ? (
        <span className="flex size-5.5 shrink-0 items-center justify-center">
          {conversation.kind === "direct" ? (
            <AuthorAvatarView
              avatar={counterpart!.avatar}
              size={AVATAR_PX.xs}
              label={counterpart!.label}
              agentAvatarUrls={agentAvatarUrls}
              humanAvatarUrls={humanAvatarUrls}
            />
          ) : (
            <ChannelIcon variant="sticker" visibility={conversation.visibility} />
          )}
        </span>
      ) : (
        <span data-recent-avatar className="flex shrink-0">
          {counterpart ? (
            <AuthorAvatarView
              avatar={counterpart.avatar}
              size={AVATAR_PX.md}
              label={counterpart.label}
              agentAvatarUrls={agentAvatarUrls}
              humanAvatarUrls={humanAvatarUrls}
            />
          ) : (
            <ChannelAvatar id={conversation.id} title={title} size={AVATAR_PX.md} />
          )}
        </span>
      )}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="min-w-0 truncate text-sm font-medium text-text-primary">{title}</span>
        {!tree && conversation.kind === "channel" && conversation.visibility === "private" ? (
          <LockIcon
            role="img"
            aria-label={t("search.private")}
            className="-mx-0.5 size-3 shrink-0 self-center text-text-muted"
          />
        ) : null}
        {conversation.kind === "channel" ? (
          <span className="min-w-0 shrink-[999] truncate text-xs text-text-muted">
            {conversation.workspaceName}
          </span>
        ) : null}
      </span>
      {at !== null ? (
        <span className="shrink-0 text-xs tabular-nums text-text-muted">
          {recentTimeLabel(at, Date.now())}
        </span>
      ) : null}
    </button>
  );
}

interface Section {
  key: string;
  label: string;
  icon: JSX.Element;
  rows: FlatRow[];
}

function SearchEmptyState({ text, fill }: { text: string; fill: boolean }): JSX.Element {
  return (
    <EmptyState
      size="compact"
      fill={fill}
      title={text}
      className={fill ? undefined : "min-h-55 py-0"}
    />
  );
}

function FooterHint({ keys, label }: { keys: ReactNode[]; label: string }): JSX.Element {
  return (
    <span className="flex items-center gap-1">
      {keys.map((key, i) => (
        <kbd
          key={i}
          className="inline-flex h-4 min-w-4.5 items-center justify-center rounded-(--chip-radius) bg-text-primary/10 px-1 font-sans text-(length:--text-meta) leading-none text-text-secondary"
        >
          {key}
        </kbd>
      ))}
      <span>{label}</span>
    </span>
  );
}

function buildSections(
  filter: FilterKind,
  channels: Array<Extract<SearchResultDto, { type: "conversation" }>>,
  workspaces: Array<Extract<SearchResultDto, { type: "workspace" }>>,
  identityRows: SearchIdentity[],
  messages: Array<Extract<SearchResultDto, { type: "message" }>>,
): Section[] {
  const showChannels = filter === "all" || filter === "channels";
  const showPeople = filter === "all" || filter === "people";
  const showMessages = filter === "all" || filter === "messages";

  const sections: Section[] = [];

  if (showPeople && identityRows.length > 0) {
    sections.push({
      key: "people",
      label: t("search.humanAgents"),
      icon: <MembersIcon className="size-3" />,
      rows: identityRows.map((candidate): FlatRow => ({
        kind: "identity",
        key: `identity:${candidate.kind}:${candidate.id}`,
        candidate,
      })),
    });
  }

  if (showChannels && (channels.length > 0 || workspaces.length > 0)) {
    sections.push({
      key: "channels",
      label: t("search.channels"),
      icon: <HashIcon className="size-3" />,
      rows: [
        ...channels.map((result): FlatRow => ({
          kind: "channel",
          key: `channel:${result.conversation.id}`,
          result,
        })),
        ...workspaces.map((result): FlatRow => ({
          kind: "workspace",
          key: `workspace:${result.workspace.id}`,
          result,
        })),
      ],
    });
  }

  if (showMessages && messages.length > 0) {
    sections.push({
      key: "messages",
      label: t("search.messages"),
      icon: <MessageResultIcon className="size-3" />,
      rows: messages.map((result): FlatRow => ({
        kind: "message",
        key: `message:${result.message.id}`,
        result,
      })),
    });
  }

  return sections;
}

function TitlebarSearchRow({
  row,
  query,
  active,
  agentsById,
  ownerAgentAvatars,
  agentAvatarUrls,
  humanAvatarUrls,
  identityHumanAvatars,
  identityAgentAvatars,
  onMouseEnter,
  onClick,
}: {
  row: Exclude<FlatRow, { kind: "recent" }>;
  query: string;
  active: boolean;
  agentsById: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatars: ReadonlyMap<string, string | null>;
  agentAvatarUrls: Map<string, string | null>;
  humanAvatarUrls: Map<string, string | null>;
  identityHumanAvatars: Map<string, string | null>;
  identityAgentAvatars: Map<string, string | null>;
  onMouseEnter: () => void;
  onClick: () => void;
}): JSX.Element {
  const item: SearchItem =
    row.kind === "channel"
      ? { kind: "conversation", result: row.result }
      : row.kind === "workspace"
        ? { kind: "workspace", result: row.result }
        : row.kind === "identity"
          ? { kind: "identity", candidate: row.candidate }
          : { kind: "message", result: row.result };
  return (
    <SearchResultItem
      item={item}
      query={query}
      active={active}
      agentsById={agentsById}
      ownerAgentAvatarUrls={ownerAgentAvatars}
      agentAvatarUrls={agentAvatarUrls}
      userAvatarUrls={humanAvatarUrls}
      identityAgentAvatars={identityAgentAvatars}
      identityHumanAvatars={identityHumanAvatars}
      onMouseEnter={onMouseEnter}
      onClick={onClick}
    />
  );
}
