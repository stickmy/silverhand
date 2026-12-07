import { useEffect, useMemo, useState, type JSX } from "react";
import type {
  ProjectSettingsAddCandidate,
  ProjectSettingsEvent,
  ProjectSettingsMemberRow,
  ProjectSettingsSheetCapability,
  ProjectSettingsState,
} from "@silverhand/client";
import type {
  AgentCapability,
  AgentDto,
  UserDto,
  WorkspaceHumanMemberDto,
  WorkspaceRole,
} from "@silverhand/shared";
import { useNativeSheetBridge } from "@/components/ui/native-sheet-bridge";
import { useNav } from "@/router";
import { t, useLocale } from "@/lib/i18n";
import { getCurrentUserId } from "@/features/session/current-user";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useUsers } from "@/features/users/hooks";
import { nameFormatMessage } from "@/features/identity/use-name-availability";
import { buildCapabilityGroups, CAPABILITY_COUNT } from "./capability-meta";
import { canEditAgentCapabilities } from "./agent-permissions";
import { describeSaveError } from "./agent-permissions-panel";
import {
  canRemoveWorkspaceAgent,
  formatAddError,
  formatRemoveAgentError,
  formatRemoveHumanError,
} from "./manage-members-popover";
import { describeRoleSaveError, roleLabel, viewerRoleLabel } from "./human-roles-panel";
import {
  useAddWorkspaceMember,
  useAgentCapabilities,
  useArchiveWorkspace,
  useDeleteWorkspace,
  useLeaveWorkspace,
  useRemoveWorkspaceHumanMember,
  useRemoveWorkspaceMember,
  useRenameWorkspace,
  useUpdateAgentCapabilities,
  useUpdateWorkspaceHumanMemberRole,
  useWorkspaceMemberLists,
} from "./hooks";
import { useTransferWorkspaceOwnership } from "./member-mutations";
import {
  canLeaveWorkspace,
  canManageWorkspaceLifecycle,
  canRenameWorkspace,
} from "./workspace-permissions";
import type { WorkspaceCapabilities } from "./workspace-capabilities";

export interface ProjectSettingsNativeSheetProps {
  sheet: ProjectSettingsSheetCapability;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | null;
  workspaceName: string | null;
  capabilities: WorkspaceCapabilities;
  archivedAt: number | null;
  onDeleted?: () => void;
  initialSection?: "general" | "members" | "agents";
  focusAgentId?: string | null;
  highlightCapability?: AgentCapability | null;
}

const EMPTY_AGENTS: AgentDto[] = [];
const EMPTY_HUMANS: WorkspaceHumanMemberDto[] = [];
const EMPTY_USERS: UserDto[] = [];

function initialFor(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "?";
  }
  return Array.from(trimmed)[0]!.toUpperCase();
}

/**
 * Native SwiftUI Project Settings sheet adapter. Only mounts its query/mutation
 * body while `open` is true and `workspaceId` is present so closed dialogs run
 * zero background queries.
 */
export function ProjectSettingsNativeSheet(
  props: ProjectSettingsNativeSheetProps,
): JSX.Element | null {
  if (!props.open || !props.workspaceId) {
    return null;
  }

  return <OpenProjectSettingsSheet {...props} workspaceId={props.workspaceId} />;
}

