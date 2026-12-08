import { useMemo } from "react";
import type { AgentDto, UserDto, WorkspaceRole } from "@silverhand/shared";
import { ApiError } from "@/lib/api";
import { parseApiErrorBody } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import { useAgents } from "@/features/agents/hooks/hooks";
import { nameFormatMessage } from "@/features/identity/use-name-availability";
import { useUsers } from "@/features/users/hooks";
import {
  useAddWorkspaceMember,
  useArchiveWorkspace,
  useDeleteWorkspace,
  useLeaveWorkspace,
  useRemoveWorkspaceHumanMember,
  useRemoveWorkspaceMember,
  useRenameWorkspace,
  useWorkspaceMemberLists,
  type WorkspaceHumanMember,
} from "./hooks";
import {
  canRemoveWorkspaceAgent,
  projectWorkspacePermissions,
  type WorkspacePermissions,
} from "./workspace-permissions";

const EMPTY_AGENTS: AgentDto[] = [];
const EMPTY_HUMANS: WorkspaceHumanMember[] = [];
const EMPTY_USERS: UserDto[] = [];

export const roleLabel = (): Record<WorkspaceRole, string> => ({
  owner: t("workspaces.owner"),
  admin: t("workspaces.admin"),
  member: t("workspaces.member"),
});

export function viewerRoleLabel(role: WorkspaceRole | null | undefined): string {
  return role ? roleLabel()[role] : t("workspaces.nonMember");
}

/**
 * Validates a workspace rename input using the shared `WorkspaceNameSchema`
 * verdict so Web and iOS native Project Settings enforce identical rules.
 */
export function validateWorkspaceRename(
  rawName: string,
  currentName: string | null,
):
  | { kind: "empty"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "unchanged" }
  | { kind: "valid"; trimmed: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { kind: "empty", message: t("workspaces.pleaseEnterAProject") };
  }
  const formatMessage = nameFormatMessage("workspace", trimmed);
  if (formatMessage) {
    return { kind: "invalid", message: formatMessage };
  }
  if (trimmed === currentName) {
    return { kind: "unchanged" };
  }
  return { kind: "valid", trimmed };
}

/** One-line user-facing message for workspace add-member errors. */
export function formatAddWorkspaceMemberError(err: unknown): string {
  if (err instanceof ApiError) {
    const { code, detail } = parseApiErrorBody(err.body);
    if (code === "agent_not_owned") {
      return t("workspaces.youCanOnlyAdd");
    }
    if (err.status === 403) return t("workspaces.youDoNotHave");
    if (err.status === 404) {
      if (detail === "user not found") return t("workspaces.thisUserDoesNot");
      if (detail === "agent not found") return t("workspaces.thisAgentDoesNot");
      return t("workspaces.thisProjectDoesNot");
    }
    if (err.status === 400) return t("workspaces.invalidParametersPleaseRefresh");
    return t("workspaces.addFailedStatus", { status: err.status });
  }
  return t("workspaces.failedToAddMember");
}

/** One-line user-facing message for agent-member remove errors. */
export function formatRemoveWorkspaceAgentError(err: unknown): string {
  if (err instanceof ApiError) {
    const { code } = parseApiErrorBody(err.body);
    if (code === "agent_not_owned") {
      return t("workspaces.youCanOnlyRemove");
    }
    if (err.kind === "backend_unreachable") return t("workspaces.removeFailedCannotReach");
    if (err.status === 403) return t("workspaces.youDoNotHave2");
    if (err.status === 404) return t("workspaces.thisMemberDoesNot");
    return t("workspaces.removeFailedStatus", { status: err.status });
  }
  return t("workspaces.failedToRemoveMember");
}

/** One-line user-facing message for human-member remove errors. */
export function formatRemoveWorkspaceHumanError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.kind === "backend_unreachable") return t("workspaces.removeFailedCannotReach");
    if (err.status === 403) return t("workspaces.youDoNotHave3");
    if (err.status === 400) return t("workspaces.cannotRemoveTheProject");
    if (err.status === 404) return t("workspaces.thisMemberDoesNot");
    return t("workspaces.removeFailedStatus", { status: err.status });
  }
  return t("workspaces.failedToRemoveMember");
}

/** Turn a role PATCH failure into an operator-facing message. */
export function describeRoleSaveError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.kind === "backend_unreachable") return t("workspaces.updateFailedCannotReach");
    if (err.status === 403) return t("workspaces.youDontHavePermission");
    if (err.status === 404) return t("workspaces.updateFailedMemberNo");
    if (err.status === 400) return t("workspaces.updateFailedThatRole");
    return t("workspaces.updateFailedStatus", { status: err.status });
  }
  return t("workspaces.updateFailed");
}

/** Turn an agent-capability PUT failure into an operator-facing message. */
export function describeCapabilitySaveError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.kind === "backend_unreachable") return t("workspaces.saveFailedCannotReach");
    if (err.status === 403) return t("workspaces.youDontHaveEdit");
    if (err.status === 400) return t("workspaces.saveFailedSubmittedAn");
    return t("workspaces.saveFailedStatus", { status: err.status });
  }
  return t("workspaces.saveFailed");
}

/**
 * Shared General-section lifecycle & rename model consumed by both Web
 * `WorkspaceSettingsDialog` and iOS `ProjectSettingsNativeSheet`.
 */
