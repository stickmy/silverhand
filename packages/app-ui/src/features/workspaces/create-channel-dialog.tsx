import { useEffect, useMemo, useState, type JSX } from "react";
import { HashIcon, LockIcon } from "@/icons";
import type { ConversationVisibility, CreateConversationChannelInput } from "@silverhand/shared";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import type { MemberPickerCandidate } from "./agent-picker";
import { CreateFormDialog } from "./create-form-dialog";
import { useCreateChannel, useWorkspaceMemberLists } from "./hooks";
import type { WorkspaceCapabilities } from "./workspace-capabilities";
import { t } from "@/lib/i18n";

// Stable empty member object so the useEffect dependency on `members` doesn't
// create a new reference every render when the query hasn't resolved yet.
const EMPTY_MEMBERS = { agents: [], humans: [] } as const;

/**
 * Pure builder for the channel-create wire payload. Exported for unit testing
 * so the request shape is locked independently of the form UI.
 *
 * Keyed on `hasMembers` (from `workspaceCapabilities`): member-bearing
 * workspaces send `visibility` and `member_user_ids` explicitly; memberless
 * containers (Agent Space) omit both because they are always private.
 */
export function computeCreateChannelPayload(input: {
  hasMembers: boolean;
  title: string;
  visibility: ConversationVisibility;
  selectedAgents: string[];
  selectedHumans: string[];
}): CreateConversationChannelInput {
  const { hasMembers, title, visibility, selectedAgents, selectedHumans } = input;
  return {
    title: title.trim(),
    member_agent_ids: hasMembers ? selectedAgents : [],
    member_user_ids: hasMembers ? selectedHumans : undefined,
    ...(hasMembers ? { visibility } : {}),
  };
}

/**
 * Which humans may be OFFERED as selectable members, given the current viewer
 * identity. Until viewer identity resolves (`viewerUserId === null`), offers no
 * humans so the auto-added creator can never be selected and linger.
 */
export function computeSelectableHumans<T extends { id: string }>(
  humans: ReadonlyArray<T>,
  viewerUserId: string | null,
): T[] {
  if (viewerUserId === null) {
    return [];
  }
  return humans.filter((user) => user.id !== viewerUserId);
}

/**
 * Prune a human selection down to the ids still offered as candidates.
 */
export function pruneSelectedHumanIds(
  selected: ReadonlyArray<string>,
  validHumanIds: ReadonlyArray<string>,
): string[] {
  const valid = new Set(validHumanIds);
  return selected.filter((id) => valid.has(id));
}

const visibilityOptions = (): ReadonlyArray<{
  value: ConversationVisibility;
  label: string;
  icon: typeof LockIcon;
}> => [
  { value: "private", label: t("workspaces.private"), icon: LockIcon },
  { value: "public", label: t("workspaces.public"), icon: HashIcon },
];

interface CreateChannelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | null;
  capabilities: WorkspaceCapabilities;
  onCreated?: (id: string) => void;
}

export function CreateChannelDialog({
  open,
  onOpenChange,
  workspaceId,
  capabilities,
  onCreated,
}: CreateChannelDialogProps): JSX.Element | null {
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<ConversationVisibility>("private");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [selectedHumans, setSelectedHumans] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const { data: members = EMPTY_MEMBERS } = useWorkspaceMemberLists(workspaceId);
  const createChannel = useCreateChannel(workspaceId);
  const viewer = useViewerUser();
  const viewerUserId =
    viewer.data &&
    !isRegistrationRequired(viewer.data) &&
    !isBackendUnreachable(viewer.data) &&
    !isUpdateRequired(viewer.data)
      ? viewer.data.id
      : null;

  const { hasMembers } = capabilities;

  useEffect(() => {
    if (open) {
      return;
    }
    setTitle("");
    setVisibility("private");
    setSelectedAgents([]);
    setSelectedHumans([]);
    setError(null);
  }, [open]);

  const candidates = useMemo<MemberPickerCandidate[]>(
    () => [
      ...members.agents.map((agent) => ({ kind: "agent" as const, agent })),
      ...computeSelectableHumans(members.humans, viewerUserId).map((user) => ({
        kind: "human" as const,
        user,
      })),
    ],
    [members, viewerUserId],
  );

  // Prune any selected human that is no longer a valid candidate.
  useEffect(() => {
    const validHumanIds = candidates.filter((c) => c.kind === "human").map((c) => c.user.id);
    setSelectedHumans((prev) => {
      const next = pruneSelectedHumanIds(prev, validHumanIds);
      return next.length === prev.length ? prev : next;
    });
  }, [candidates]);

  const selectedMembers = useMemo(
    () => [
      ...selectedAgents.map((id) => `agent:${id}`),
      ...selectedHumans.map((id) => `human:${id}`),
    ],
    [selectedAgents, selectedHumans],
  );

  const setSelectedMemberValues = (values: string[]): void => {
    const agents: string[] = [];
    const humans: string[] = [];
    for (const value of values) {
      const [kind, id] = value.split(":", 2);
      if (!id) {
        continue;
      }
      if (kind === "agent") {
        agents.push(id);
      }
      if (kind === "human") {
        humans.push(id);
      }
    }
    setSelectedAgents(agents);
    setSelectedHumans(humans);
  };

  const submitTitle = async (rawTitle: string) => {
    setError(null);
    if (!rawTitle.trim()) {
      setError(t("workspaces.pleaseEnterAChannel"));
      return;
    }
    try {
      const channel = await createChannel.mutateAsync(
        computeCreateChannelPayload({
          hasMembers,
          title: rawTitle,
          visibility,
          selectedAgents,
          selectedHumans,
        }),
      );
      onCreated?.(channel.id);
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <CreateFormDialog
      kind="new-channel"
      open={open}
      onOpenChange={onOpenChange}
      title={t("workspaces.newChannel")}
      subtitle={t("workspaces.aFocusedSpaceWith")}
      nameField={{
        id: "se-title",
        label: t("workspaces.title"),
        placeholder: t("workspaces.fixTheLoginBug"),
        value: title,
        onChange: setTitle,
      }}
      visibility={
        hasMembers
          ? {
              label: t("workspaces.visibility"),
              ariaLabel: t("workspaces.channelVisibility"),
              value: visibility,
              onChange: setVisibility,
              options: visibilityOptions(),
            }
          : undefined
      }
      members={
        hasMembers
          ? {
              id: "se-add-member",
              label: t("workspaces.members"),
              emptyLabel: t("workspaces.thisProjectHasNo"),
              selectPlaceholder: t("workspaces.selectMembersToAdd"),
              addMorePlaceholder: t("workspaces.addMoreMembers"),
              clearAriaLabel: t("workspaces.clearSelectedMembers"),
              candidates,
              selected: selectedMembers,
              onChange: setSelectedMemberValues,
            }
          : undefined
      }
      error={error}
      submitting={createChannel.isPending}
      submitDisabled={createChannel.isPending}
      submitLabel={t("workspaces.create")}
      submittingLabel={t("workspaces.creating")}
      onSubmit={submitTitle}
    />
  );
}
