import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useHostsQuery } from "@/features/computers/hooks/hooks";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useServerEnvironment } from "@/features/session/server-environment";
import { useChannelsForWorkspace, useWorkspaces } from "@/features/workspaces/hooks";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import {
  dismissOnboarding,
  getOnboardingStorageVersion,
  patchOnboardingRecord,
  readOnboardingRecord,
  subscribeOnboardingStorage,
  type OnboardingRecord,
} from "./onboarding-storage";

export type OnboardingStepId = "computer" | "agent" | "project" | "message";

export interface OnboardingStepState {
  id: OnboardingStepId;
  done: boolean;
}

export interface DerivedOnboardingState {
  isEmbedded: boolean;
  steps: OnboardingStepState[];
  completedCount: number;
  totalCount: number;
  nextStepId: OnboardingStepId | null;
  allDone: boolean;
  /** True when the user is an existing veteran account (already had all setup
   *  prerequisites on initial observation and was never seen incomplete). */
  isVeteranAutoComplete: boolean;
  /** Whether the onboarding flow should still be surfaced (neither dismissed,
   *  completed, nor auto-bypassed for a veteran account). */
  active: boolean;
}

export function deriveOnboardingState(input: {
  isEmbedded: boolean;
  hasComputer: boolean;
  hasAgent: boolean;
  hasProject: boolean;
  record: OnboardingRecord;
}): DerivedOnboardingState {
  const { isEmbedded, hasComputer, hasAgent, hasProject, record } = input;
  const setupComplete = (isEmbedded || hasComputer) && hasAgent && hasProject;
  const isVeteranAutoComplete = setupComplete && !record.seenIncomplete && !record.firstMessageSent;

  const steps: OnboardingStepState[] = [];
  if (!isEmbedded) {
    steps.push({ id: "computer", done: hasComputer });
  }
  steps.push(
    { id: "agent", done: hasAgent },
    { id: "project", done: hasProject },
    { id: "message", done: record.firstMessageSent || record.completed || isVeteranAutoComplete },
  );

  const completedCount = steps.filter((s) => s.done).length;
  const totalCount = steps.length;
  const nextStepId = steps.find((s) => !s.done)?.id ?? null;
  const allDone = completedCount === totalCount;
  const active = !record.dismissed && !record.completed && !allDone && !isVeteranAutoComplete;

  return {
    isEmbedded,
    steps,
    completedCount,
    totalCount,
    nextStepId,
    allDone,
    isVeteranAutoComplete,
    active,
  };
}

export function useOnboarding() {
  const storageVersion = useSyncExternalStore(
    subscribeOnboardingStorage,
    getOnboardingStorageVersion,
    getOnboardingStorageVersion,
  );

  const envQuery = useServerEnvironment();
  const isEmbedded = envQuery.data?.mode === "embedded";
  const envSettled = !envQuery.isPending;

  const { data: viewer } = useViewerUser();
  const viewerUserId =
    viewer &&
    !isRegistrationRequired(viewer) &&
    !isBackendUnreachable(viewer) &&
    !isUpdateRequired(viewer)
      ? viewer.id
      : null;

  const hostsQuery = useHostsQuery({ enabled: envSettled && !isEmbedded });
  const agentsQuery = useAgents();
  const workspacesQuery = useWorkspaces();

  const dataReady =
    envSettled &&
    !agentsQuery.isPending &&
    !workspacesQuery.isPending &&
    (isEmbedded || !hostsQuery.isPending);

  const regularProjects = useMemo(
    () => (workspacesQuery.data ?? []).filter((w) => !isAgentSpace(w) && w.archived_at === null),
    [workspacesQuery.data],
  );

  const firstProjectId = regularProjects[0]?.id ?? null;
  const firstProjectChannels = useChannelsForWorkspace(firstProjectId, firstProjectId !== null);
  const firstChannelId = useMemo(
    () =>
      (firstProjectChannels.data ?? []).find((c) => c.archived_at === null && c.closed_at === null)
        ?.id ??
      firstProjectChannels.data?.[0]?.id ??
      null,
    [firstProjectChannels.data],
  );

  const hasComputer = isEmbedded || (hostsQuery.data?.hosts.length ?? 0) > 0;
  const hasAgent = (agentsQuery.data?.length ?? 0) > 0;
  const hasProject = regularProjects.length > 0;

  const record = useMemo(() => {
    void storageVersion;
    return readOnboardingRecord(viewerUserId);
  }, [viewerUserId, storageVersion]);

  const derived = useMemo(
    () =>
      deriveOnboardingState({
        isEmbedded,
        hasComputer,
        hasAgent,
        hasProject,
        record,
      }),
    [isEmbedded, hasComputer, hasAgent, hasProject, record],
  );

  // Persist lifecycle transitions once live queries settle so veteran accounts
  // are silently skipped and new accounts stay tracked through completion.
  useEffect(() => {
    if (!dataReady) return;
    if (derived.isVeteranAutoComplete) {
      if (!record.completed) {
        patchOnboardingRecord({ completed: true }, viewerUserId);
      }
      return;
    }
    if (derived.allDone) {
      if (!record.completed) {
        patchOnboardingRecord({ completed: true }, viewerUserId);
      }
      return;
    }
    const setupIncomplete = !hasComputer || !hasAgent || !hasProject;
    if (setupIncomplete && !record.seenIncomplete) {
      patchOnboardingRecord({ seenIncomplete: true }, viewerUserId);
    }
  }, [
    dataReady,
    derived.allDone,
    derived.isVeteranAutoComplete,
    hasAgent,
    hasComputer,
    hasProject,
    record.completed,
    record.seenIncomplete,
    viewerUserId,
  ]);

  return {
    ...derived,
    ready: dataReady,
    firstProjectId,
    firstChannelId,
    dismiss: () => dismissOnboarding(viewerUserId),
  };
}
