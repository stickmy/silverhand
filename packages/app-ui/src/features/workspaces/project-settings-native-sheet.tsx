import { useEffect, useMemo, useState, type JSX } from "react";
import type {
  ProjectSettingsAddCandidate,
  ProjectSettingsEvent,
  ProjectSettingsInviteRow,
  ProjectSettingsMemberRow,
  ProjectSettingsSheetCapability,
  ProjectSettingsState,
} from "@silverhand/client";
import type { AgentCapability, InviteLinkDto, WorkspaceRole } from "@silverhand/shared";
import { useNativeSheetBridge } from "@/components/ui/native-sheet-bridge";
import { useNav } from "@/router";
import { t, useLocale } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { getCurrentUserId } from "@/features/session/current-user";
import { useServerEnvironment } from "@/features/session/server-environment";
import { canManageWorkspaceInvites } from "@/features/invites/invite-permissions";
import {
  describeInviteApiError,
  useCreateInviteLink,
  useInviteLinks,
  useRevokeInviteLink,
  useUpdateInviteLink,
} from "@/features/invites/hooks";
import {
  buildInviteUpdatePatch,
  formatDisplayInviteUrl,
  formatExpiryMeta,
  formatInviteUrl,
  formatUsesMeta,
  initialExpiryChoiceForInvite,
  resolveExpiresAt,
} from "@/features/invites/invite-format";
import { buildCapabilityGroups, CAPABILITY_COUNT } from "./capability-meta";
import { canEditAgentCapabilities } from "./agent-permissions";
import { canEditWorkspaceHumanRole, canRemoveWorkspaceHumanMember } from "./workspace-permissions";
import {
  useAgentCapabilities,
  useUpdateAgentCapabilities,
  useUpdateWorkspaceHumanMemberRole,
} from "./hooks";
import { useTransferWorkspaceOwnership } from "./member-mutations";
import {
  describeCapabilitySaveError,
  describeRoleSaveError,
  roleLabel,
  useWorkspaceGeneralModel,
  useWorkspaceMembersModel,
  viewerRoleLabel,
} from "./workspace-settings-model";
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
  initialSection?: "general" | "members" | "invites" | "agents";
  focusAgentId?: string | null;
  highlightCapability?: AgentCapability | null;
}

