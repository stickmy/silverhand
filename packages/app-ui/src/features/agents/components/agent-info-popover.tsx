import * as Popover from "@radix-ui/react-popover";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClearIcon, PlayIcon, PowerIcon, RefreshIcon, RemoveMemberIcon } from "@/icons";
import {
  reasoningEffortLabel,
  runtimeCliLabel,
  runtimeSupportsReasoningEffort,
  type AgentDto,
} from "@silverhand/shared";
import { unknownComputerLabel } from "@/features/computers/model/host-display";
import { cn } from "@/lib/cn";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import {
  canControlDirectAgent,
  directAgentControlState,
} from "@/features/agents/model/direct-agent-control";
import {
  useChannelAgents,
  useChannelAgentRuntime,
  useClearAgentSession,
  useRemoveAgentFromChannel,
  useStartAgent,
  useStopAgent,
} from "@/features/channels/hooks";
import {
  canEditAgentProfile,
  canRemoveAgentFromChannel,
} from "@/features/agents/model/permissions";
import { useConversationById } from "@/features/conversations/use-conversation-by-id";
import { useConversationPaneCapabilities } from "@/features/conversations/pane-capabilities-context";
import {
  useAgentAvailability,
  useAgentRuntimeState,
  projectRosterMembership,
  useAgentPresence,
} from "@/features/agents/hooks/hooks";
import {
  presenceAuthorityFor,
  projectMemberRuntimeStatus,
} from "@/features/agents/model/member-runtime-status";
import {
  PRESENCE_TONE_DOT,
  projectPresence,
  type PresenceDisplay,
} from "@/features/agents/model/presence-projection";
import { useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { useAgentAvatarObjectUrl } from "@/features/agents/hooks/avatar-hooks";
import { isBackendUnreachable, isUpdateRequired, useViewerUser } from "@/features/session/hooks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AgentAvatar } from "../../../components/agent-avatar";
import { AVATAR_PX } from "../../../components/avatar-scale";
import { t, useLocale } from "@/lib/i18n";

interface AgentInfoPopoverProps {
  agent: AgentDto;
  /** The element that triggers the popover (rendered via Radix
   *  `asChild`). */
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** When set, the card carries a presence line + (when crashed) a retry
   *  action. WHICH AUTHORITY answers the line is the placement's, not this
   *  prop's: a roster placement shows the run state of the session serving this
   *  conversation and can also answer `Not here`; a workspace-less DirectPair
   *  shows the agent's global Availability (#task:2039, #task:2123). */
  conversationId?: string | null;
  /** `'click'` (default) opens on click for standalone controls.
   *  `'hover'` opens on pointer-enter and
   *  closes on pointer-leave with a small grace window so the user
   *  can move into the popover content. Used by inline mention pills,
   *  message author/avatar controls, and the member strip. */
  trigger?: "click" | "hover";
  /**
   * Avatar object URL resolved by the parent's batch hook.
   *
   * - `undefined` (omitted) — caller is a standalone surface with no
   *   batch context (settings page, dev tools); fall back to an internal
   *   single-agent `useAgentAvatarObjectUrl` so the popover still shows
   *   the right image.
   * - `null` — parent looked it up and the agent has no avatar (or it
   *   is still loading); render the runtime tint, no fetch.
   * - `string` — use the parent's blob URL directly.
   *
   * Required for high-frequency render sites (timeline message authors,
   * inline `@mentions`, header member chips). Without it, every popover
   * instance would fire its own GET — which destroys the batch-hook
   * contract. PR-2 review caught this and made the prop the canonical
   * path for those callers.
   */
  avatarObjectUrl?: string | null;
}

const HOVER_OPEN_DELAY_MS = 80;
const HOVER_CLOSE_DELAY_MS = 120;

/**
 * Compact agent info card. Shows avatar, display name + handle,
 * runtime/model, presence (the roster's run state in a channel, the agent's
 * global Availability in a workspace-less DirectPair — `PresenceInline`), and an
 * optional retry affordance when the agent has crashed in this conversation.
 *
 * Two trigger modes: click (standalone controls) and hover
 * (inline mentions, message author/avatar, and member strip in conversation header). Hover mode is implemented via
 * controlled `open` rather than a separate Radix HoverCard primitive
 * to keep the dep surface narrow.
 *
 * Single visual contract — the same card renders on every surface
 * (header member chip, message stream avatar/author, inline @mention).
 * Roster management and direct-pair runtime controls resolve their own
 * permissions and state authorities when a `conversationId` is provided.
 * There is no per-call
 * `management` switch (#task:912 review round 8 — the user noted that
 * the chip and the message-stream popover should not diverge).
 */
export function AgentInfoPopover({
  agent,
  children,
  side = "bottom",
  align = "start",
  conversationId,
  trigger = "click",
  avatarObjectUrl,
}: AgentInfoPopoverProps): JSX.Element {
  useLocale();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [managementDialogOpen, setManagementDialogOpen] = useState(false);
  // What the SURFACE this card is rendered in can do — the pane's mode
  // projection answers it (#task:2039), so the popover neither infers presence
  // from where it happens to be rendered nor starts a roster read that the
  // placement has no roster for.
  const paneCaps = useConversationPaneCapabilities();
  // Fallback only when the caller is unbatched (`undefined`). The
  // explicit `null` case from a batched parent means "no avatar yet"
  // and must NOT trigger an internal fetch — that was the PR-2 review
  // blocker (every timeline popover otherwise re-fetched per instance).
  // `useAgentAvatarObjectUrl` short-circuits on null input, so passing
  // `null` here is a deliberate no-fetch path.
  const fallbackAvatarObjectUrl = useAgentAvatarObjectUrl(
    avatarObjectUrl === undefined ? agent.avatar_url : null,
  );
  const resolvedAvatarObjectUrl =
    avatarObjectUrl === undefined ? fallbackAvatarObjectUrl : avatarObjectUrl;
  // Single timer reused for both open and close so consecutive
  // pointer transitions cancel each other out cleanly.
  const timerRef = useRef<number | null>(null);
  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => () => clearTimer(), []);

  const scheduleOpen = (): void => {
    if (trigger !== "hover") return;
    clearTimer();
    timerRef.current = window.setTimeout(() => setHoverOpen(true), HOVER_OPEN_DELAY_MS);
  };
  const scheduleClose = (): void => {
    if (trigger !== "hover") return;
    clearTimer();
    timerRef.current = window.setTimeout(() => setHoverOpen(false), HOVER_CLOSE_DELAY_MS);
  };

  const rootProps =
    trigger === "hover"
      ? { open: hoverOpen || managementDialogOpen, onOpenChange: setHoverOpen }
      : {};

  return (
    <Popover.Root {...rootProps}>
      <Popover.Trigger asChild onPointerEnter={scheduleOpen} onPointerLeave={scheduleClose}>
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          onPointerEnter={scheduleOpen}
          onPointerLeave={scheduleClose}
          data-popover-frame="info"
          className="z-(--z-dialog) w-68 max-w-[calc(100vw-32px)] bg-bg-floating shadow-popover outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {/* Three-band layout: identity header (avatar + full-width name and
              @handle), runtime spec list (computer / runtime / model / effort),
              and a conversation footer (presence left, icon-only controls
              right). Separating the bands keeps long names, model ids, and up
              to four action buttons readable inside a compact 272px card. */}
          <div className="flex items-center gap-3 p-3">
            <AgentAvatar
              runtime={agent.runtime}
              size={AVATAR_PX.xl}
              avatarObjectUrl={resolvedAvatarObjectUrl}
              alt={agent.display_name || agent.name}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-text-primary">
                {agent.display_name || agent.name}
              </div>
              <div className="truncate font-mono text-xs text-text-muted">@{agent.name}</div>
            </div>
          </div>
          <AgentSpecList agent={agent} />
          {conversationId ? (
            <div className="flex min-h-9 items-center justify-between gap-2 border-t border-border-subtle py-1.5 pl-3 pr-1.5 empty:hidden">
              <PresenceInline
                agent={agent}
                conversationId={conversationId}
                hasRoster={paneCaps.hasRoster}
              />
              {/* Per-conversation agent management is a roster surface, so the
                  placement's capability decides whether it mounts at all; a
                  DirectPair must not start the four roster reads. */}
              {conversationId && paneCaps.hasRoster ? (
                <AgentManagementActions
                  agent={agent}
                  conversationId={conversationId}
                  onDialogOpenChange={setManagementDialogOpen}
                />
              ) : conversationId && !paneCaps.hasRoster ? (
                <DirectAgentActions
                  agent={agent}
                  conversationId={conversationId}
                  onDialogOpenChange={setManagementDialogOpen}
                />
              ) : null}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AgentSpecList({
  agent,
}: {
  agent: Pick<AgentDto, "host_label" | "runtime" | "model" | "reasoning_effort">;
}): JSX.Element {
  const showReasoning =
    runtimeSupportsReasoningEffort(agent.runtime) || agent.reasoning_effort !== null;
  const model = agent.model?.trim() || null;
  const reasoning = agent.reasoning_effort ? reasoningEffortLabel(agent.reasoning_effort) : null;

  return (
    <dl className="space-y-1.5 border-t border-border-subtle px-3 py-2.5 text-xs">
      <AgentSpecRow
        label={t("agents.computer")}
        value={agent.host_label}
        placeholder={unknownComputerLabel()}
      />
      <AgentSpecRow label={t("agents.runtime")} value={runtimeCliLabel(agent.runtime)} />
      <AgentSpecRow
        label={t("agents.model")}
        value={model}
        placeholder={t("agents.driverDefault")}
        mono
      />
      {showReasoning ? (
        <AgentSpecRow
          label={t("agents.reasoning")}
          value={reasoning}
          placeholder={t("agents.driverDefault")}
        />
      ) : null}
    </dl>
  );
}

function AgentSpecRow({
  label,
  value,
  placeholder,
  mono = false,
}: {
  label: string;
  value: string | null | undefined;
  placeholder?: string;
  mono?: boolean;
}): JSX.Element {
  const displayed = value && value.length > 0 ? value : null;
  const text = displayed ?? placeholder ?? "—";

  return (
    <div className="flex items-baseline justify-between gap-3 leading-snug">
      <dt className="shrink-0 text-text-muted">{label}</dt>
      <dd
        title={text}
        className={cn(
          "min-w-0 truncate text-right",
          displayed ? "text-text-primary" : "italic text-text-muted",
          displayed && mono && "font-mono",
        )}
      >
        {text}
      </dd>
    </div>
  );
}

/** One visual contract for every presence line, whichever authority answered:
 *  the same pip + the same word next to the name. Everything on it comes from the
 *  one projection (`projectPresence`) — the dot colour from the tone, the label
 *  from the word, the accessible name from `a11yLabel` so a crashed session's
 *  folded `Offline` still says failed to a screen reader. Two agents in the same
 *  state never read differently (#task:2128).
 *
 *  Two a11y/hover rules, both from @Cindy's #task:2128 review:
 *   - A crash must NOT emit a `title`: shiki's ruling is "Offline + fault colour,
 *     no tooltip", and the detail sentence for `failed` IS that failure tooltip.
 *     So `failed` shows no hover caption; the failure reaches AT non-visually via
 *     the accessible name below. Other tones keep their scope-detail caption.
 *   - The accessible name rides `role="img"`, not a bare `<span>` + `aria-label`
 *     (a span has no implicit role, so a screen reader may name it from the
 *     visible word alone and drop a crash's "session failed"). `role="img"` names
 *     the whole thing from `a11yLabel` and reads once — the decorative pip and the
 *     visible label are not announced a second time. */
function PresenceLine({ display }: { display: PresenceDisplay }): JSX.Element {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 text-(length:--text-badge) text-text-muted"
      title={display.tone === "failed" ? undefined : display.detail}
      role="img"
      aria-label={display.a11yLabel}
    >
      <span
        data-status-pip
        className={
          "size-1.5 rounded-(--pill-radius) " +
          PRESENCE_TONE_DOT[display.tone] +
          (display.pulse ? " motion-safe:animate-pulse" : "")
        }
      />
      {display.label}
    </span>
  );
}

/**
 * The agent's presence next to its name (#task:2039, #task:2123).
 *
 * WHICH AUTHORITY ANSWERS IS A PROPERTY OF THE PLACEMENT, and the decision is a
 * named pure function (`presenceAuthorityFor`) switched exhaustively here — this
 * branch is exactly where the two authorities used to be crossed:
 *
 *  - `roster_runtime` (a channel) — the run state of the session serving this
 *    conversation, plus the membership answer (`Not here`) only a roster can
 *    state. This card is opened FROM the member chip, and the chip has always
 *    shown that run state, so reading the agent's global Availability here
 *    produced `Idle` on the chip and `Online` in the card above it — one agent,
 *    two words, both live (#task:2123).
 *  - `global_presence` (a `direct_pair`) — unchanged. There is no membership
 *    question and no conversation-scoped slot; reading a roster row here once
 *    told a user their DM counterpart was `Not here` while it was answering them
 *    (shiki, #task:2039).
 *
 * The switch picks a COMPONENT, not a value, because the choice also decides
 * which reads to start: a DirectPair must not issue the roster reads at all.
 */
function PresenceInline({
  agent,
  conversationId,
  hasRoster,
}: {
  agent: AgentDto;
  conversationId: string;
  hasRoster: boolean;
}): JSX.Element | null {
  switch (presenceAuthorityFor(hasRoster)) {
    case "roster_runtime":
      return <RosterMemberPresence agent={agent} conversationId={conversationId} />;
    case "global_presence":
      return <GlobalPresenceInline agent={agent} />;
  }
}

/**
 * Global presence — the surfaces that ask "can this agent work for me at all",
 * which after #task:2123 means a workspace-less DirectPair and the agent's own
 * profile, never a roster placement.
 */
function GlobalPresenceInline({ agent }: { agent: AgentDto }): JSX.Element | null {
  // Availability (host reachable × agent valid — "can it work for me now") is
  // the primary axis and the only source of Offline; the presence-clock deadline
  // distinguishes Online from Away once available (#task:2049). Reading Offline
  // from a process-liveness bit ALONE was the old bug — a reachable agent that
  // had just replied showed Offline because its runtime had exited. `useAgentPresence`
  // reads Offline solely from availability, so idle now reads Away, not Offline.
  const presence = useAgentPresence(agent.id);
  // `null` = no definite answer yet (availability pending / errored). Draw
  // nothing rather than assert a speculative status.
  if (presence === null) return null;
  return <PresenceLine display={projectPresence({ scope: "global", presence })} />;
}

/**
 * A roster placement's presence line: the SAME state the member chip's dot shows,
 * from the SAME projection (`projectMemberRuntimeStatus`), so the card and the
 * chip it was opened from cannot disagree (#task:2123).
 *
 * BOTH READS ARE THREE-STATE, and neither may be defaulted. Membership answers
 * `unknown` until the roster read is settled-successful (@Cindy, #task:2039) —
 * a pending or cold-errored roster must not impersonate `Not here` — and the
 * runtime read gets the same discipline here: raw `query.data`, because a `= []`
 * default would turn "not answered" into "answered, no row" and assert Idle for
 * every agent in the channel while the read is in flight or failing.
 *
 * The scope of the answering slot rides the DETAIL sentence only. An
 * agent-scoped agent has one session serving every conversation, so "Online in
 * this channel" would be a claim its slot does not support; the word is the same
 * either way, and `projectPresence` owns the distinction (#task:2128).
 */
function RosterMemberPresence({
  agent,
  conversationId,
}: {
  agent: AgentDto;
  conversationId: string;
}): JSX.Element | null {
  const { data: members } = useChannelAgents(conversationId);
  const { data: runtime } = useChannelAgentRuntime(conversationId);
  const status = projectMemberRuntimeStatus({
    membership: projectRosterMembership(members, agent.id),
    runtime,
    agentId: agent.id,
  });
  const display = projectPresence({ scope: "conversation", runtime: status });
  // `null` = `unknown`: the roster read has not settled, so there is no honest
  // word yet (this is the type narrowing too — `unknown` is the only status
  // without a display).
  if (display === null) return null;
  return <PresenceLine display={display} />;
}

function AgentManagementActions({
  agent,
  conversationId,
  onDialogOpenChange,
}: {
  agent: AgentDto;
  conversationId: string;
  onDialogOpenChange: (open: boolean) => void;
}): JSX.Element | null {
  const { data: conversationAgents = [] } = useChannelAgents(conversationId);
  // Raw, like the presence line's: the projection answers `unknown` for an
  // unsettled read, and Stop then stays disabled — the fail-closed direction for
  // a control, and reached without a `= []` that would call it `no_session`.
  const { data: conversationRuntime } = useChannelAgentRuntime(conversationId);
  const start = useStartAgent(conversationId);
  const stop = useStopAgent(conversationId);
  const clearSession = useClearAgentSession(conversationId, agent.session_scope);
  const removeFromChannel = useRemoveAgentFromChannel(conversationId);
  const { data: viewer } = useViewerUser();
  // Resolve the viewer's role in THIS conversation's workspace so the
  // remove gate can honor "workspace owner/admin" without callers having
  // to thread a workspaceId through every popover surface (mentions,
  // message authors, header chips). Both queries are cached and only
  // mount when the popover content opens.
  const conversation = useConversationById(conversationId);
  const { data: memberLists } = useWorkspaceMemberLists(conversation.ref?.workspace_id ?? null);
  const [clearOpen, setClearOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const agentLabel = `@${agent.name}`;
  const setClearDialogOpen = (open: boolean): void => {
    setClearOpen(open);
    onDialogOpenChange(open);
  };
  const setRemoveDialogOpen = (open: boolean): void => {
    setRemoveOpen(open);
    onDialogOpenChange(open);
  };

  const row = conversationAgents.find((s) => s.agent_id === agent.id);
  // The same projection the presence line reads, so "which row serves this agent
  // here" is decided once for this whole card (#task:2123). This is the CONTROL
  // question, not the display one — "is there a session to stop" — and it reads
  // the answer instead of re-finding the row.
  const runtimeStatus = projectMemberRuntimeStatus({
    membership: "member",
    runtime: conversationRuntime,
    agentId: agent.id,
  });
  const stoppable = runtimeStatus.kind === "session" && runtimeStatus.status !== "idle";
  if (!row) return null;
  const viewerForPermissions =
    viewer && (isBackendUnreachable(viewer) || isUpdateRequired(viewer)) ? undefined : viewer;
  // Runtime controls (restart / stop / clear) stay creator-only, mirroring
  // the backend `canEditAgent` gate. Removing from the conversation is a
  // wider governance action — agent owner OR workspace owner/admin
  // (#task:957, plan A: no per-channel owner concept).
  const canManageRuntime = canEditAgentProfile(viewerForPermissions, agent);
  const canRemove = canRemoveAgentFromChannel(viewerForPermissions, agent, memberLists?.viewerRole);
  if (!canManageRuntime && !canRemove) return null;

  const pending = start.isPending || stop.isPending || clearSession.isPending;
  const restart = async (): Promise<void> => {
    if (pending) return;
    try {
      await stop.mutateAsync({ agentId: agent.id });
    } catch {
      // useStopAgent owns the visible toast; avoid starting when stop failed.
      return;
    }
    try {
      await start.mutateAsync(agent.id);
    } catch {
      // useStartAgent owns the visible toast; suppress the rejected click promise.
    }
  };
  const stopAgent = (): void => {
    if (pending) return;
    stop.mutate({ agentId: agent.id });
  };
  const clear = async (): Promise<void> => {
    try {
      await clearSession.mutateAsync(agent.id);
      setClearDialogOpen(false);
    } catch {
      // useClearAgentSession surfaces the error toast.
    }
  };
  const remove = async (): Promise<void> => {
    try {
      await removeFromChannel.mutateAsync(agent.id);
      setRemoveDialogOpen(false);
    } catch {
      // useRemoveAgentFromChannel surfaces the toast; keep the dialog
      // open so the user can retry or cancel.
    }
  };

  return (
    <>
      {/* v3 (#task:912 review round 7) + round 8 + round 9: top-right
          icon-only action group. No bottom-bar label buttons — the
          popover stays identity-led and visually light. All icons sit on
          a uniform `gap-0.5` grid (round 9 — the user flagged the prior
          destructive-spacer break against equal spacing; the destructive
          hover-red + error tint already carries the warning, the gap
          doesn't need to). The Restart icon also covers the crashed →
          restart path; round 8 collapsed the standalone RetryRow because
          the same Restart icon is now always available on every popover
          surface. #task:957: the trailing UserMinus removes the agent
          from THIS conversation; it is gated wider than the creator-only
          runtime trio (agent owner OR workspace owner/admin), so a
          non-creator workspace owner sees only this control. */}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {canManageRuntime ? (
          <>
            <button
              type="button"
              onClick={restart}
              disabled={pending}
              className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:opacity-50 disabled:hover:bg-transparent"
              title={t("agents.restartAgent", { agent: agentLabel })}
              aria-label={t("agents.restartAgent", { agent: agentLabel })}
            >
              <RefreshIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={stopAgent}
              disabled={pending || !stoppable}
              className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:opacity-50 disabled:hover:bg-transparent"
              title={t("agents.stopAgent", { agent: agentLabel })}
              aria-label={t("agents.stopAgent", { agent: agentLabel })}
            >
              <PowerIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setClearDialogOpen(true)}
              disabled={pending}
              className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-error/70 transition-colors hover:bg-error/10 hover:text-error disabled:opacity-50 disabled:hover:bg-transparent"
              title={t("agents.clearAgentSession", { agent: agentLabel })}
              aria-label={t("agents.clearAgentSession", { agent: agentLabel })}
            >
              <ClearIcon className="size-3.5" />
            </button>
          </>
        ) : null}
        {canRemove ? (
          <button
            type="button"
            onClick={() => setRemoveDialogOpen(true)}
            disabled={removeFromChannel.isPending}
            className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-error/70 transition-colors hover:bg-error/10 hover:text-error disabled:opacity-50 disabled:hover:bg-transparent"
            title={t("agents.removeFromChannel", { agent: agentLabel })}
            aria-label={t("agents.removeFromChannel", { agent: agentLabel })}
          >
            <RemoveMemberIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearDialogOpen}
        title={t("agents.clearSessionFor", { agent: agentLabel })}
        description={t("agents.aNewSessionBegins")}
        warningTitle
        confirmLabel={t("agents.clearSession")}
        pendingLabel={t("agents.clearing")}
        variant="destructive"
        pending={clearSession.isPending}
        onConfirm={clear}
      />
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveDialogOpen}
        title={t("agents.removeFromChannel", { agent: agentLabel })}
        description={t("agents.removeFromChannelDetail", { agent: agentLabel })}
        warningTitle
        confirmLabel={t("agents.remove")}
        pendingLabel={t("agents.removing")}
        variant="destructive"
        pending={removeFromChannel.isPending}
        onConfirm={remove}
      />
    </>
  );
}

function DirectAgentActions({
  agent,
  conversationId,
  onDialogOpenChange,
}: {
  agent: AgentDto;
  conversationId: string;
  onDialogOpenChange: (open: boolean) => void;
}): JSX.Element | null {
  const { data: viewer } = useViewerUser();
  const pair = useDirectPairs().find((pair) => pair.conversation_id === conversationId);
  const principal =
    viewer && (isBackendUnreachable(viewer) || isUpdateRequired(viewer)) ? undefined : viewer;
  if (!canControlDirectAgent(principal, agent, pair)) return null;
  return (
    <DirectAgentRuntimeActions
      key={`${conversationId}:${agent.id}`}
      agent={agent}
      conversationId={conversationId}
      onDialogOpenChange={onDialogOpenChange}
    />
  );
}

function DirectAgentRuntimeActions({
  agent,
  conversationId,
  onDialogOpenChange,
}: {
  agent: AgentDto;
  conversationId: string;
  onDialogOpenChange: (open: boolean) => void;
}): JSX.Element {
  const { data: runtime } = useAgentRuntimeState(agent.id);
  const availability = useAgentAvailability(agent.id);
  const start = useStartAgent(conversationId);
  const stop = useStopAgent(conversationId);
  const clearSession = useClearAgentSession(conversationId, agent.session_scope);
  const [clearOpen, setClearOpen] = useState(false);
  const state = directAgentControlState(runtime, availability);
  const pending = start.isPending || stop.isPending || clearSession.isPending;
  const disabled = pending || !state.ready;
  const action = state.startable ? t("agents.start") : t("agents.stop");
  const setClearDialogOpen = (open: boolean): void => {
    setClearOpen(open);
    onDialogOpenChange(open);
  };
  return (
    <>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => {
            if (disabled) return;
            if (state.startable) start.mutate(agent.id);
            else stop.mutate({ agentId: agent.id });
          }}
          disabled={disabled}
          className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:opacity-50 disabled:hover:bg-transparent"
          title={`${action} @${agent.name}`}
          aria-label={`${action} @${agent.name}`}
        >
          {state.startable ? <PlayIcon className="size-3.5" /> : <PowerIcon className="size-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => setClearDialogOpen(true)}
          disabled={disabled}
          className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-error/70 transition-colors hover:bg-error/10 hover:text-error disabled:opacity-50 disabled:hover:bg-transparent"
          title={t("agents.clearAgentSession", { agent: `@${agent.name}` })}
          aria-label={t("agents.clearAgentSession", { agent: `@${agent.name}` })}
        >
          <ClearIcon className="size-3.5" />
        </button>
      </div>
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearDialogOpen}
        title={t("agents.clearSessionFor", { agent: `@${agent.name}` })}
        description={t("agents.clearSessionDetail")}
        confirmLabel={t("agents.clearSession")}
        pendingLabel={t("agents.clearing")}
        variant="destructive"
        pending={pending}
        confirmDisabled={disabled}
        onConfirm={async () => {
          if (disabled) return;
          try {
            await clearSession.mutateAsync(agent.id);
            setClearDialogOpen(false);
          } catch {
            // useClearAgentSession surfaces the error toast.
          }
        }}
      />
    </>
  );
}
