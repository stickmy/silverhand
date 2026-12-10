import type { AgentRunState } from "@silverhand/shared";

/** What the activity line needs to know about an agent. */
export interface ActivityAgent {
  id: string;
  name: string;
  display_name?: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  starting: "Starting…",
  thinking: "Thinking…",
  tool_running: "Thinking…",
  waiting: "Waiting…",
};

/** A run's state in words, without its streamed snippet. */
export function activityStatusLabel(state: AgentRunState): string {
  return STATUS_LABEL[state.status] || state.status;
}

/**
 * Main-status priority for the line's subject and for sorting the expanded
 * list. Lower rank = more "foreground". A running tool is the most concrete
 * signal; compaction is a notable transient; thinking / starting are the quiet
 * states. Same rank ties break on most-recent activity (see `pickOrder`).
 */
function statusRank(state: AgentRunState): number {
  if (state.status === "tool_running") return 0;
  if (state.compacting) return 1;
  if (state.status === "thinking") return 2;
  if (state.status === "waiting") return 3;
  if (state.status === "starting") return 4;
  return 5;
}

function pickOrder(a: AgentRunState, b: AgentRunState): number {
  const r = statusRank(a) - statusRank(b);
  if (r !== 0) return r;
  return b.lastActivityAt - a.lastActivityAt;
}

/**
 * Active run-states: non-terminal (drop `idle` / `failed`), optionally
 * restricted to an agent allow-list (a thread's follower agents), then sorted
 * by main-status priority and recency.
 *
 * `restrictToAgentIds`: `null`/`undefined` = no restriction; a list (even
 * empty) restricts to exactly those agent ids, so an empty list legitimately
 * yields nothing (a thread with no follower agents).
 */
export function selectActiveRunStates(
  runStates: readonly AgentRunState[],
  restrictToAgentIds?: readonly string[] | null,
): AgentRunState[] {
  const restrictSet = restrictToAgentIds ? new Set(restrictToAgentIds) : null;
  return runStates
    .filter((s) => s.status !== "idle" && s.status !== "failed")
    .filter((s) => !restrictSet || restrictSet.has(s.agentId))
    .sort(pickOrder);
}

/** The tool the run is in right now, if any. */
function liveTool(state: AgentRunState): string | null {
  return state.status === "tool_running" ? state.detail?.trim() || null : null;
}

export function activityAgentName(agent: ActivityAgent | undefined): string {
  return agent ? `@${agent.display_name?.trim() || agent.name}` : "@agent";
}

/** The resting line: who leads, how many others run, and what it is doing. */
export interface ActivityLine {
  subject: AgentRunState;
  name: string;
  others: number;
  /** The live tool, else compaction; null otherwise. */
  badge: string | null;
  /** The state in words. */
  status: string;
}

/** The line for `active` (from `selectActiveRunStates`); null while none runs. */
export function activityLineOf(
  active: readonly AgentRunState[],
  agentOf: (id: string) => ActivityAgent | undefined,
): ActivityLine | null {
  const subject = active[0];
  if (!subject) return null;
  return {
    subject,
    name: activityAgentName(agentOf(subject.agentId)),
    others: active.length - 1,
    badge: liveTool(subject) ?? (subject.compacting ? "Compacting" : null),
    status: activityStatusLabel(subject),
  };
}
