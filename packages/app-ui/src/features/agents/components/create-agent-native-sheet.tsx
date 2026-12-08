import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import type {
  CreateAgentSheetState,
  ModalSheetCapability,
  ModalSheetEvent,
} from "@silverhand/client";
import type { AgentSessionScope, RuntimeAvailabilityState, RuntimeKind } from "@silverhand/shared";
import { RUNTIME_CATALOG, runtimeDefaultModel } from "@silverhand/shared";
import { useNativeSheetBridge } from "@/components/ui/native-sheet-bridge";
import { useNameAvailability } from "@/features/identity/use-name-availability";
import {
  useHostAvailabilityMap,
  useHostRuntimeCatalog,
  useHostsQuery,
} from "@/features/computers/hooks/hooks";
import {
  computerUnavailableLabel,
  hostDisplayName,
  isComputerAvailable,
} from "@/features/computers/model/host-display";
import { useCreateAgent, useGiveAgentDefaultAvatar } from "../hooks/hooks";
import { useRuntimeModels } from "../hooks/use-runtime-models";
import {
  deriveRuntimePickerMode,
  runtimeChipDisabled,
  runtimeSectionHint,
} from "../model/runtime-detection-ui";
import { createAgentInputFromDraft, friendlyCreateError } from "../model/create-agent-model";
import { t, useLocale } from "@/lib/i18n";

const SELECTABLE_RUNTIMES = RUNTIME_CATALOG.filter((entry) => entry.selectable);

export interface CreateAgentNativeSheetProps {
  sheet: ModalSheetCapability;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (id: string) => void;
  preferredHostId?: string;
}

/**
 * Native SwiftUI Create Agent sheet adapter. Mounts its probes and queries only
 * while `open` is true so closed dialogs run zero background polling.
 */
export function CreateAgentNativeSheet(props: CreateAgentNativeSheetProps): JSX.Element | null {
  if (!props.open) {
    return null;
  }

  return <OpenCreateAgentNativeSheet {...props} />;
}

