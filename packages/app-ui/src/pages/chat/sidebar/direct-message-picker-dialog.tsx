import { useMemo, useState } from "react";
import type { AgentDto, DirectPairListItem, UserDto } from "@silverhand/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchIcon } from "@/icons";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useRelatedUsers } from "@/features/users/related-users";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { AuthorAvatarView } from "@/features/messages/components/author-avatar-view";
import type { AuthorAvatar } from "@/features/messages/model/author-presentation";
import { t } from "@/lib/i18n";

export interface DirectMessagePickerEntry {
  kind: "human" | "agent";
  id: string;
  name: string;
  displayName: string;
  avatar: AuthorAvatar;
  avatarUrl: string | null;
  /** Existing direct pair id, whether currently visible or hidden. */
  existingConversationId: string | null;
  hidden: boolean;
}

/** Merge live people & DM-capable agents with existing direct pairs (including
 *  hidden pairs so closed conversations are one click away from reopening). */
export function buildDirectMessagePickerEntries(input: {
  viewerId: string | null;
  relatedUsers: readonly UserDto[];
  agents: readonly AgentDto[];
  pairs: readonly DirectPairListItem[];
}): { people: DirectMessagePickerEntry[]; agents: DirectMessagePickerEntry[] } {
  const pairByKey = new Map<string, DirectPairListItem>();
  for (const pair of input.pairs) {
    pairByKey.set(`${pair.counterpart.kind}:${pair.counterpart.id}`, pair);
  }

  const peopleMap = new Map<string, DirectMessagePickerEntry>();
  for (const user of input.relatedUsers) {
    if (user.id === input.viewerId) continue;
    const pair = pairByKey.get(`human:${user.id}`);
    peopleMap.set(user.id, {
      kind: "human",
      id: user.id,
      name: user.name,
      displayName: user.display_name || user.name,
      avatar: { variant: "user", id: user.id },
      avatarUrl: user.avatar_url,
      existingConversationId: pair?.conversation_id ?? null,
      hidden: pair?.hidden === true,
    });
  }
  for (const pair of input.pairs) {
    if (pair.counterpart.status !== "active" || pair.counterpart.kind !== "human") continue;
    if (pair.counterpart.id === input.viewerId || peopleMap.has(pair.counterpart.id)) continue;
    peopleMap.set(pair.counterpart.id, {
      kind: "human",
      id: pair.counterpart.id,
      name: pair.counterpart.name,
      displayName: pair.counterpart.display_name || pair.counterpart.name,
      avatar: { variant: "user", id: pair.counterpart.id },
      avatarUrl: pair.counterpart.avatar_url,
      existingConversationId: pair.conversation_id,
      hidden: pair.hidden === true,
    });
  }

  const agentsMap = new Map<string, DirectMessagePickerEntry>();
  for (const agent of input.agents) {
    const pair = pairByKey.get(`agent:${agent.id}`);
    if (agent.session_scope !== "agent" && !pair) continue;
    agentsMap.set(agent.id, {
      kind: "agent",
      id: agent.id,
      name: agent.name,
      displayName: agent.display_name || agent.name,
      avatar: { variant: "agent", id: agent.id, runtime: agent.runtime },
      avatarUrl: agent.avatar_url,
      existingConversationId: pair?.conversation_id ?? null,
      hidden: pair?.hidden === true,
    });
  }
  for (const pair of input.pairs) {
    if (pair.counterpart.status !== "active" || pair.counterpart.kind !== "agent") continue;
    if (agentsMap.has(pair.counterpart.id)) continue;
    agentsMap.set(pair.counterpart.id, {
      kind: "agent",
      id: pair.counterpart.id,
      name: pair.counterpart.name,
      displayName: pair.counterpart.display_name || pair.counterpart.name,
      avatar: { variant: "agent", id: pair.counterpart.id, runtime: pair.counterpart.runtime },
      avatarUrl: pair.counterpart.avatar_url,
      existingConversationId: pair.conversation_id,
      hidden: pair.hidden === true,
    });
  }

  const byLabel = (a: DirectMessagePickerEntry, b: DirectMessagePickerEntry) =>
    a.displayName.localeCompare(b.displayName);

  return {
    people: Array.from(peopleMap.values()).sort(byLabel),
    agents: Array.from(agentsMap.values()).sort(byLabel),
  };
}

export function filterDirectMessagePickerEntries(
  entries: readonly DirectMessagePickerEntry[],
  query: string,
): DirectMessagePickerEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter(
    (entry) =>
      entry.displayName.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle),
  );
}

const EMPTY_USERS: readonly UserDto[] = [];
const EMPTY_AGENTS: readonly AgentDto[] = [];