const EMPTY_INVITES: InviteLinkDto[] = [];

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
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(focusAgentId);
  const [capabilityError, setCapabilityError] = useState<string | null>(null);
  const [capabilityNotice, setCapabilityNotice] = useState<string | null>(null);
  const [humanError, setHumanError] = useState<string | null>(null);
  const [humanNotice, setHumanNotice] = useState<string | null>(null);

  const general = useWorkspaceGeneralModel({
    workspaceId,
    workspaceName,
    archivedAt,
    onOpenChange,
    onDeleted,
  });
  const membersModel = useWorkspaceMembersModel(workspaceId);
  const { membersQuery, agentMembers, humanMembers, viewerRole, availableAgents, availableHumans } =
    membersModel;
  const { canRename, canManageLifecycle, canLeave, canAddHumans, canAddAny, canManageHumanRoles } =
    membersModel.permissions;
  const canManageInvites = hasMembers && canManageWorkspaceInvites(viewerRole);

  const serverEnv = useServerEnvironment();
  const invitesQuery = useInviteLinks(workspaceId, null, canManageInvites);
  const createInvite = useCreateInviteLink(workspaceId, null);
  const updateInvite = useUpdateInviteLink(workspaceId, null);
  const revokeInvite = useRevokeInviteLink(workspaceId, null);

  const updateCapabilities = useUpdateAgentCapabilities(workspaceId);
  const updateHumanRole = useUpdateWorkspaceHumanMemberRole(workspaceId);
  const transferOwnership = useTransferWorkspaceOwnership(workspaceId);

  const resolvedAgentId =
    selectedAgentId && agentMembers.some((a) => a.id === selectedAgentId)
      ? selectedAgentId
      : (agentMembers[0]?.id ?? null);
  const capsQuery = useAgentCapabilities(hasMembers ? workspaceId : null, resolvedAgentId);

  useEffect(() => {
    setRenameError(null);
    setMembersError(null);
    setInvitesError(null);
    setCapabilityError(null);
    setCapabilityNotice(null);
    setHumanError(null);
    setHumanNotice(null);
    setSelectedAgentId(focusAgentId);
  }, [workspaceId, focusAgentId]);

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
          canRemove: membersModel.canRemoveAgent(agent.id),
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
          canRemove: canRemoveWorkspaceHumanMember(viewerRole, user.role),
          avatar: {
            image: user.avatar_url ?? undefined,
            initial: initialFor(display),
          },
        };
      }),
    ];

    const addCandidates: ProjectSettingsAddCandidate[] = [
      ...availableAgents.map((a) => {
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
      }),
      ...availableHumans.map((u) => {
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
      }),
    ];

    const capabilityGroups = buildCapabilityGroups().map((group) => ({
      id: group.id,
      label: group.label,
      items: group.items.map((item) => ({
        key: item.key,
        label: item.label,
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

    const viewerIsOwner = canManageHumanRoles;
    const humanRoleRows = humanMembers.map((member) => {
      const display = member.display_name || member.name;
      const editable = canEditWorkspaceHumanRole(viewerRole, member.role);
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

    const serverUrl = serverEnv.data?.url;
    const invitesList = invitesQuery.data ?? EMPTY_INVITES;
    const inviteRows: ProjectSettingsInviteRow[] = invitesList.map((invite) => {
      const url = formatInviteUrl(serverUrl, invite.code);
      const expiryMeta = formatExpiryMeta(invite.expires_at, locale);
      const usesMeta = formatUsesMeta(invite.use_count, invite.max_uses);
      return {
        id: invite.id,
        url,
        displayUrl: formatDisplayInviteUrl(url, invite.code),
        expiryLabel: expiryMeta.label,
        expired: expiryMeta.expired,
        usesLabel: usesMeta.label,
        exhausted: usesMeta.exhausted,
        expiryPreset: initialExpiryChoiceForInvite(invite),
        maxUses: invite.max_uses ?? undefined,
      };
    });

    const resolvedInitialSection =
      !hasMembers || (initialSection === "invites" && !canManageInvites)
        ? "general"
        : initialSection;

    return {
      workspaceId,
      title: t("workspaces.projectSettings"),
      doneLabel: t("common.done"),
      initialSection: resolvedInitialSection,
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
        renamePending: general.renamePending,
        renameError: renameError ?? undefined,
        archive:
          hasLifecycle && canManageLifecycle
            ? {
                buttonLabel: isArchived
                  ? t("workspaces.unarchiveProject")
                  : t("workspaces.archiveProject"),
                pendingLabel: t("workspaces.working"),
                pending: general.archivePending,
              }
            : undefined,
        deleteAction:
          hasLifecycle && canManageLifecycle
            ? {
                buttonLabel: t("workspaces.deleteProject"),
                pendingLabel: t("workspaces.deleting"),
                pending: general.deletePending,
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
                buttonLabel: t("workspaces.leaveProject"),
                pendingLabel: t("workspaces.leaving"),
                pending: general.leavePending,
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
            removePending: membersModel.removeAgentPending || membersModel.removeHumanPending,
            items: memberRows,
            add: canAddAny
              ? {
                  buttonLabel: canAddHumans ? t("workspaces.addMember") : t("workspaces.addAgent"),
                  pickerTitle: canAddHumans ? t("workspaces.addMember") : t("workspaces.addAgent"),
                  searchPlaceholder: t("conversationShell.searchMembers"),
                  emptyLabel: canAddHumans
                    ? t("workspaces.everyoneIsAlreadyIn")
                    : t("workspaces.youHaveNoAgents"),
                  pending: membersModel.addPending,
                  candidates: addCandidates,
                }
              : undefined,
            error: membersError ?? undefined,
          }
        : undefined,
      invites: canManageInvites
        ? {
            navLabel: t("invites.title"),
            title: t("invites.title"),
            createLabel: t("invites.createNew"),
            emptyLabel: t("invites.noActiveLinks"),
            loading: invitesQuery.isLoading,
            createPending: createInvite.isPending,
            updatePending: updateInvite.isPending,
            revokePending: revokeInvite.isPending,
            copyLabel: t("invites.copyLink"),
            copiedLabel: t("invites.copied"),
            editLabel: t("invites.editLimits"),
            revokeLabel: t("invites.revoke"),
            expiryLabel: t("invites.expiryLabel"),
            expiryOptions: [
              { value: "never", label: t("invites.expiryNever") },
              { value: "1d", label: t("invites.expiry1d") },
              { value: "7d", label: t("invites.expiry7d") },
              { value: "30d", label: t("invites.expiry30d") },
            ],
            maxUsesLabel: t("invites.maxUsesLabel"),
            maxUsesPlaceholder: t("invites.maxUsesUnlimited"),
            saveLabel: t("invites.save"),
            savingLabel: t("invites.saving"),
            cancelLabel: t("common.cancel"),
            revokeConfirm: {
              title: t("invites.revokeConfirmTitle"),
              message: t("invites.revokeConfirmDescription"),
              confirmLabel: t("invites.revoke"),
              cancelLabel: t("common.cancel"),
              destructive: true,
            },
            items: inviteRows,
            error: invitesError ?? undefined,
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
    canAddHumans,
    canManageHumanRoles,
    canManageInvites,
    viewerRole,
    agentMembers,
    humanMembers,
    availableAgents,
    availableHumans,
    membersModel,
    serverEnv.data?.url,
    invitesQuery.data,
    invitesQuery.isLoading,
    createInvite.isPending,
    updateInvite.isPending,
    revokeInvite.isPending,
    invitesError,
    resolvedAgentId,
    membersQuery.isLoading,
    membersQuery.isError,
    capsQuery.data,
    capsQuery.isLoading,
    capsQuery.isError,
    general.renamePending,
    renameError,
    general.archivePending,
    general.deletePending,
    general.leavePending,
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
      void general.rename(event.name).then((err) => {
        if (err) {
          setRenameError(err);
        }
      });
      return;
    }

    if (event.kind === "toggleArchive") {
      general.toggleArchive();
      return;
    }

    if (event.kind === "deleteProject") {
      void general.deleteProject().catch((err) => {
        toast.error(String(err));
      });
      return;
    }

    if (event.kind === "leaveProject") {
      void general.leaveProject().catch((err) => {
        toast.error(String(err));
      });
      return;
    }

    if (event.kind === "addMember") {
      setMembersError(null);
      const payload =
        event.memberKind === "agent"
          ? ({ kind: "agent", agent_id: event.id } as const)
          : ({ kind: "human", user_id: event.id } as const);
      void membersModel.add(payload).then((err) => {
        if (err) {
          setMembersError(err);
        }
      });
      return;
    }

    if (event.kind === "removeMember") {
      setMembersError(null);
      const op =
        event.memberKind === "agent"
          ? membersModel.removeAgent(event.id)
          : membersModel.removeHuman(event.id);
      void op.then((err) => {
        if (err) {
          setMembersError(err);
        }
      });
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

    if (event.kind === "createInviteLink") {
      setInvitesError(null);
      void createInvite.mutateAsync({}).catch((err) => {
        setInvitesError(describeInviteApiError(err));
      });
      return;
    }

    if (event.kind === "updateInviteLink") {
      setInvitesError(null);
      const current = (invitesQuery.data ?? EMPTY_INVITES).find((i) => i.id === event.inviteId);
      const patch = current
        ? buildInviteUpdatePatch(current, {
            expiryChoice: event.expiryPreset,
            maxUses: event.maxUses ?? null,
          })
        : {
            ...(event.expiryPreset !== "keep"
              ? { expires_at: resolveExpiresAt(event.expiryPreset) }
              : {}),
            max_uses: event.maxUses ?? null,
          };
      if (!patch) {
        return;
      }
      void updateInvite
        .mutateAsync({
          inviteId: event.inviteId,
          patch,
        })
        .catch((err) => {
          setInvitesError(describeInviteApiError(err));
        });
      return;
    }

    if (event.kind === "revokeInviteLink") {
      setInvitesError(null);
      void revokeInvite.mutateAsync(event.inviteId).catch((err) => {
        setInvitesError(describeInviteApiError(err));
      });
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
          setCapabilityError(describeCapabilitySaveError(err));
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
