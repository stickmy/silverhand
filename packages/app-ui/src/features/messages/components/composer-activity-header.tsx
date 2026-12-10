import { useEffect, useMemo, useState } from "react";
import type { AgentDto } from "@silverhand/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { useAgentRunStates } from "@/features/channels/hooks";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useOpenAgentActivity } from "../hooks/use-open-agent-activity";
import { activityLineOf, selectActiveRunStates } from "../model/composer-activity";
import { t } from "@/lib/i18n";

const FACES = 3;

function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

/** Returns elapsed milliseconds since `epochMs`, updating every second. */
function useLiveMs(epochMs: number): number {
  const [delta, setDelta] = useState(() => Date.now() - epochMs);
  useEffect(() => {
    setDelta(Date.now() - epochMs);
    const id = setInterval(() => setDelta(Date.now() - epochMs), 1000);
    return () => clearInterval(id);
  }, [epochMs]);
  return delta;
}

interface ComposerActivityHeaderProps {
  conversationId: string;
  /** Only these agents' runs; a thread passes its follower agents because the
   *  run-state stream is channel-scoped. `null`/`undefined` = no restriction. */
  restrictToAgentIds?: readonly string[] | null;
}

/**
 * The agents at work, as one short capsule above the composer: their faces,
 * the leading one's name, its live tool or state, and how long it has run.
 * Out of flow, so a run starting or ending never resizes the message list.
 * Details live in the agent's activity panel: a click opens it, or with
 * several agents first offers a list to choose from.
 */
export function ComposerActivityHeader({
  conversationId,
  restrictToAgentIds,
}: ComposerActivityHeaderProps): JSX.Element | null {
  const { data: runStates = [] } = useAgentRunStates(conversationId);
  const { data: directoryAgents = [] } = useAgents();
  const openAgentActivity = useOpenAgentActivity();

  const active = useMemo(
    () => selectActiveRunStates(runStates, restrictToAgentIds),
    [runStates, restrictToAgentIds],
  );
  const shown = useMemo(
    () => active.flatMap((s) => directoryAgents.find((a) => a.id === s.agentId) ?? []),
    [directoryAgents, active],
  );
  const avatarUrls = useAgentAvatarObjectUrls(shown);
  const elapsedMs = useLiveMs(active[0]?.startedAt ?? Date.now());

  const byId = (id: string): AgentDto | undefined => shown.find((a) => a.id === id);
  const line = activityLineOf(active, byId);
  if (!line) return null;

  const several = line.others > 0;
  const label = several
    ? `${line.name} +${line.others}`
    : t("messages.openActivity", { name: line.name });
  const capsule = (
    <button
      type="button"
      data-composer-activity=""
      onClick={several ? undefined : () => openAgentActivity(line.subject.agentId)}
      title={label}
      aria-label={label}
      className="absolute bottom-full left-0 z-(--z-raised) flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 bg-bg-floating pr-3 pl-1.5 text-xs text-text-muted transition-colors hover:bg-bg-elevated focus-outline"
    >
      <span className="flex shrink-0 pr-0.5">
        {active.slice(0, FACES).map((state, i) => {
          const agent = byId(state.agentId);
          return (
            <AgentAvatar
              key={state.runId}
              runtime={agent?.runtime ?? "claude"}
              size={AVATAR_PX.xs}
              avatarObjectUrl={avatarUrls.get(state.agentId) ?? null}
              alt={agent?.display_name || agent?.name}
              className={"rounded-full ring-2 ring-bg-floating " + (i > 0 ? "-ml-1.5" : "")}
            />
          );
        })}
      </span>
      <span className="shrink-0 font-medium text-text-primary">
        {line.others > 0 ? `${line.name} +${line.others}` : line.name}
      </span>
      <span className="min-w-0 truncate">{line.badge ?? line.status}</span>
      <span className="shrink-0 tabular-nums text-text-muted/70">{formatMs(elapsedMs)}</span>
    </button>
  );
  if (!several) return capsule;

  return (
    <AppDropdownMenu trigger={capsule} side="top" align="start">
      {active.map((state) => {
        const agent = byId(state.agentId);
        const row = activityLineOf([state], () => agent);
        return (
          <AppDropdownMenuItem
            key={state.runId}
            icon={
              <AgentAvatar
                runtime={agent?.runtime ?? "claude"}
                size={AVATAR_PX.xs}
                avatarObjectUrl={avatarUrls.get(state.agentId) ?? null}
                alt={agent?.display_name || agent?.name}
                className="rounded-full"
              />
            }
            trailing={<Elapsed since={state.startedAt} />}
            onSelect={() => openAgentActivity(state.agentId)}
          >
            <span className="font-medium">{row?.name}</span>
            <span className="ml-1.5 text-text-muted">{row?.badge ?? row?.status}</span>
          </AppDropdownMenuItem>
        );
      })}
    </AppDropdownMenu>
  );
}

function Elapsed({ since }: { since: number }): JSX.Element {
  return <span className="tabular-nums text-text-muted/70">{formatMs(useLiveMs(since))}</span>;
}
