import { WorkspaceMembersSkeleton } from "./workspace-members-skeleton";
import { useMemo, useState, type ReactNode } from "react";
import { RemoveMemberIcon } from "@/icons";
import type { AgentDto } from "@silverhand/shared";
import { useNav } from "@/router";
import { AgentAvatar } from "@/components/agent-avatar";
import { UserAvatar } from "@/components/user-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { MemberCandidatePicker } from "./member-candidate-picker";
import type { MemberCandidate, MemberCandidateGroup } from "./member-search";
import type { WorkspaceHumanMember } from "./hooks";
import { useWorkspaceMembersModel } from "./workspace-settings-model";
import { canRemoveWorkspaceHumanMember } from "./workspace-permissions";
import { canManageWorkspaceInvites } from "@/features/invites/invite-permissions";
import { InviteLinkManager } from "@/features/invites/invite-link-manager";
import { t, useLocale } from "@/lib/i18n";

type Candidate = MemberCandidate;

type Member = { kind: "agent"; agent: AgentDto } | { kind: "human"; user: WorkspaceHumanMember };

/** Membership controls retain per-kind, per-verb governance from the workspace roster. */
export function WorkspaceMembersPanel({
  workspaceId,
  onNavigate,
}: {
  workspaceId: string;
  /** Called right before navigating to a member's page — lets the host (e.g. the
   *  settings modal) dismiss itself so the destination isn't opened behind it. */
  onNavigate?: () => void;
}): JSX.Element {
  const nav = useNav();
  const model = useWorkspaceMembersModel(workspaceId);
  const membersLoading = model.membersQuery.isLoading;
  const { agentMembers, humanMembers, availableAgents, availableHumans, canRemoveAgent } = model;
  const { canAddAny, canAddHumans } = model.permissions;
  const canManageInvites = canManageWorkspaceInvites(model.membersQuery.data?.viewerRole ?? null);
  const agentAvatarUrls = useAgentAvatarObjectUrls(agentMembers);
  const humanAvatarUrls = useUserAvatarObjectUrls(humanMembers);
  const [error, setError] = useState<string | null>(null);

  const locale = useLocale();
  const candidateGroups = useMemo<MemberCandidateGroup[]>(() => {
    void locale;
    const agentItems: Candidate[] = availableAgents.map((agent) => ({
      kind: "agent" as const,
      agent,
    }));
    const humanItems: Candidate[] = availableHumans.map((user) => ({
      kind: "human" as const,
      user,
    }));
    return [
      { label: t("workspaces.agents"), items: agentItems },
      { label: t("workspaces.humans"), items: humanItems },
    ];
  }, [locale, availableAgents, availableHumans]);

  // Flat member list (everyone currently enrolled). Agents first, then
  // humans — same ordering contract as the picker, without its labels.
  const members = useMemo<Member[]>(() => {
    const list: Member[] = [];
    for (const a of agentMembers) list.push({ kind: "agent", agent: a });
    for (const u of humanMembers) list.push({ kind: "human", user: u });
    return list;
  }, [agentMembers, humanMembers]);

  const onPick = async (candidate: Candidate): Promise<void> => {
    setError(null);
    const nextError = await model.add(
      candidate.kind === "agent"
        ? { kind: "agent", agent_id: candidate.agent.id }
        : { kind: "human", user_id: candidate.user.id },
    );
    if (nextError) {
      setError(nextError);
    }
  };

  const handleRemove = async (agentId: string): Promise<void> => {
    setError(null);
    const nextError = await model.removeAgent(agentId);
    if (nextError) {
      setError(nextError);
    }
  };

  const handleRemoveHuman = async (userId: string): Promise<void> => {
    setError(null);
    const nextError = await model.removeHuman(userId);
    if (nextError) {
      setError(nextError);
    }
  };

  // Navigate to a member's page. Dismiss the host (settings modal) first so the
  // destination doesn't open behind it. Bare-click only: the remove button
  // stops propagation so its click never reaches the row.
  const handleOpenMember = (m: Member): void => {
    onNavigate?.();
    if (m.kind === "agent") {
      nav.toMembers(m.agent.id);
    } else {
      nav.toMembersUser(m.user.user_id);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Add-member picker — only when the viewer can add at least one kind.
       * Picking a row fires the mutation immediately and clears the query,
       * so enrolling several members in a row is type-Enter-type-Enter.
       * A plain member can only add their own agents, so both the label and
       * the empty hint say agents rather than members. */}
      {canAddAny ? (
        <MemberCandidatePicker
          mode="floating"
          groups={candidateGroups}
          onPick={(c) => void onPick(c)}
          disabled={model.addPending}
          ariaLabel={canAddHumans ? t("workspaces.addMember") : t("workspaces.addAgent")}
          emptyHint={
            canAddHumans ? t("workspaces.everyoneIsAlreadyIn") : t("workspaces.youHaveNoAgents")
          }
        />
      ) : null}

      {canManageInvites ? (
        <InviteLinkManager workspaceId={workspaceId} headerVariant="compact" />
      ) : null}

      <Section title={`MEMBERS ${members.length}`}>
        {membersLoading ? (
          <WorkspaceMembersSkeleton />
        ) : members.length === 0 ? (
          <Hint>{t("workspaces.noMembersYet")}</Hint>
        ) : (
          <ul className="flex flex-col gap-1">
            {members.map((m) => {
              const id = m.kind === "agent" ? m.agent.id : m.user.id;
              const handle = m.kind === "agent" ? m.agent.name : m.user.name;
              const displayName =
                m.kind === "agent"
                  ? m.agent.display_name || m.agent.name
                  : m.user.display_name || m.user.name;
              return (
                <li
                  key={`${m.kind}:${id}`}
                  data-member-row
                  role="button"
                  tabIndex={0}
                  onClick={() => handleOpenMember(m)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleOpenMember(m);
                    }
                  }}
                  title={t("workspaces.openNamed", { name: displayName })}
                  className="flex h-8 cursor-pointer items-center gap-2 rounded-(--chip-radius) border-(length:--control-border-width) border-border-subtle bg-bg-base px-2 text-left transition-colors hover:border-text-primary focus-visible:border-text-primary focus-visible:outline-none"
                >
                  {m.kind === "agent" ? (
                    <AgentAvatar
                      runtime={m.agent.runtime}
                      size={AVATAR_PX.sm}
                      avatarObjectUrl={agentAvatarUrls.get(m.agent.id) ?? null}
                      alt={displayName}
                    />
                  ) : (
                    <UserAvatar
                      size={AVATAR_PX.sm}
                      avatarObjectUrl={humanAvatarUrls.get(m.user.id) ?? null}
                      alt={displayName}
                    />
                  )}
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                    <span className="truncate text-sm font-medium text-text-primary">
                      {displayName}
                    </span>
                    <span className="truncate font-mono text-(length:--text-meta) text-text-muted">
                      @{handle}
                    </span>
                  </span>
                  {/* Agent remove (DELETE …/members/:agentId): admin+ for the
                   * whole roster, and any member for an agent they created —
                   * the symmetric half of enrolling it (#task:1683). */}
                  {m.kind === "agent" && canRemoveAgent(m.agent.id) ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemove(m.agent.id);
                      }}
                      disabled={model.removeAgentPending}
                      aria-label={t("workspaces.remove")}
                      title={t("workspaces.removeMember")}
                      className="ml-auto flex size-6 items-center justify-center rounded-(--chip-radius) text-text-muted hover:text-error disabled:opacity-60"
                    >
                      <RemoveMemberIcon className="size-3.5" />
                    </button>
                  ) : null}
                  {/* Human remove is owner-only (DELETE …/members/users/:userId).
                   * The owner row never renders it — UI mirror of the backend
                   * `owner_removal_unsupported`, so removing an owner can't even
                   * be attempted. */}
                  {m.kind === "human" &&
                  canRemoveWorkspaceHumanMember(model.viewerRole, m.user.role) ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveHuman(m.user.user_id);
                      }}
                      disabled={model.removeHumanPending}
                      aria-label={t("workspaces.remove")}
                      title={t("workspaces.removeMember")}
                      className="ml-auto flex size-6 items-center justify-center rounded-(--chip-radius) text-text-muted hover:text-error disabled:opacity-60"
                    >
                      <RemoveMemberIcon className="size-3.5" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {error ? <div className="text-xs text-error">{error}</div> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="text-(length:--text-badge) font-medium uppercase tracking-wider text-text-muted">
        {title}
      </div>
      {children}
    </section>
  );
}

function Hint({ children }: { children: ReactNode }): JSX.Element {
  return <div className="px-1 text-xs italic text-text-muted">{children}</div>;
}
