import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { LinkIcon, PlusIcon } from "@/icons";
import type { AgentDto, MemberDto, UserDto, WorkspaceRole } from "@silverhand/shared";
import { ApiError } from "@/lib/api";
import { MemberCandidatePicker } from "../workspaces/member-candidate-picker";
import type { MemberCandidate, MemberCandidateGroup } from "../workspaces/member-search";
import { useWorkspaceMemberLists } from "../workspaces/hooks";
import { useConversationMembers } from "./use-conversation-members";
import { useAddConversationMember } from "./use-add-conversation-member";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useUsers } from "@/features/users/hooks";
import { canAddForeignConversationMembers } from "./conversation-permissions";
import { canManageChannelInvites } from "@/features/invites/invite-permissions";
import { InviteLinkDialog } from "@/features/invites/invite-link-dialog";
import { t, useLocale } from "@/lib/i18n";
import { useStreamCover } from "@/lib/stream-cover-scope";

export interface AddConversationMemberPopoverProps {
  workspaceId: string;
  conversationId: string;
}

/** Header popover presentation; the candidate search is also used inline in settings. */
interface AddConversationMemberPopoverOptions extends AddConversationMemberPopoverProps {
  trigger?: React.ReactNode;
  align?: "start" | "center" | "end";
  modal?: boolean;
  widthClass?: string;
}

/**
 * The conversation member picker, plus the trigger that opens it — by default
 * the `+` chip trailing the conversation-header member strip.
 *
 * The default trigger sits flush in the chip row with no resting fill — only a
 * subtle hover background — so it reads as a low-key affordance rather
 * than competing with the avatar chips beside it. A consumer may pass its own
 * `trigger`: the picker is the
 * part that must not be duplicated, because a second candidate list would mean
 * a second answer to "who may I add".
 *
 * Inside, the popover lists every eligible member that is NOT yet in this
 * conversation.
 *
 * Who may write this roster is TWO independent factors on the route
 * (#task:1683), and the surface mirrors them in the same order:
 *
 *  1. the FLOOR — membership of THIS conversation, target-independent. That
 *     is the caller's `gate.allowMutations`, so by the time this component
 *     renders the floor is already met; owning an agent is never a way into a
 *     channel you are not in.
 *  2. the TARGET — graded by kind, and for an agent by OWNERSHIP:
 *     - the viewer's OWN agents: any member of this conversation may add
 *       them, whether or not they are in the workspace yet (a non-member gets
 *       auto-enrolled, which is its creator's call anyway).
 *     - someone else's agent, and every human: workspace `admin` governance,
 *       so those two pools appear for admins/owners only. Governance is the
 *       ROSTER, not enrollment — a foreign agent that is not in the workspace
 *       yet is nobody's to bring but its creator's, which is why the admin
 *       agent pool is workspace members plus the viewer's own.
 *
 * Ownership is never re-derived here — it is the pool from
 * `useAgents({ scope: 'owned' })`, the backend's single authority for "mine".
 *
 * Agents join from ANY computer (#task:1600 — cross-computer membership; a
 * guest member's L2 seeds on its own computer), so no pool is ever filtered
 * by host. Members are first-class regardless of kind, so the row treats
 * them uniformly: avatar + display name + `@handle` on a single line, with
 * the avatar component picked by kind.
 *
 * Caller is responsible for the conversation-shaped guards (DM channel,
 * closed conversation, non-member viewer). The route enforces every guard
 * again as defense-in-depth, but narrowing the pools keeps the surface
 * intentional: no row here is one the server would refuse.
 */
export function AddConversationMemberPopover({
  workspaceId,
  conversationId,
  trigger,
  align = "end",
  modal = false,
  widthClass = "w-[260px]",
}: AddConversationMemberPopoverOptions): JSX.Element {
  const [open, setOpen] = useState(false);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const memberLists = useWorkspaceMemberLists(workspaceId);
  const canManageInvites = canManageChannelInvites(memberLists.data?.viewerRole ?? null);
  useStreamCover(open || inviteDialogOpen);

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen} modal={modal}>
        <Popover.Trigger asChild>
          {trigger ?? (
            <button
              type="button"
              aria-label={t("conversations.addMemberToThis")}
              title={t("conversations.addMember")}
              data-member-chip="add"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--control-radius) border-0 bg-transparent p-0 text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
            >
              <PlusIcon className="size-3.5" />
            </button>
          )}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align={align}
            sideOffset={6}
            collisionPadding={8}
            data-popover-frame="info"
            className={`${widthClass} z-(--z-dialog) rounded-md border border-border bg-bg-floating p-3 shadow-popover outline-none`}
          >
            <ConversationMemberSearch workspaceId={workspaceId} conversationId={conversationId} />
            {canManageInvites ? (
              <div className="mt-2.5 border-t border-border-subtle pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setInviteDialogOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-(--control-radius) px-2 py-1.5 text-left text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
                >
                  <LinkIcon className="size-3.5 shrink-0 text-text-muted" />
                  <span>{t("invites.channelTitle")}</span>
                </button>
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {canManageInvites ? (
        <InviteLinkDialog
          open={inviteDialogOpen}
          onOpenChange={setInviteDialogOpen}
          workspaceId={workspaceId}
          conversationId={conversationId}
        />
      ) : null}
    </>
  );
}

