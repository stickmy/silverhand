import { useMemo } from "react";
import { AddMemberIcon, HashIcon, SettingsIcon } from "@/icons";
import type { AgentDto, DirectPairCounterpart, MemberDto } from "@silverhand/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { AddConversationMemberPopover } from "@/features/conversations/add-conversation-member-popover";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { useAgents } from "@/features/agents/hooks/hooks";
import {
  collectCounterpartAvatarSources,
  presentCounterpart,
} from "@/features/direct-pairs/counterpart-presentation";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { useUsersById } from "@/features/users/hooks";
import {
  messageStreamTrackClass,
  useMessageLayoutMode,
} from "@/features/messages/hooks/use-message-layout-mode";
import { cn } from "@/lib/cn";
import { t, useLocale } from "@/lib/i18n";

const MAX_INTRO_MEMBER_CHIPS = 6;

export interface ChannelIntroProps {
  conversationId: string;
  title: string;
  hasChannelNamespace: boolean;
  workspaceName: string | null;
  counterpart?: DirectPairCounterpart;
  hasMessages: boolean;
  /** Non-null when the current viewer can add members to this open-roster channel. */
  addMemberWorkspaceId: string | null;
  canOpenSettings: boolean;
  onOpenSettings?: () => void;
  /** Only read roster when member effects are allowed (not for non-member preview / DM). */
  allowMemberRead: boolean;
  agentAvatarUrls: Map<string, string | null>;
}

/**
 * Slack-style beginning-of-conversation hero anchored at the top of the message
 * stream (and resting cleanly above the composer when empty).
 *
 * - For workspace channels: surfaces `#title`, contextual copy, member chips,
 *   and direct in-place CTAs (`Add members / Agent`, `Channel settings`). Once
 *   messages exist, collapses empty-only tips and stays as a calm scroll-top
 *   header.
 * - For direct messages: renders a quiet counterpart avatar + beginning line.
 */
export function ChannelIntro({
  conversationId,
  title,
  hasChannelNamespace,
  workspaceName,
  counterpart,
  hasMessages,
  addMemberWorkspaceId,
  canOpenSettings,
  onOpenSettings,
  allowMemberRead,
  agentAvatarUrls,
}: ChannelIntroProps): JSX.Element {
  useLocale();

  if (!hasChannelNamespace) {
    return (
      <DirectMessageBeginning
        title={title}
        counterpart={counterpart}
        hasMessages={hasMessages}
        agentAvatarUrls={agentAvatarUrls}
      />
    );
  }

  return (
    <WorkspaceChannelBeginning
      conversationId={conversationId}
      title={title}
      workspaceName={workspaceName}
      hasMessages={hasMessages}
      addMemberWorkspaceId={addMemberWorkspaceId}
      canOpenSettings={canOpenSettings}
      onOpenSettings={onOpenSettings}
      allowMemberRead={allowMemberRead}
      agentAvatarUrls={agentAvatarUrls}
    />
  );
}