export function DirectMessagePickerDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectDirectPair: (conversationId: string) => void;
  onSelectDirectDraft: (target: DirectMessageTarget) => void;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const viewerQuery = useViewerUser();
  const viewer =
    viewerQuery.data &&
    !isRegistrationRequired(viewerQuery.data) &&
    !isBackendUnreachable(viewerQuery.data) &&
    !isUpdateRequired(viewerQuery.data)
      ? viewerQuery.data
      : null;

  const pairs = useDirectPairs();
  const { data: relatedUsers = EMPTY_USERS } = useRelatedUsers(
    props.open ? (viewer?.id ?? null) : null,
  );
  const { data: agents = EMPTY_AGENTS } = useAgents();

  const { people, agents: agentEntries } = useMemo(
    () =>
      buildDirectMessagePickerEntries({
        viewerId: viewer?.id ?? null,
        relatedUsers,
        agents,
        pairs,
      }),
    [viewer?.id, relatedUsers, agents, pairs],
  );

  const filteredPeople = useMemo(
    () => filterDirectMessagePickerEntries(people, query),
    [people, query],
  );
  const filteredAgents = useMemo(
    () => filterDirectMessagePickerEntries(agentEntries, query),
    [agentEntries, query],
  );

  const userAvatarSources = useMemo(
    () => filteredPeople.map((e) => ({ id: e.id, avatar_url: e.avatarUrl })),
    [filteredPeople],
  );
  const agentAvatarSources = useMemo(
    () => filteredAgents.map((e) => ({ id: e.id, avatar_url: e.avatarUrl })),
    [filteredAgents],
  );
  const humanAvatarUrls = useUserAvatarObjectUrls(props.open ? userAvatarSources : []);
  const agentAvatarUrls = useAgentAvatarObjectUrls(props.open ? agentAvatarSources : []);

  const handlePick = (entry: DirectMessagePickerEntry) => {
    setQuery("");
    props.onOpenChange(false);
    if (entry.existingConversationId) {
      props.onSelectDirectPair(entry.existingConversationId);
    } else {
      props.onSelectDirectDraft({ kind: entry.kind, id: entry.id });
    }
  };

  const hasResults = filteredPeople.length > 0 || filteredAgents.length > 0;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[75vh] max-w-md flex-col gap-3 p-4">
        <DialogHeader>
          <DialogTitle>{t("chat.newDirectMessage")}</DialogTitle>
        </DialogHeader>

        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-muted" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("chat.searchDirectMessageTargets")}
            className="pl-8 text-sm"
          />
        </div>

        <div className="scrollbar-hide -mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
          {!hasResults ? (
            <p className="py-6 text-center text-xs text-text-muted">
              {t("chat.noDirectMessageTargets")}
            </p>
          ) : null}

          {filteredPeople.length > 0 ? (
            <div>
              <div className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                {t("chat.directMessagePeople")}
              </div>
              <ul className="flex flex-col gap-0.5">
                {filteredPeople.map((entry) => (
                  <PickerRow
                    key={`human:${entry.id}`}
                    entry={entry}
                    agentAvatarUrls={agentAvatarUrls}
                    humanAvatarUrls={humanAvatarUrls}
                    onSelect={() => handlePick(entry)}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          {filteredAgents.length > 0 ? (
            <div>
              <div className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                {t("chat.directMessageAgents")}
              </div>
              <ul className="flex flex-col gap-0.5">
                {filteredAgents.map((entry) => (
                  <PickerRow
                    key={`agent:${entry.id}`}
                    entry={entry}
                    agentAvatarUrls={agentAvatarUrls}
                    humanAvatarUrls={humanAvatarUrls}
                    onSelect={() => handlePick(entry)}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PickerRow({
  entry,
  agentAvatarUrls,
  humanAvatarUrls,
  onSelect,
}: {
  entry: DirectMessagePickerEntry;
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
  onSelect: () => void;
}): JSX.Element {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-2.5 rounded-(--row-radius) px-2 py-1.5 text-left text-sm text-text-primary transition-colors hover:bg-bg-nav-hover focus-outline"
      >
        <AuthorAvatarView
          avatar={entry.avatar}
          size={20}
          label={entry.displayName}
          agentAvatarUrls={agentAvatarUrls}
          humanAvatarUrls={humanAvatarUrls}
        />
        <span className="min-w-0 flex-1 truncate font-medium">{entry.displayName}</span>
        {entry.name !== entry.displayName ? (
          <span className="shrink-0 text-xs text-text-muted">@{entry.name}</span>
        ) : null}
        {entry.hidden ? (
          <span className="shrink-0 rounded-(--pill-radius) border border-border-subtle px-1.5 py-0.5 text-[10px] leading-none text-text-muted">
            {t("chat.directMessageHiddenBadge")}
          </span>
        ) : null}
      </button>
    </li>
  );
}