/**
 * Shared candidate pool + add-member mutation state used by both Web
 * `ConversationMemberSearch` and the native iOS wide ChannelHeader picker so
 * eligibility and error mapping remain a single source of truth.
 */
export function useAddConversationMemberPicker(workspaceId: string, conversationId: string) {
  const memberLists = useWorkspaceMemberLists(workspaceId);
  // The floor (membership of this conversation) is the caller's gate; what is
  // left here is the TARGET grading: `admin` opens the people roster and other
  // people's agents, ownership (`scope: 'owned'` — the backend's single
  // authority for "mine") opens the viewer's own agents (#task:1683).
  const viewerRole = memberLists.data?.viewerRole ?? null;
  const canAddOthers = canAddForeignConversationMembers(viewerRole);
  const humans = useUsers();
  const ownedAgents = useAgents({ scope: "owned" });
  const conversationMembers = useConversationMembers(conversationId);
  const addMember = useAddConversationMember(conversationId, workspaceId);

  const [error, setError] = useState<string | null>(null);

  const wsAgents: AgentDto[] = memberLists.data?.agents ?? [];
  const wsHumans: UserDto[] = memberLists.data?.humans ?? [];
  const pickableHumans = useMemo(() => {
    if (!canAddOthers) return [];
    const workspaceIds = new Set(wsHumans.map((u) => u.id));
    const externalHumans = (humans.data ?? []).filter((u) => !workspaceIds.has(u.id));
    return [...wsHumans, ...externalHumans];
  }, [canAddOthers, wsHumans, humans.data]);
  const pickableAgents = useMemo(
    () => computePickableAgents(wsAgents, ownedAgents.data ?? [], viewerRole),
    [wsAgents, ownedAgents.data, viewerRole],
  );

  // Set of `agent:<id>` / `human:<id>` for current conversation members. Used
  // to narrow the pools to "not yet in conversation".
  const inConversation = useMemo(() => {
    const set = new Set<string>();
    if (conversationMembers.status === "resolved") {
      for (const m of conversationMembers.members) set.add(memberKey(m));
    }
    return set;
  }, [conversationMembers]);

  // Candidate pool for the picker, grouped agents-then-humans and narrowed to
  // who is NOT yet in this conversation. Query narrowing is the picker's job,
  // not ours — a kind with no candidates drops out so its header never sits
  // above an empty list. Mirrors the workspace picker's AGENTS / HUMANS groups.
  const locale = useLocale();
  const groups = useMemo<MemberCandidateGroup[]>(
    () =>
      [
        {
          label: t("conversations.agents"),
          items: pickableAgents
            .filter((a) => !inConversation.has(`agent:${a.id}`))
            .map((a) => ({ kind: "agent" as const, agent: a })),
        },
        {
          label: t("conversations.humans"),
          items: pickableHumans
            .filter((u) => !inConversation.has(`human:${u.id}`))
            .map((u) => ({ kind: "human" as const, user: u })),
        },
      ].filter((g) => g.items.length > 0),
    [locale, pickableAgents, pickableHumans, inConversation],
  );

  const pickById = async (kind: "agent" | "human", id: string): Promise<void> => {
    setError(null);
    try {
      if (kind === "agent") {
        await addMember.mutateAsync({ kind: "agent", agent_id: id });
      } else {
        await addMember.mutateAsync({ kind: "human", user_id: id });
      }
      // Filter immediately picks up the new member via the
      // `useConversationMembers` invalidation; no manual close.
    } catch (err) {
      setError(formatError(err));
    }
  };

  const onPick = async (c: MemberCandidate): Promise<void> => {
    await pickById(c.kind, c.kind === "agent" ? c.agent.id : c.user.id);
  };

  const isLoading =
    !memberLists.data ||
    (canAddOthers && !humans.data) ||
    !ownedAgents.data ||
    conversationMembers.status === "loading";

  const emptyHint = canAddOthers
    ? t("conversations.everyoneIsAlreadyIn")
    : t("conversations.youHaveNoAgents");

  return {
    groups,
    isLoading,
    isPending: addMember.isPending,
    emptyHint,
    error,
    onPick,
    pickById,
  };
}

