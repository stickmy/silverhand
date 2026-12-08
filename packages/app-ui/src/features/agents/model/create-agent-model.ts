import type { AgentSessionScope, CreateAgentInput, RuntimeKind } from "@silverhand/shared";
import { describeApiError } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";

export interface CreateAgentSubmitDraft {
  name: string;
  runtime: RuntimeKind;
  model: string;
  hostId: string | null;
  sessionScope: AgentSessionScope;
}

/**
 * Canonical product submit shape shared by both Web `CreateAgentDialog` and
 * iOS `CreateAgentNativeSheet`. Conversation scope remains the wire default for
 * old clients; only a positive Agent-scoped choice widens the payload.
 */
export function createAgentInputFromDraft(draft: CreateAgentSubmitDraft): CreateAgentInput {
  const input: CreateAgentInput = {
    name: draft.name.trim(),
    runtime: draft.runtime,
  };
  const trimmedModel = draft.model.trim();
  if (trimmedModel) input.model = trimmedModel;
  if (draft.hostId) input.host_id = draft.hostId;
  if (draft.sessionScope === "agent") input.session_scope = "agent";
  return input;
}

const agentCreateErrorMessages = (): Record<string, string> => ({
  local_host_ambiguous: t("agentPage.chooseWhichComputerShould"),
  local_host_unbound: t("agentPage.noConnectedComputerCan"),
  host_attach_pending: t("agentPage.thatComputerIsNot"),
  host_revoked: t("agentPage.thatComputerIsntAvailable"),
  host_not_owned: t("agentPage.thatComputerIsntAvailable"),
  host_missing: t("agentPage.thatComputerIsntAvailable"),
});

/**
 * Map a create-agent failure to a calm, user-facing line. Known host-placement
 * codes keep their tailored copy; new backend errors still surface their
 * structured reason instead of disappearing behind a generic retry message.
 */
export function friendlyCreateError(err: unknown): string {
  return describeApiError(err, {
    actionLabel: t("agentPage.couldntCreateTheAgent"),
    backendUnreachableMessage: t("agentPage.cantReachTheBackend"),
    fallbackMessage: t("agentPage.couldntCreateTheAgent2"),
    knownCodeMessages: agentCreateErrorMessages(),
  });
}