function WorkspaceChannelBeginning({
  conversationId,
  title,
  workspaceName,
  hasMessages,
  addMemberWorkspaceId,
  canOpenSettings,
  onOpenSettings,
  allowMemberRead,
  agentAvatarUrls,
}: Omit<ChannelIntroProps, "hasChannelNamespace" | "counterpart">): JSX.Element {
  const membersResult = useConversationMembers(allowMemberRead ? conversationId : null);
  const { data: agents } = useAgents();
  const { data: viewer } = useViewerUser();
  const viewerUserId =
    viewer &&
    !isRegistrationRequired(viewer) &&
    !isBackendUnreachable(viewer) &&
    !isUpdateRequired(viewer)
      ? viewer.id
      : null;

  const agentById = useMemo(() => {
    const map = new Map<string, AgentDto>();
    for (const a of agents ?? []) map.set(a.id, a);
    return map;
  }, [agents]);

  const otherMembers = useMemo<MemberDto[]>(() => {
    if (membersResult.status !== "resolved") return [];
    return membersResult.members.filter((m) => !(m.kind === "human" && m.user_id === viewerUserId));
  }, [membersResult, viewerUserId]);

  const humanMemberIds = useMemo(
    () => otherMembers.filter((m) => m.kind === "human").map((m) => m.user_id),
    [otherMembers],
  );
  const usersById = useUsersById();
  const humanUsers = useMemo(
    () =>
      humanMemberIds
        .map((id) => usersById.get(id))
        .filter((u): u is NonNullable<typeof u> => u !== undefined),
    [humanMemberIds, usersById],
  );
  const userAvatarUrls = useUserAvatarObjectUrls(humanUsers);

  const membersSettled = !allowMemberRead || membersResult.status === "resolved";
  const isSolo = membersSettled && allowMemberRead && otherMembers.length === 0;
  const hasAgents = otherMembers.some((m) => m.kind === "agent");
  const visibleMembers = otherMembers.slice(0, MAX_INTRO_MEMBER_CHIPS);
  const hiddenCount = Math.max(0, otherMembers.length - visibleMembers.length);

  const streamTrack = messageStreamTrackClass(useMessageLayoutMode());
  const description =
    isSolo && !hasMessages
      ? t("onboarding.channelIntro.beginningSolo", { title })
      : workspaceName
        ? t("onboarding.channelIntro.beginningChannelInProject", {
            title,
            project: workspaceName,
          })
        : t("onboarding.channelIntro.beginningChannel", { title });

  return (
    <section
      data-channel-intro
      data-has-messages={hasMessages ? "true" : "false"}
      className={cn(
        streamTrack,
        "px-(--message-list-gutter) pt-(--space-surface)",
        hasMessages
          ? "mb-(--space-surface) border-b border-border-subtle pb-(--space-surface)"
          : "pb-(--space-section)",
      )}
    >
      <div
        data-sticker
        data-sticker-size="lg"
        data-sticker-tone="channel"
        className="mb-(--space-group) inline-flex size-11 items-center justify-center rounded-(--card-radius) bg-(--chip-bg) text-text-primary"
      >
        <HashIcon className="size-5.5" aria-hidden />
      </div>

      <h2 className="font-serif text-[22px] leading-snug font-bold tracking-tight text-text-primary">
        {title}
      </h2>

      <p className="mt-(--space-tight) max-w-145 text-[13.5px] leading-relaxed text-text-muted">
        {description}
      </p>

      {!hasMessages && visibleMembers.length > 0 ? (
        <div className="mt-(--space-group) flex flex-wrap items-center gap-1.5">
          {visibleMembers.map((member) => {
            if (member.kind === "agent") {
              const agent = agentById.get(member.agent_id);
              const label = member.display_name || member.name;
              return (
                <span
                  key={`agent:${member.agent_id}`}
                  className="inline-flex items-center gap-1.5 rounded-(--pill-radius) bg-(--chip-bg) py-0.5 pr-2.5 pl-1 text-xs text-text-muted"
                >
                  <AgentAvatar
                    runtime={agent?.runtime ?? member.runtime}
                    size={AVATAR_PX.xs}
                    avatarObjectUrl={agentAvatarUrls.get(member.agent_id)}
                    alt={label}
                  />
                  <span className="max-w-32 truncate font-medium text-text-primary">{label}</span>
                  <span className="text-[10px] text-text-muted">
                    {t("onboarding.channelIntro.agentTag")}
                  </span>
                </span>
              );
            }
            const user = usersById.get(member.user_id);
            const label = user?.display_name || member.display_name || member.name;
            return (
              <span
                key={`human:${member.user_id}`}
                className="inline-flex items-center gap-1.5 rounded-(--pill-radius) bg-(--chip-bg) py-0.5 pr-2.5 pl-1 text-xs text-text-muted"
              >
                <UserAvatar
                  size={AVATAR_PX.xs}
                  avatarObjectUrl={userAvatarUrls.get(member.user_id)}
                  alt={label}
                />
                <span className="max-w-32 truncate font-medium text-text-primary">{label}</span>
              </span>
            );
          })}
          {hiddenCount > 0 ? (
            <span className="inline-flex items-center rounded-(--pill-radius) bg-(--chip-bg) px-2 py-0.5 text-[11px] text-text-muted">
              {t("onboarding.channelIntro.moreMembers", { count: hiddenCount })}
            </span>
          ) : null}
        </div>
      ) : null}

      {addMemberWorkspaceId !== null || (canOpenSettings && onOpenSettings) ? (
        <div className="mt-(--space-surface) flex flex-wrap items-center gap-(--space-item)">
          {addMemberWorkspaceId !== null ? (
            <AddConversationMemberPopover
              workspaceId={addMemberWorkspaceId}
              conversationId={conversationId}
              align="start"
              trigger={
                <Button
                  type="button"
                  size="sm"
                  variant={isSolo && !hasMessages ? "primary" : "neutral"}
                >
                  <AddMemberIcon className="size-3.5" aria-hidden />
                  <span>
                    {isSolo && !hasMessages
                      ? t("onboarding.channelIntro.addMembersPrimary")
                      : t("onboarding.channelIntro.addMembers")}
                  </span>
                </Button>
              }
            />
          ) : null}
          {canOpenSettings && onOpenSettings ? (
            <Button type="button" size="sm" variant="neutral" onClick={onOpenSettings}>
              <SettingsIcon className="size-3.5" aria-hidden />
              <span>{t("onboarding.channelIntro.channelSettings")}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {!hasMessages && hasAgents ? (
        <p className="mt-(--space-group) flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          <span>{t("onboarding.channelIntro.tipPrefix")}</span>
          <kbd className="rounded-(--chip-radius) border border-border-subtle bg-(--chip-bg) px-1.5 py-0.5 font-mono text-[11px] text-text-secondary">
            @
          </kbd>
          <span>{t("onboarding.channelIntro.tipSuffix")}</span>
        </p>
      ) : null}
    </section>
  );
}

export function DirectMessageBeginning({
  title,
  counterpart,
  hasMessages,
  agentAvatarUrls,
}: {
  title: string;
  counterpart?: DirectPairCounterpart;
  hasMessages: boolean;
  agentAvatarUrls?: Map<string, string | null>;
}): JSX.Element {
  useLocale();
  const streamTrack = messageStreamTrackClass(useMessageLayoutMode());
  const sources = useMemo(
    () => collectCounterpartAvatarSources(counterpart ? [{ counterpart }] : []),
    [counterpart],
  );
  const localAgentAvatars = useAgentAvatarObjectUrls(agentAvatarUrls ? [] : sources.agents);
  const userAvatars = useUserAvatarObjectUrls(sources.users);
  const resolvedAgentAvatars = agentAvatarUrls ?? localAgentAvatars;

  const presented = counterpart ? presentCounterpart(counterpart) : null;
  const handle = counterpart && counterpart.status === "active" ? counterpart.name : null;

  return (
    <section
      data-channel-intro="dm"
      data-has-messages={hasMessages ? "true" : "false"}
      className={cn(
        streamTrack,
        "px-(--message-list-gutter) pt-(--space-surface)",
        hasMessages
          ? "mb-(--space-surface) border-b border-border-subtle pb-(--space-surface)"
          : "pb-(--space-section)",
      )}
    >
      {counterpart?.status === "active" && counterpart.kind === "agent" ? (
        <div className="mb-(--space-group)">
          <AgentAvatar
            runtime={counterpart.runtime}
            size={AVATAR_PX["2xl"]}
            avatarObjectUrl={resolvedAgentAvatars.get(counterpart.id)}
            alt={presented?.label ?? title}
          />
        </div>
      ) : counterpart?.status === "active" && counterpart.kind === "human" ? (
        <div className="mb-(--space-group)">
          <UserAvatar
            size={AVATAR_PX["2xl"]}
            avatarObjectUrl={userAvatars.get(counterpart.id)}
            alt={presented?.label ?? title}
          />
        </div>
      ) : null}

      <h2 className="font-serif text-[22px] leading-snug font-bold tracking-tight text-text-primary">
        {title}
      </h2>

      <p className="mt-(--space-tight) max-w-145 text-[13.5px] leading-relaxed text-text-muted">
        {handle
          ? t("onboarding.channelIntro.dmBeginning", { handle })
          : t("onboarding.channelIntro.dmBeginningUnnamed")}
      </p>
    </section>
  );
}