export function useWorkspaceGeneralModel({
  workspaceId,
  workspaceName,
  archivedAt,
  onOpenChange,
  onDeleted,
}: {
  workspaceId: string | null;
  workspaceName: string | null;
  archivedAt: number | null;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const membersQuery = useWorkspaceMemberLists(workspaceId);
  const renameWorkspace = useRenameWorkspace();
  const archiveWorkspace = useArchiveWorkspace();
  const deleteWorkspace = useDeleteWorkspace();
  const leaveWorkspace = useLeaveWorkspace();

  const viewerRole = membersQuery.data?.viewerRole ?? null;
  const permissions: WorkspacePermissions = projectWorkspacePermissions(viewerRole);
  const isArchived = archivedAt !== null;

  const rename = async (rawName: string): Promise<string | null> => {
    if (!workspaceId) return null;
    const verdict = validateWorkspaceRename(rawName, workspaceName);
    if (verdict.kind === "empty" || verdict.kind === "invalid") {
      return verdict.message;
    }
    if (verdict.kind === "unchanged") {
      return null;
    }
    try {
      await renameWorkspace.mutateAsync({ id: workspaceId, name: verdict.trimmed });
      return null;
    } catch (err) {
      return String(err);
    }
  };

  const toggleArchive = (): void => {
    if (!workspaceId || archiveWorkspace.isPending) return;
    archiveWorkspace.mutate(
      { id: workspaceId, archived: !isArchived },
      { onSuccess: () => onOpenChange(false) },
    );
  };

  const deleteProject = (): void => {
    if (!workspaceId || deleteWorkspace.isPending) return;
    deleteWorkspace.mutate(workspaceId, {
      onSuccess: () => {
        onOpenChange(false);
        onDeleted?.();
      },
    });
  };

  const leaveProject = (): void => {
    if (!workspaceId || leaveWorkspace.isPending) return;
    leaveWorkspace.mutate(workspaceId, {
      onSuccess: () => onOpenChange(false),
    });
  };

  return {
    membersQuery,
    viewerRole,
    permissions,
    isArchived,
    renamePending: renameWorkspace.isPending,
    archivePending: archiveWorkspace.isPending,
    deletePending: deleteWorkspace.isPending,
    leavePending: leaveWorkspace.isPending,
    rename,
    toggleArchive,
    deleteProject,
    leaveProject,
  };
}

/**
 * Shared workspace membership queries, candidate filtering, permissions, and
 * add/remove mutations consumed by both Web `WorkspaceMembersPanel` and iOS
 * `ProjectSettingsNativeSheet`.
 */
export function useWorkspaceMembersModel(workspaceId: string) {
  const membersQuery = useWorkspaceMemberLists(workspaceId);
  const ownedAgentsQuery = useAgents({ scope: "owned" });
  const usersQuery = useUsers();

  const addMember = useAddWorkspaceMember(workspaceId);
  const removeMember = useRemoveWorkspaceMember(workspaceId);
  const removeHumanMember = useRemoveWorkspaceHumanMember(workspaceId);

  const agentMembers = membersQuery.data?.agents ?? EMPTY_AGENTS;
  const humanMembers = membersQuery.data?.humans ?? EMPTY_HUMANS;
  const viewerRole = membersQuery.data?.viewerRole ?? null;
  const ownedAgents = ownedAgentsQuery.data ?? EMPTY_AGENTS;
  const allUsers = usersQuery.data ?? EMPTY_USERS;

  const permissions = projectWorkspacePermissions(viewerRole);

  const ownedAgentIds = useMemo(() => new Set(ownedAgents.map((a) => a.id)), [ownedAgents]);
  const agentMemberIds = useMemo(() => new Set(agentMembers.map((a) => a.id)), [agentMembers]);
  const humanMemberIds = useMemo(() => new Set(humanMembers.map((h) => h.id)), [humanMembers]);

  const availableAgents = useMemo(
    () => (permissions.canAddOwnAgents ? ownedAgents.filter((a) => !agentMemberIds.has(a.id)) : []),
    [permissions.canAddOwnAgents, ownedAgents, agentMemberIds],
  );
  const availableHumans = useMemo(
    () => (permissions.canAddHumans ? allUsers.filter((u) => !humanMemberIds.has(u.id)) : []),
    [permissions.canAddHumans, allUsers, humanMemberIds],
  );

  const canRemoveAgent = (agentId: string): boolean =>
    canRemoveWorkspaceAgent(viewerRole, ownedAgentIds, agentId);

  const add = async (
    payload: { kind: "agent"; agent_id: string } | { kind: "human"; user_id: string },
  ): Promise<string | null> => {
    try {
      await addMember.mutateAsync(payload);
      return null;
    } catch (err) {
      return formatAddWorkspaceMemberError(err);
    }
  };

  const removeAgent = async (agentId: string): Promise<string | null> => {
    try {
      await removeMember.mutateAsync(agentId);
      return null;
    } catch (err) {
      return formatRemoveWorkspaceAgentError(err);
    }
  };

  const removeHuman = async (userId: string): Promise<string | null> => {
    try {
      await removeHumanMember.mutateAsync(userId);
      return null;
    } catch (err) {
      return formatRemoveWorkspaceHumanError(err);
    }
  };

  return {
    membersQuery,
    agentMembers,
    humanMembers,
    viewerRole,
    permissions,
    availableAgents,
    availableHumans,
    canRemoveAgent,
    addPending: addMember.isPending,
    removeAgentPending: removeMember.isPending,
    removeHumanPending: removeHumanMember.isPending,
    add,
    removeAgent,
    removeHuman,
  };
}