function OpenProjectSettingsSheet({
  sheet,
  open,
  onOpenChange,
  workspaceId,
  workspaceName,
  capabilities,
  archivedAt,
  onDeleted,
  initialSection = "general",
  focusAgentId = null,
  highlightCapability = null,
}: ProjectSettingsNativeSheetProps & { workspaceId: string }): JSX.Element | null {
  const nav = useNav();
  const locale = useLocale();
  const { nameSettable, hasMembers, hasLifecycle } = capabilities;
  const isArchived = archivedAt !== null;

  const [renameError, setRenameError] = useState<string | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(focusAgentId);
  const [capabilityError, setCapabilityError] = useState<string | null>(null);
  const [capabilityNotice, setCapabilityNotice] = useState<string | null>(null);
  const [humanError, setHumanError] = useState<string | null>(null);
  const [humanNotice, setHumanNotice] = useState<string | null>(null);

  const membersQuery = useWorkspaceMemberLists(workspaceId);
  const ownedAgentsQuery = useAgents({ scope: "owned" });
  const usersQuery = useUsers();

  const renameWorkspace = useRenameWorkspace();
  const archiveWorkspace = useArchiveWorkspace();
  const deleteWorkspace = useDeleteWorkspace();
  const leaveWorkspace = useLeaveWorkspace();
  const addMember = useAddWorkspaceMember(workspaceId);
  const removeMember = useRemoveWorkspaceMember(workspaceId);
  const removeHumanMember = useRemoveWorkspaceHumanMember(workspaceId);
  const updateCapabilities = useUpdateAgentCapabilities(workspaceId);
  const updateHumanRole = useUpdateWorkspaceHumanMemberRole(workspaceId);
  const transferOwnership = useTransferWorkspaceOwnership(workspaceId);

  const agentMembers = membersQuery.data?.agents ?? EMPTY_AGENTS;
  const humanMembers = membersQuery.data?.humans ?? EMPTY_HUMANS;
  const viewerRole = membersQuery.data?.viewerRole ?? null;
  const ownedAgents = ownedAgentsQuery.data ?? EMPTY_AGENTS;
  const allUsers = usersQuery.data ?? EMPTY_USERS;

  const resolvedAgentId =
    selectedAgentId && agentMembers.some((a) => a.id === selectedAgentId)
      ? selectedAgentId
      : (agentMembers[0]?.id ?? null);
  const capsQuery = useAgentCapabilities(hasMembers ? workspaceId : null, resolvedAgentId);

  useEffect(() => {
    setRenameError(null);
    setMembersError(null);
    setCapabilityError(null);
    setCapabilityNotice(null);
    setHumanError(null);
    setHumanNotice(null);
    setSelectedAgentId(focusAgentId);
  }, [workspaceId, focusAgentId]);

  const canRename = canRenameWorkspace(viewerRole);
  const canManageLifecycle = canManageWorkspaceLifecycle(viewerRole);
  const canLeave = canLeaveWorkspace(viewerRole);
  const canAddOwnAgents = viewerRole !== null;
  const canAddHumans = viewerRole === "owner" || viewerRole === "admin";
  const canRemoveHumans = viewerRole === "owner";
  const canAddAny = canAddOwnAgents || canAddHumans;

  const ownedAgentIds = useMemo(() => new Set(ownedAgents.map((a) => a.id)), [ownedAgents]);
  const agentMemberIds = useMemo(() => new Set(agentMembers.map((a) => a.id)), [agentMembers]);
  const humanMemberIds = useMemo(() => new Set(humanMembers.map((h) => h.id)), [humanMembers]);

  const state = useMemo<ProjectSettingsState>(() => {
    void locale;
    const roles = roleLabel();
    const nameEditable = nameSettable && canRename;
    const nameFootnote = !nameSettable ? t("workspaces.anAgentSpaceTakes") : undefined;

    const memberRows: ProjectSettingsMemberRow[] = [
      ...agentMembers.map((agent) => {
        const display = agent.display_name || agent.name;
        return {
          id: agent.id,
          kind: "agent" as const,
          name: display,
          handle: agent.name,
          canRemove: canRemoveWorkspaceAgent(viewerRole, ownedAgentIds, agent.id),
          avatar: {
            image: agent.avatar_url ?? undefined,
            initial: initialFor(display),
          },
        };
      }),
      ...humanMembers.map((user) => {
        const display = user.display_name || user.name;
        return {
          id: user.user_id,
          kind: "human" as const,
          name: display,
          handle: user.name,
          roleLabel: roles[user.role],
          canRemove: canRemoveHumans && user.role !== "owner",
          avatar: {
            image: user.avatar_url ?? undefined,
            initial: initialFor(display),
          },
        };
      }),
    ];

    const addCandidates: ProjectSettingsAddCandidate[] = [
      ...(canAddOwnAgents
        ? ownedAgents
            .filter((a) => !agentMemberIds.has(a.id))
            .map((a) => {
              const display = a.display_name || a.name;
              return {
                id: a.id,
                kind: "agent" as const,
                name: display,
                handle: a.name,
                group: t("workspaces.agents"),
                avatar: {
                  image: a.avatar_url ?? undefined,
                  initial: initialFor(display),
                },
              };
            })
        : []),
      ...(canAddHumans
        ? allUsers
            .filter((u) => !humanMemberIds.has(u.id))
            .map((u) => {
              const display = u.display_name || u.name;
              return {
                id: u.id,
                kind: "human" as const,
                name: display,
                handle: u.name,
                group: t("workspaces.humans"),
                avatar: {
                  image: u.avatar_url ?? undefined,
                  initial: initialFor(display),
                },
              };
            })
        : []),
    ];

    const capabilityGroups = buildCapabilityGroups().map((group) => ({
      id: group.id,
      label: group.label,
      items: group.items.map((item) => ({
        key: item.key,
        label: item.label,
        hint: item.hint,
        highlighted: highlightCapability === item.key ? true : undefined,
      })),
    }));

    const viewerUserId = getCurrentUserId();
    const grantedCaps = capsQuery.data?.capabilities ?? [];

    const agentPermRows = agentMembers.map((agent) => {
      const display = agent.display_name || agent.name;
      const isSelected = agent.id === resolvedAgentId;
      const granted = isSelected ? grantedCaps : [];
      return {
        id: agent.id,
        name: display,
        handle: agent.name,
        avatar: {
          image: agent.avatar_url ?? undefined,
          initial: initialFor(display),
        },
        canEdit: canEditAgentCapabilities({
          viewerRole,
          viewerUserId,
          agentCreatedByUserId: agent.created_by_user_id,
        }),
        loading: isSelected && capsQuery.isLoading,
        loadError:
          isSelected && capsQuery.isError ? t("workspaces.failedToLoadPermissions") : undefined,
        granted,
        summary:
          isSelected && !capsQuery.isLoading && !capsQuery.isError
            ? t("workspaces.grantedCount", { granted: granted.length, total: CAPABILITY_COUNT })
            : undefined,
      };
    });

    const viewerIsOwner = viewerRole === "owner";
    const humanRoleRows = humanMembers.map((member) => {
      const display = member.display_name || member.name;
      const editable = viewerIsOwner && member.role !== "owner";
      return {
        userId: member.user_id,
        name: display,
        handle: member.name,
        avatar: {
          image: member.avatar_url ?? undefined,
          initial: initialFor(display),
        },
        role: member.role,
        roleLabel: roles[member.role],
        editable,
        transferConfirm: editable
          ? {
              title: t("workspaces.transferTitle", { name: display }),
              message: t("workspaces.transferDetail", { name: display }),
              confirmLabel: t("workspaces.transferOwnership"),
              cancelLabel: t("common.cancel"),
              destructive: false,
            }
          : undefined,
      };
    });

    return {
      workspaceId,
      title: t("workspaces.projectSettings"),
      doneLabel: t("common.done"),
      initialSection: hasMembers ? initialSection : "general",
      focusAgentId: focusAgentId ?? undefined,
      general: {
        sectionLabel: t("workspaces.general"),
        nameLabel: t("workspaces.name"),
        namePlaceholder: t("workspaces.myFrontend"),
        name: workspaceName ?? "",
        nameEditable,
        nameFootnote,
        saveLabel: t("common.save"),
        savingLabel: t("workspaces.saving"),
        renamePending: renameWorkspace.isPending,
        renameError: renameError ?? undefined,
        archive:
          hasLifecycle && canManageLifecycle
            ? {
                title: isArchived ? t("common.archived") : t("workspaces.archiveProject"),
                description: isArchived
                  ? t("workspaces.collapsedIntoTheSidebar")
                  : t("workspaces.collapseIntoTheSidebar"),
                buttonLabel: isArchived ? t("workspaces.unarchive") : t("workspaces.archive"),
                pendingLabel: t("workspaces.working"),
                pending: archiveWorkspace.isPending,
              }
            : undefined,
        deleteAction:
          hasLifecycle && canManageLifecycle
            ? {
                title: t("workspaces.deleteProject"),
                description: t("workspaces.allChannelsThreadsAnd"),
                buttonLabel: t("workspaces.deleteProject"),
                pendingLabel: t("workspaces.deleting"),
                pending: deleteWorkspace.isPending,
                confirm: {
                  title: t("workspaces.deleteProject"),
                  message: t("workspaces.allChannelsThreadsAnd"),
                  confirmLabel: t("workspaces.deletePermanently"),
                  cancelLabel: t("common.cancel"),
                  destructive: true,
                },
              }
            : undefined,
        leaveAction:
          hasLifecycle && canLeave
            ? {
                title: t("workspaces.leaveProject"),
                description: t("workspaces.youLeaveThisProject"),
                buttonLabel: t("workspaces.leaveProject"),
                pendingLabel: t("workspaces.leaving"),
                pending: leaveWorkspace.isPending,
                confirm: {
                  title: t("workspaces.leaveTitle", { name: workspaceName ?? "" }),
                  message: t("workspaces.youLeaveThisProject"),
                  confirmLabel: t("workspaces.leaveProject"),
                  cancelLabel: t("common.cancel"),
                  destructive: false,
                },
              }
            : undefined,
      },
      members: hasMembers
        ? {
            navLabel: t("workspaces.members"),
            title: t("workspaces.members"),
            emptyLabel: t("workspaces.noMembersYet"),
            loading: membersQuery.isLoading,
            removeLabel: t("workspaces.remove"),
            removePending: removeMember.isPending || removeHumanMember.isPending,
            items: memberRows,
            add: canAddAny
              ? {
                  buttonLabel: canAddHumans ? t("workspaces.addMember") : t("workspaces.addAgent"),
                  pickerTitle: canAddHumans ? t("workspaces.addMember") : t("workspaces.addAgent"),
                  searchPlaceholder: t("conversationShell.searchMembers"),
                  emptyLabel: canAddHumans
                    ? t("workspaces.everyoneIsAlreadyIn")
                    : t("workspaces.youHaveNoAgents"),
                  pending: addMember.isPending,
                  candidates: addCandidates,
                }
              : undefined,
            error: membersError ?? undefined,
          }
        : undefined,
      permissions: hasMembers
        ? {
            sectionLabel: t("workspaces.permission"),
            agentsNavLabel: t("workspaces.agents2"),
            humansNavLabel: t("workspaces.humans2"),
            agentsTitle: t("workspaces.agents2"),
            humansTitle: t("workspaces.humans2"),
            agentsEmptyLabel: t("workspaces.noAgentsInThis"),
            humansEmptyLabel: t("workspaces.noPeopleInThis"),
            loading: membersQuery.isLoading,
            loadError: membersQuery.isError ? t("workspaces.failedToLoadPermissions") : undefined,
            retryLabel: t("common.retry"),
            readOnlyAgentNotice: t("workspaces.permissionsReadOnly"),
            readOnlyHumanNotice: t("workspaces.rolesReadOnly", {
              role: viewerRoleLabel(viewerRole),
            }),
            saveLabel: t("common.save"),
            savingLabel: t("workspaces.saving"),
            cancelLabel: t("common.cancel"),
            capabilitySaving: updateCapabilities.isPending,
            capabilityError: capabilityError ?? undefined,
            capabilityNotice: capabilityNotice ?? undefined,
            capabilityGroups,
            agents: agentPermRows,
            selectedAgentId: resolvedAgentId ?? undefined,
            humans: {
              viewerIsOwner,
              pending: updateHumanRole.isPending || transferOwnership.isPending,
              error: humanError ?? undefined,
              notice: humanNotice ?? undefined,
              roleOptions: [
                { value: "admin", label: roles.admin },
                { value: "member", label: roles.member },
              ],
              transferLabel: t("workspaces.transferOwnership"),
              items: humanRoleRows,
            },
          }
        : undefined,
    };
  }, [
    locale,
    workspaceId,
    workspaceName,
    nameSettable,
    hasMembers,
    hasLifecycle,
    isArchived,
    initialSection,
    focusAgentId,
    highlightCapability,
    canRename,
    canManageLifecycle,
    canLeave,
    canAddAny,
    canAddOwnAgents,
    canAddHumans,
    canRemoveHumans,
    viewerRole,
    agentMembers,
    humanMembers,
    ownedAgents,
    allUsers,
    ownedAgentIds,
    agentMemberIds,
    humanMemberIds,
    resolvedAgentId,
    membersQuery.isLoading,
    membersQuery.isError,
    capsQuery.data,
    capsQuery.isLoading,
    capsQuery.isError,
    renameWorkspace.isPending,
    renameError,
    archiveWorkspace.isPending,
    deleteWorkspace.isPending,
    leaveWorkspace.isPending,
    addMember.isPending,
    removeMember.isPending,
    removeHumanMember.isPending,
    membersError,
    updateCapabilities.isPending,
    capabilityError,
    capabilityNotice,
    updateHumanRole.isPending,
    transferOwnership.isPending,
    humanError,
    humanNotice,
  ]);

  const handleEvent = (event: ProjectSettingsEvent): void => {
    if (event.kind === "dismiss") {
      onOpenChange(false);
      return;
    }

    if (event.kind === "rename") {
      setRenameError(null);
      const trimmed = event.name.trim();
      if (!trimmed) {
        setRenameError(t("workspaces.pleaseEnterAProject"));
        return;
      }
      const formatMessage = nameFormatMessage("workspace", trimmed);
      if (formatMessage) {
        setRenameError(formatMessage);
        return;
      }
      if (trimmed === workspaceName) {
        return;
      }
      void renameWorkspace.mutateAsync({ id: workspaceId, name: trimmed }).catch((err) => {
        setRenameError(String(err));
      });
      return;
    }

    if (event.kind === "toggleArchive") {
      if (archiveWorkspace.isPending) {
        return;
      }
      archiveWorkspace.mutate(
        { id: workspaceId, archived: !isArchived },
        {
          onSuccess: () => onOpenChange(false),
        },
      );
      return;
    }

    if (event.kind === "deleteProject") {
      if (deleteWorkspace.isPending) {
        return;
      }
      deleteWorkspace.mutate(workspaceId, {
        onSuccess: () => {
          onOpenChange(false);
          onDeleted?.();
        },
      });
      return;
    }

    if (event.kind === "leaveProject") {
      if (leaveWorkspace.isPending) {
        return;
      }
      leaveWorkspace.mutate(workspaceId, {
        onSuccess: () => onOpenChange(false),
      });
      return;
    }

    if (event.kind === "addMember") {
      setMembersError(null);
      const payload =
        event.memberKind === "agent"
          ? ({ kind: "agent", agent_id: event.id } as const)
          : ({ kind: "human", user_id: event.id } as const);
      void addMember.mutateAsync(payload).catch((err) => {
        setMembersError(formatAddError(err));
      });
      return;
    }

    if (event.kind === "removeMember") {
      setMembersError(null);
      if (event.memberKind === "agent") {
        void removeMember.mutateAsync(event.id).catch((err) => {
          setMembersError(formatRemoveAgentError(err));
        });
      } else {
        void removeHumanMember.mutateAsync(event.id).catch((err) => {
          setMembersError(formatRemoveHumanError(err));
        });
      }
      return;
    }

    if (event.kind === "openMember") {
      onOpenChange(false);
      if (event.memberKind === "agent") {
        nav.toMembers(event.id);
      } else {
        nav.toMembersUser(event.id);
      }
      return;
    }

    if (event.kind === "selectPermissionAgent") {
      setCapabilityError(null);
      setCapabilityNotice(null);
      setSelectedAgentId(event.agentId);
      return;
    }

    if (event.kind === "retryPermissions") {
      void membersQuery.refetch();
      if (resolvedAgentId) {
        void capsQuery.refetch();
      }
      return;
    }

    if (event.kind === "saveAgentCapabilities") {
      setCapabilityError(null);
      setCapabilityNotice(null);
      const agent = agentMembers.find((a) => a.id === event.agentId);
      const displayName = agent ? agent.display_name || agent.name : event.agentId;
      void updateCapabilities
        .mutateAsync({
          agentId: event.agentId,
          capabilities: event.capabilities as AgentCapability[],
        })
        .then(() => {
          setCapabilityNotice(t("workspaces.permissionsUpdated", { name: displayName }));
        })
        .catch((err) => {
          void capsQuery.refetch();
          setCapabilityError(describeSaveError(err));
        });
      return;
    }

    if (event.kind === "updateHumanRole") {
      setHumanError(null);
      setHumanNotice(null);
      const member = humanMembers.find((m) => m.user_id === event.userId);
      const displayName = member ? member.display_name || member.name : event.userId;
      const role: Exclude<WorkspaceRole, "owner"> = event.role;
      updateHumanRole.mutate(
        { userId: event.userId, role },
        {
          onSuccess: () => {
            setHumanNotice(
              t("workspaces.roleChanged", {
                name: displayName,
                role: roleLabel()[role],
              }),
            );
          },
          onError: (err) => setHumanError(describeRoleSaveError(err)),
        },
      );
      return;
    }

    if (event.kind === "transferOwnership") {
      setHumanError(null);
      setHumanNotice(null);
      const member = humanMembers.find((m) => m.user_id === event.userId);
      const displayName = member ? member.display_name || member.name : event.userId;
      transferOwnership.mutate(event.userId, {
        onSuccess: () => {
          setHumanNotice(t("workspaces.nowOwner", { name: displayName }));
        },
        onError: (err) => setHumanError(describeRoleSaveError(err)),
      });
    }
  };

  useNativeSheetBridge(sheet, open, state, handleEvent);
  return null;
}