// Body splits out so React Query hooks only mount once Radix opens
// the popover (Content is not rendered while closed).
export function ConversationMemberSearch({
  workspaceId,
  conversationId,
  mode = "inline",
  autoFocus = true,
  onQueryChange,
}: AddConversationMemberPopoverProps & {
  mode?: "inline" | "floating";
  autoFocus?: boolean;
  onQueryChange?: (query: string) => void;
}): JSX.Element {
  const { groups, isLoading, isPending, emptyHint, error, onPick } = useAddConversationMemberPicker(
    workspaceId,
    conversationId,
  );

  return (
    <MemberCandidatePicker
      mode={mode}
      onQueryChange={onQueryChange}
      placeholder={onQueryChange ? t("conversations.searchMembersOrAdd") : undefined}
      groups={groups}
      onPick={(c) => void onPick(c)}
      rowsDisabled={isPending}
      autoFocus={autoFocus}
      ariaLabel={t("conversations.addMember")}
      loading={isLoading}
      emptyHint={emptyHint}
      footer={
        error ? (
          <div role="alert" className="text-xs text-error">
            {error}
          </div>
        ) : null
      }
    />
  );
}

// ── Helpers ──────────────────────────────────────────────────────

function memberKey(m: MemberDto): string {
  return m.kind === "agent" ? `agent:${m.agent_id}` : `human:${m.user_id}`;
}

/**
 * Map a backend error to a one-line user-facing message. Mirrors the
 * locked error code set Cindy committed in `d243460` so the renderer
 * never silently shows "HTTP 422".
 */
function formatError(err: unknown): string {
  if (err instanceof ApiError) {
    const code = parseCode(err.body);
    switch (code) {
      case "workspace_membership_required":
        // A backstop, not a live state: a human caller no longer reaches this
        // code on this route — a candidate outside the workspace is enrolled by
        // this very action (shiki's design, reaffirmed 2026-07-28), and a caller
        // without that authority is refused `agent_not_owned` earlier in
        // `addConversationMember`. It survives only for a non-human principal
        // (the CLI), so the line states the rule rather than prescribing the
        // manual step the product does for you.
        return t("conversations.onlyThePersonWho");
      case "agent_not_owned":
        // #task:1683 — the picker offers a plain member only their own agents,
        // so this is a backstop for a stale pool. Two targets land here and the
        // remedy differs, which is why `admin` is stated CONDITIONALLY (Cindy,
        // #task:1682 review): a workspace admin governs the roster, but NOT
        // enrollment — an agent that is not in this workspace yet is refused
        // `agent_not_owned` for an admin too (`conversation-member.ts` →
        // `addWorkspaceAgentMember`'s creator gate). Naming admin flatly would
        // send the user to someone who hits the same 403; the creator is the
        // one exit that holds in both cases, so it comes first.
        return t("conversations.youCanOnlyAdd");
      case "host_attach_pending":
        return t("conversations.itsComputerIsNot");
      case "candidate_not_found":
        return t("conversations.thisCandidateNoLonger");
      case "handle_ambiguous":
        return t("conversations.severalCandidatesShareThis");
      case "conversation_member_add_unsupported":
        // States the CAPABILITY, not a guess at which kind of conversation this
        // is (#task:2044): the same code covers a direct pair AND a fixed-roster
        // channel in an agent space, so naming either one would be wrong half
        // the time — and "DM" is exactly the word that stopped being unambiguous.
        return t("conversations.thisConversationsMembersAre");
      case "conversation_closed":
        return t("conversations.thisConversationIsClosed");
      default:
        break;
    }
    if (err.status === 403) return t("conversations.youDontHavePermission");
    if (err.status === 404) return t("conversations.thisConversationNoLonger");
    return t("conversations.addFailedStatus", { status: err.status });
  }
  return t("conversations.cantAddTheMember");
}

function parseCode(body: string): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

/**
 * Pickable agents for this conversation, graded by the target rather than by
 * the surface (#task:1683):
 *
 *  - any member of this conversation may add the agents they CREATED — in the
 *    workspace already or not, since a non-member gets auto-enrolled and that
 *    is the creator's call. So the whole `ownedAgents` pool is offered.
 *  - `admin`/`owner` additionally govern the roster, so every workspace agent
 *    is offered whoever created it (a pure roster action, nothing enrolled).
 *
 * A plain member is therefore NOT offered someone else's agent — the server
 * answers that with 403 `agent_not_owned`, so it would be a dead row.
 * Ownership is not re-derived here: it is expressed by the pool this receives,
 * from `useAgents({ scope: 'owned' })`.
 *
 * The membership FLOOR is deliberately absent from this signature — it is
 * target-independent and belongs to the call site (`gate.allowMutations`), and
 * folding it in here would let a role or an owned agent look like a way into a
 * channel the viewer is not in.
 *
 * #task:1600 — cross-computer membership: no pool is narrowed by the
 * workspace's storage computer (guest members are legal; their L2 seeds on
 * their own daemon), which is why this helper takes NO host argument.
 * Falsifier-tested in `add-conversation-member-popover.test.ts`.
 */
export function computePickableAgents(
  wsAgents: AgentDto[],
  ownedAgents: AgentDto[],
  viewerRole: WorkspaceRole | null,
): AgentDto[] {
  if (!canAddForeignConversationMembers(viewerRole)) return ownedAgents;
  const workspaceIds = new Set(wsAgents.map((a) => a.id));
  return [...wsAgents, ...ownedAgents.filter((a) => !workspaceIds.has(a.id))];
}
