import type { ArtifactActor } from "@silverhand/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { UserAvatar } from "@/components/user-avatar";
import { AgentInfoPopover } from "@/features/agents/components/agent-info-popover";
import { HumanInfoPopover } from "@/features/profile/human-info-popover";
import { usePersonDirectory } from "@/features/tasks/components/person-avatar";
import { useUsersById } from "@/features/users/hooks";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";

/**
 * Compact header avatar strip showing every member (human + agent) currently
 * following an artifact. Mirrors the channel header's `MemberStrip` chips and
 * hover cards while staying compact enough for both `ArtifactSidePanel` and
 * `ChannelArtifactTab`.
 */
export function ArtifactFollowersStrip({
  followers,
  conversationId,
  maxVisible = 4,
}: {
  followers?: readonly ArtifactActor[];
  conversationId: string;
  maxVisible?: number;
}): JSX.Element | null {
  const nav = useNav();
  const { agentsById, agentAvatarUrls, userAvatarUrls } = usePersonDirectory();
  const usersById = useUsersById();

  const list = followers ?? [];
  if (list.length === 0) return null;

  const visible = list.slice(0, maxVisible);
  const overflow = list.slice(maxVisible);

  return (
    <div
      data-artifact-followers
      data-follower-count={list.length}
      aria-label={t("conversationShell.artifactFollowers")}
      className="flex shrink-0 items-center gap-1"
    >
      {visible.map((follower) => {
        if (follower.kind === "agent") {
          const agent = agentsById.get(follower.id);
          const avatarUrl = agentAvatarUrls.get(follower.id) ?? null;
          if (agent) {
            return (
              <AgentInfoPopover
                key={`agent:${follower.id}`}
                agent={agent}
                conversationId={conversationId}
                trigger="hover"
                side="bottom"
                align="end"
                avatarObjectUrl={avatarUrl}
              >
                <button
                  type="button"
                  onClick={() => nav.openAgentPanel(agent.id)}
                  aria-label={`@${agent.name}`}
                  title={agent.display_name || agent.name}
                  data-member-chip="agent"
                  data-member-id={agent.id}
                  className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-(--avatar-radius) border border-border-subtle bg-bg-floating p-0 transition-transform hover:scale-105 focus-outline"
                >
                  <AgentAvatar
                    runtime={agent.runtime}
                    size={AVATAR_PX.sm}
                    avatarObjectUrl={avatarUrl}
                    alt={agent.display_name || agent.name}
                  />
                </button>
              </AgentInfoPopover>
            );
          }
          return (
            <span
              key={`agent:${follower.id}`}
              title={follower.name}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--avatar-radius) border border-border-subtle bg-bg-floating text-(length:--text-badge) font-medium text-text-secondary"
            >
              {follower.name.slice(0, 1).toUpperCase()}
            </span>
          );
        }

        const user = usersById.get(follower.id);
        const avatarUrl = userAvatarUrls.get(follower.id) ?? null;
        const humanTarget = {
          name: user?.name ?? follower.name,
          display_name: user?.display_name ?? follower.name,
        };
        return (
          <HumanInfoPopover
            key={`user:${follower.id}`}
            human={humanTarget}
            userId={follower.id}
            trigger="hover"
            side="bottom"
            align="end"
            avatarObjectUrl={avatarUrl}
          >
            <button
              type="button"
              onClick={() => nav.openHumanPanel(follower.id)}
              aria-label={`@${humanTarget.name}`}
              title={humanTarget.display_name || humanTarget.name}
              data-member-chip="human"
              data-member-id={follower.id}
              data-avatar-ground
              className="relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-(--avatar-radius) border border-border-subtle p-0 transition-transform hover:scale-105 focus-outline"
            >
              <UserAvatar
                size={AVATAR_PX.sm}
                avatarObjectUrl={avatarUrl}
                alt={humanTarget.display_name || humanTarget.name}
              />
            </button>
          </HumanInfoPopover>
        );
      })}

      {overflow.length > 0 ? (
        <span
          data-member-chip="overflow"
          data-avatar-ground
          aria-label={t("conversationShell.artifactMoreFollowers", { count: overflow.length })}
          title={overflow.map((f) => f.name).join(", ")}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--avatar-radius) border border-border-subtle text-(length:--text-badge) font-semibold text-text-muted"
        >
          +{overflow.length}
        </span>
      ) : null}
    </div>
  );
}
