import { useEffect, useMemo, type MutableRefObject } from "react";
import type { ChannelHeaderMember, ChannelHeaderMemberPickerState } from "@silverhand/client";
import type { AgentDto, ConversationAgentRuntimeDto } from "@silverhand/shared";
import { useAgents } from "@/features/agents/hooks/hooks";
import { projectMemberRuntimeStatus } from "@/features/agents/model/member-runtime-status";
import { projectPresence } from "@/features/agents/model/presence-projection";
import { useAddConversationMemberPicker } from "@/features/conversations/add-conversation-member-popover";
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
import { candidateDisplayName, candidateHandle } from "@/features/workspaces/member-search";
import { t, useLocale } from "@/lib/i18n";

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

/**
 * Mounted only while the native wide ChannelHeader `+` add-member popover is
 * open so member-candidate queries stay cold while closed.
 */
export function NativeAddMemberPickerSync({
  workspaceId,
  conversationId,
  pickRef,
  onState,
}: {
  workspaceId: string;
  conversationId: string;
  pickRef: MutableRefObject<((kind: "agent" | "human", id: string) => Promise<void>) | null>;
  onState: (next: ChannelHeaderMemberPickerState | undefined) => void;
}): null {
  const locale = useLocale();
  const { groups, isLoading, isPending, emptyHint, error, pickById } =
    useAddConversationMemberPicker(workspaceId, conversationId);

  pickRef.current = pickById;

  const pickerState = useMemo<ChannelHeaderMemberPickerState>(() => {
    void locale;
    return {
      title: t("conversations.addMember"),
      searchPlaceholder: t("workspaces.searchByNameOr"),
      noMatchesLabel: t("workspaces.noMatches"),
      loading: isLoading,
      busy: isPending,
      emptyHint,
      ...(error ? { error } : {}),
      groups: groups.map((group) => ({
        label: group.label,
        items: group.items.map((candidate) => {
          const label = candidateDisplayName(candidate);
          const handle = candidateHandle(candidate);
          const avatar =
            candidate.kind === "agent" ? candidate.agent.avatar_url : candidate.user.avatar_url;
          return {
            id: candidate.kind === "agent" ? candidate.agent.id : candidate.user.id,
            kind: candidate.kind,
            label,
            handle,
            ...(avatar ? { avatar } : {}),
            initial: channelInitial(label),
          };
        }),
      })),
    };
  }, [locale, groups, isLoading, isPending, emptyHint, error]);

  useEffect(() => {
    onState(pickerState);
  }, [onState, pickerState]);

  useEffect(() => {
    return () => {
      pickRef.current = null;
      onState(undefined);
    };
  }, [onState, pickRef]);

  return null;
}
