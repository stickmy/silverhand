import { useMemo, useState, type JSX } from "react";
import type { AgentDto, CreateWorkspaceInput, UserDto } from "@silverhand/shared";
import { describeApiError } from "@/lib/api-error-message";
import { nameFormatIssue, useNameAvailability } from "@/features/identity/use-name-availability";
import { useAgents } from "@/features/agents/hooks/hooks";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useUsers } from "@/features/users/hooks";
import type { MemberPickerCandidate } from "./agent-picker";
import { CreateFormDialog } from "./create-form-dialog";
import { useCreateWorkspace } from "./hooks";
import { t } from "@/lib/i18n";

interface CreateWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (created: { workspaceId: string; channelId: string }) => void;
}

/**
 * New Workspace — Name + initial members, and nothing else.
 *
 * A workspace is not stored on a computer (doc §3.5 / §7): it is an IM +
 * memory unit whose per-agent bundle path is derived from ids, so there is no
 * placement decision left for the user to make.
 */
export function CreateWorkspaceDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateWorkspaceDialogProps): JSX.Element | null {
  const [name, setName] = useState("");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [selectedHumans, setSelectedHumans] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Only the agents this viewer created: creating a workspace enrolls its
  // initial `member_agent_ids`, and enrollment is the creator's call (#task:1681).
  const { data: agents = [] } = useAgents({ scope: "owned" });
  const { data: users = [] } = useUsers();
  const viewer = useViewerUser();
  const viewerUserId =
    viewer.data &&
    !isRegistrationRequired(viewer.data) &&
    !isBackendUnreachable(viewer.data) &&
    !isUpdateRequired(viewer.data)
      ? viewer.data.id
      : null;
  const createWorkspace = useCreateWorkspace();
  const nameCheck = useNameAvailability("workspace", name);

  const reset = () => {
    setName("");
    setSelectedAgents([]);
    setSelectedHumans([]);
    setError(null);
  };

  const memberCandidates = useMemo<MemberPickerCandidate[]>(
    () => [
      ...agents.map((agent: AgentDto) => ({
        kind: "agent" as const,
        agent,
      })),
      // The viewer is auto-added by the backend; drop them from the picker.
      ...users
        .filter((user: UserDto) => user.id !== viewerUserId)
        .map((user: UserDto) => ({ kind: "human" as const, user })),
    ],
    [agents, users, viewerUserId],
  );

  const selectedMembers = useMemo(
    () => [
      ...selectedAgents.map((id) => `agent:${id}`),
      ...selectedHumans.map((id) => `human:${id}`),
    ],
    [selectedAgents, selectedHumans],
  );

  const setSelectedMembers = (values: string[]): void => {
    const agentsNext: string[] = [];
    const humansNext: string[] = [];
    for (const value of values) {
      const sep = value.indexOf(":");
      if (sep <= 0) {
        continue;
      }
      const kind = value.slice(0, sep);
      const id = value.slice(sep + 1);
      if (kind === "agent") {
        agentsNext.push(id);
      }
      if (kind === "human") {
        humansNext.push(id);
      }
    }
    setSelectedAgents(agentsNext);
    setSelectedHumans(humansNext);
  };

  const submitName = async (rawName: string) => {
    setError(null);
    const trimmed = rawName.trim();
    if (!trimmed) {
      setError(t("workspaces.pleaseEnterAProject"));
      return;
    }
    if (nameFormatIssue("workspace", trimmed) !== null) {
      nameCheck.markTouched();
      return;
    }
    try {
      const input: CreateWorkspaceInput = {
        name: trimmed,
        member_agent_ids: selectedAgents,
        member_user_ids: selectedHumans,
      };
      const res = await createWorkspace.mutateAsync(input);
      onCreated?.({
        workspaceId: res.workspace.id,
        channelId: res.onboarding_channel_id,
      });
      reset();
      onOpenChange(false);
    } catch (err) {
      setError(friendlyCreateWorkspaceError(err));
    }
  };

  return (
    <CreateFormDialog
      kind="new-project"
      open={open}
      onOpenChange={onOpenChange}
      onDismiss={() => {
        reset();
        onOpenChange(false);
      }}
      title={t("workspaces.newProject")}
      nameField={{
        id: "ch-name",
        label: t("workspaces.name"),
        required: true,
        placeholder: t("workspaces.myFrontend"),
        value: name,
        onChange: setName,
        availability: nameCheck,
      }}
      members={{
        id: "ch-add-member",
        label: t("workspaces.initialMembers"),
        emptyLabel: t("workspaces.noMembersAvailableYet"),
        selectPlaceholder: t("workspaces.selectInitialMembers"),
        addMorePlaceholder: t("workspaces.addMoreMembers"),
        allSelectedText: t("workspaces.allMembersAdded"),
        candidates: memberCandidates,
        selected: selectedMembers,
        onChange: setSelectedMembers,
      }}
      error={error}
      submitting={createWorkspace.isPending}
      submitDisabled={createWorkspace.isPending || nameCheck.blocking}
      submitLabel={t("workspaces.create")}
      submittingLabel={t("workspaces.creating")}
      onSubmit={submitName}
    />
  );
}

const workspaceCreateErrorMessages = (): Record<string, string> => ({
  // Backstop for a stale pool (an agent transferred or deleted mid-dialog).
  agent_not_owned: t("workspaces.youCanOnlyAdd"),
});

function friendlyCreateWorkspaceError(err: unknown): string {
  return describeApiError(err, {
    actionLabel: t("workspaces.couldntCreateTheProject"),
    backendUnreachableMessage: t("workspaces.cantReachTheBackend"),
    fallbackMessage: t("workspaces.couldntCreateTheProject2"),
    knownCodeMessages: workspaceCreateErrorMessages(),
  });
}
