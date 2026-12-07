import { useMemo } from "react";
import type { ChannelHeaderMember } from "@silverhand/client";
import type { AgentDto, ConversationAgentRuntimeDto } from "@silverhand/shared";
import { useAgents } from "@/features/agents/hooks/hooks";
import { projectMemberRuntimeStatus } from "@/features/agents/model/member-runtime-status";
import { projectPresence } from "@/features/agents/model/presence-projection";
import { channelInitial } from "@/features/conversations/components/channel-avatar";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useUsersById } from "@/features/users/hooks";
import { presenceDotStatus, usePresenceById } from "@/features/users/presence";

export {
  NativeChannelHeader,
  type NativeChannelHeaderProps,
} from "@/components/layout/native-channel-header";

const NATIVE_MEMBER_CAP = 6;
const EMPTY_AGENTS: readonly AgentDto[] = [];

const PRESENCE_COLOR_BY_TONE: Record<string, string> = {
  online: "#22c55e",
  active: "#22c55e",
  busy: "#f59e0b",
  working: "#3b82f6",
  idle: "#9ca3af",
  offline: "#9ca3af",
  error: "#ef4444",
};

/**
 * Projects conversation members for the native wide header strip using the same
 * viewer-exclusion and presence/runtime rules as Web `MemberStrip`.
 */
export function useNativeHeaderMembers(input: {
  enabled: boolean;
  channelId: string;
  agentRuntime: readonly ConversationAgentRuntimeDto[] | undefined;
}): { members: ChannelHeaderMember[]; overflowCount: number } {
  const membersResult = useConversationMembers(input.enabled ? input.channelId : null);
  const { data: agents = EMPTY_AGENTS } = useAgents();
  const usersById = useUsersById();
  const { data: viewer } = useViewerUser();
  const presenceById = usePresenceById();

  const viewerUserId =
    viewer &&
    !isRegistrationRequired(viewer) &&
    !isBackendUnreachable(viewer) &&
    !isUpdateRequired(viewer)
      ? viewer.id
      : null;

  const agentById = useMemo(() => {
    const map = new Map<string, AgentDto>();
    for (const agent of agents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [agents]);

  return useMemo(() => {
    if (!input.enabled || membersResult.status !== "resolved") {
      return { members: [], overflowCount: 0 };
    }
    const visible = membersResult.members.filter(
      (member) => member.kind !== "human" || member.user_id !== viewerUserId,
    );
    const projected: ChannelHeaderMember[] = [];
    for (const member of visible) {
      if (member.kind === "agent") {
        const agent = agentById.get(member.agent_id);
        if (!agent) {
          continue;
        }
        const label = agent.display_name || agent.name;
        const presence = projectPresence({
          scope: "conversation",
          runtime: projectMemberRuntimeStatus({
            membership: "member",
            runtime: input.agentRuntime,
            agentId: member.agent_id,
          }),
        });
        projected.push({
          id: agent.id,
          kind: "agent",
          label,
          ...(agent.avatar_url ? { avatar: agent.avatar_url } : {}),
          initial: channelInitial(label),
          ...(presence ? { statusColor: PRESENCE_COLOR_BY_TONE[presence.tone] ?? "#9ca3af" } : {}),
        });
      } else {
        const user = usersById.get(member.user_id);
        const label = member.display_name || user?.display_name || member.name || user?.name || "";
        const avatar = member.avatar_url ?? user?.avatar_url ?? null;
        const dotStatus = presenceDotStatus(presenceById.get(member.user_id)?.presence);
        projected.push({
          id: member.user_id,
          kind: "human",
          label,
          ...(avatar ? { avatar } : {}),
          initial: channelInitial(label),
          ...(dotStatus ? { statusColor: PRESENCE_COLOR_BY_TONE[dotStatus] } : {}),
        });
      }
    }
    const inline = projected.slice(0, NATIVE_MEMBER_CAP);
    const overflowCount = Math.max(0, projected.length - NATIVE_MEMBER_CAP);
    return { members: inline, overflowCount };
  }, [
    input.enabled,
    membersResult,
    viewerUserId,
    agentById,
    input.agentRuntime,
    usersById,
    presenceById,
  ]);
}