function OpenCreateAgentNativeSheet({
  sheet,
  open,
  onOpenChange,
  onCreated,
  preferredHostId,
}: CreateAgentNativeSheetProps): JSX.Element | null {
  const locale = useLocale();
  const [name, setName] = useState("");
  const [runtime, setRuntime] = useState<RuntimeKind>("claude");
  const [sessionScope, setSessionScope] = useState<AgentSessionScope>("agent");
  const [model, setModel] = useState(runtimeDefaultModel("claude") ?? "");
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const createAgent = useCreateAgent();
  const giveDefaultAvatar = useGiveAgentDefaultAvatar();
  const nameCheck = useNameAvailability("agent", name);

  const selectRuntime = useCallback((next: RuntimeKind): void => {
    setRuntime(next);
    setModel(runtimeDefaultModel(next) ?? "");
    setError(null);
  }, []);

  const hostsQuery = useHostsQuery();
  const placeableHosts = useMemo(
    () => (hostsQuery.data?.hosts ?? []).filter((host) => host.placeable),
    [hostsQuery.data],
  );
  const placeableHostIds = useMemo(() => placeableHosts.map((host) => host.id), [placeableHosts]);
  const { availabilityById, allSettled } = useHostAvailabilityMap(placeableHostIds);
  const availableHosts = useMemo(
    () => placeableHosts.filter((host) => isComputerAvailable(availabilityById.get(host.id))),
    [placeableHosts, availabilityById],
  );

  const defaultHostId =
    preferredHostId && availableHosts.some((host) => host.id === preferredHostId)
      ? preferredHostId
      : allSettled && availableHosts.length === 1
        ? (availableHosts[0]?.id ?? null)
        : null;

  useEffect(() => {
    const availableIds = new Set(availableHosts.map((host) => host.id));
    setSelectedHostId((prev) => (prev && availableIds.has(prev) ? prev : defaultHostId));
  }, [defaultHostId, availableHosts]);

  const selectedHostAvailable = selectedHostId
    ? isComputerAvailable(availabilityById.get(selectedHostId))
    : false;

  const runtimeCatalog = useHostRuntimeCatalog(selectedHostId, {
    enabled: selectedHostAvailable,
  });
  const runtimeStateByKind = useMemo(() => {
    const map = new Map<RuntimeKind, RuntimeAvailabilityState>();
    for (const info of runtimeCatalog.data?.runtimes ?? []) {
      map.set(info.kind, info.state);
    }
    return map;
  }, [runtimeCatalog.data]);

  const mode = deriveRuntimePickerMode({
    hasHost: Boolean(selectedHostId),
    isHostAvailabilityLoading: placeableHosts.length > 0 && !allSettled,
    hostAvailable: selectedHostAvailable,
    isLoading: runtimeCatalog.isLoading,
    isError: runtimeCatalog.isError,
  });
  const detectionActive = mode === "detected";
  const allAbsent =
    detectionActive &&
    SELECTABLE_RUNTIMES.every((entry) => runtimeStateByKind.get(entry.kind) === "absent");
  const selectedAbsent = detectionActive && runtimeStateByKind.get(runtime) === "absent";
  const runtimeHint =
    runtimeSectionHint(mode) ?? (allAbsent ? t("agentPage.noSupportedRuntimeDetected") : null);

  // Move off an absent runtime automatically when detection settles.
  useEffect(() => {
    if (!detectionActive) {
      return;
    }
    if (runtimeStateByKind.get(runtime) !== "absent") {
      return;
    }
    const firstInstalled = SELECTABLE_RUNTIMES.find(
      (entry) => runtimeStateByKind.get(entry.kind) !== "absent",
    );
    if (firstInstalled) {
      selectRuntime(firstInstalled.kind);
    }
  }, [detectionActive, runtimeStateByKind, runtime, selectRuntime]);

  const modelDiscovery = useRuntimeModels(selectedHostId, runtime, selectedHostAvailable);

  const submitDraft = async (rawName: string, rawModel: string): Promise<void> => {
    setError(null);
    if (!rawName.trim()) {
      setError(t("agentPage.pleaseEnterAnAgent"));
      return;
    }
    if (!nameCheck.formatValid) {
      nameCheck.markTouched();
      return;
    }
    if (placeableHosts.length > 0) {
      if (!allSettled) {
        setError(t("agentPage.checkingWhichComputersAre"));
        return;
      }
      if (availableHosts.length === 0) {
        setError(t("agentPage.noComputerIsOnline"));
        return;
      }
      if (!selectedHostId || !availableHosts.some((h) => h.id === selectedHostId)) {
        setError(t("agentPage.pleaseChooseAnOnline"));
        return;
      }
    }
    if (selectedAbsent) {
      setError(t("agentPage.thatRuntimeIsNot"));
      return;
    }

    try {
      const input = createAgentInputFromDraft({
        name: rawName,
        runtime,
        model: rawModel,
        hostId: selectedHostId,
        sessionScope,
      });
      const res = await createAgent.mutateAsync(input);
      giveDefaultAvatar(res.agent.id);
      onCreated?.(res.agent.id);
      onOpenChange(false);
    } catch (err) {
      setError(friendlyCreateError(err));
    }
  };

  const canSubmit =
    !createAgent.isPending &&
    !hostsQuery.isLoading &&
    !(placeableHosts.length > 0 && !allSettled) &&
    !allAbsent &&
    !nameCheck.blocking;

  const state = useMemo<CreateAgentSheetState>(() => {
    void locale;
    const checkingRuntime = runtimeCatalog.isLoading || runtimeCatalog.isReprobing;

    return {
      kind: "create-agent",
      title: t("agentPage.newAgent2"),
      cancelLabel: t("common.cancel"),
      submitLabel: t("agentPage.create"),
      submittingLabel: t("agentPage.creating"),
      submitting: createAgent.isPending,
      canSubmit,
      error: error ?? undefined,
      computer: {
        label: t("agentPage.computer"),
        placeholder: t("computers.selectAComputer"),
        emptyLabel: t("computers.noComputersAvailable"),
        selectedId: selectedHostId ?? undefined,
        options: placeableHosts.map((host) => {
          const availability = availabilityById.get(host.id);
          const available = isComputerAvailable(availability);
          return {
            id: host.id,
            label: hostDisplayName(host),
            available,
            unavailableLabel: available
              ? undefined
              : (computerUnavailableLabel(availability) ?? undefined),
          };
        }),
      },
      nameField: {
        label: t("agentPage.name"),
        placeholder: t("agentPage.alice"),
        value: name,
        checking: nameCheck.status === "checking",
        hint: nameCheck.message ? { text: nameCheck.message, tone: "error" } : undefined,
      },
      sessionModel: {
        label: t("agentPage.sessionModel"),
        selected: sessionScope,
        description:
          sessionScope === "agent"
            ? t("agentPage.onePersistentSessionAcross")
            : t("agentPage.independentSessionForEach"),
        options: [
          { id: "agent", label: t("agentPage.acrossConversations") },
          { id: "conversation", label: t("agentPage.perConversation") },
        ],
      },
      runtime: {
        label: t("agentPage.runtime"),
        selected: runtime,
        detecting: checkingRuntime,
        detectingLabel: t("agentPage.detecting"),
        recheckLabel: t("agentPage.recheckInstalledRuntimes"),
        canRecheck: selectedHostAvailable,
        hint: runtimeHint ?? undefined,
        options: SELECTABLE_RUNTIMES.map((entry) => {
          const absent = runtimeChipDisabled(mode, runtimeStateByKind.get(entry.kind));
          return {
            id: entry.kind,
            label: entry.cliLabel,
            disabled: absent,
            disabledLabel: absent ? t("agentPage.notInstalled") : undefined,
          };
        }),
      },
      model: {
        label: t("agentPage.model"),
        placeholder: t("agentPage.driverDefault"),
        value: model,
        refreshLabel:
          modelDiscovery.status === "error" ? t("agents.modelsFailed") : t("agents.modelsRefresh"),
        refreshing: modelDiscovery.status === "loading",
        canRefresh: modelDiscovery.status !== "idle",
        pickerTitle: t("agentPage.model"),
        searchPlaceholder: t("common.search"),
        emptyLabel: t("tasks.noMatches"),
        suggestions: modelDiscovery.suggestions.map((id) => ({
          id,
          label: modelDiscovery.modelName(id) ?? id,
        })),
      },
    };
  }, [
    locale,
    createAgent.isPending,
    canSubmit,
    error,
    selectedHostId,
    placeableHosts,
    availabilityById,
    name,
    nameCheck.status,
    nameCheck.message,
    sessionScope,
    runtime,
    runtimeCatalog.isLoading,
    runtimeCatalog.isReprobing,
    selectedHostAvailable,
    runtimeHint,
    mode,
    runtimeStateByKind,
    model,
    modelDiscovery,
  ]);

  const handleEvent = (event: ModalSheetEvent): void => {
    if (event.sheet !== "create-agent") {
      return;
    }
    if (event.kind === "hostChange") {
      setSelectedHostId(event.id);
      setError(null);
    } else if (event.kind === "nameChange") {
      setName(event.value);
      setError(null);
    } else if (event.kind === "nameBlur") {
      nameCheck.markTouched();
    } else if (event.kind === "sessionScopeChange") {
      setSessionScope(event.scope);
      setError(null);
    } else if (event.kind === "runtimeChange") {
      const matched = SELECTABLE_RUNTIMES.find((entry) => entry.kind === event.id);
      if (matched) {
        selectRuntime(matched.kind);
      }
    } else if (event.kind === "recheckRuntime") {
      void runtimeCatalog.reprobe();
    } else if (event.kind === "modelChange") {
      setModel(event.value);
      setError(null);
    } else if (event.kind === "refreshModels") {
      void modelDiscovery.refresh();
    } else if (event.kind === "submitAgent") {
      setName(event.name);
      setModel(event.model);
      void submitDraft(event.name, event.model);
    } else if (event.kind === "dismiss") {
      onOpenChange(false);
    }
  };

  useNativeSheetBridge(sheet, open, state, handleEvent);
  return null;
}
