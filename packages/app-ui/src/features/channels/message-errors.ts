// Channel agent-mutation error formatting (#task:1292), extracted verbatim from
// hooks.ts. Leaf module (only depends on the ApiError shape).
import { ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";

function parseApiErrorBody(err: ApiError): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(err.body) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Start-agent refusals. Each named line states the fact the user can act on,
 * from the FINAL per-intent producer enumeration for this surface (Alice,
 * #task:1809 / doc §7 U5) — never the code's legacy name:
 *
 *  - `workspace_bundle_missing` — the daemon could not create or enter the
 *    agent's working directory before spawning it. A local OS admission
 *    failure (disk, permissions, path in use), NOT "the workspace is missing or
 *    out of sync": L1/L2 content is best-effort enrichment and never gates a
 *    spawn. Both halves of that producer are user-reachable — a fresh `mkdir`
 *    can fail AND an existing directory can be unenterable (mode/ownership) —
 *    so the line says the directory is not usable rather than "couldn't be
 *    created", which would state the wrong fact in the permission case. The
 *    host path is logged host-side and deliberately absent from the wire
 *    message, so the line must not send the user looking for a folder.
 *  - `registry_unavailable` — dominant producer: that computer's daemon has not
 *    finished registering with the server, so it has no agents root yet. Its
 *    other producer (an unsafe workspace-id segment) cannot be reached by a
 *    DB-minted id, so the line speaks to the reachable one.
 *  - `workspace_not_provisioned` — an `agent_home` reference that does not
 *    belong to this agent: an internal invariant refusal reachable only through
 *    a corrupt or forged reference, not through anything the user did. The code
 *    name still reads like "not set up yet" (a naming debt Alice priced as not
 *    worth a protocol bump for a near-unreachable producer), so the copy must
 *    NOT paraphrase it — it stays a plain internal error.
 *
 * `detail` is dropped from all three: it carries host-local paths and internal
 * taxonomy, which is exactly what these lines must not surface. The runtime
 * codes (`runtime_binary_missing` / `runtime_version_unsupported`) are the
 * exception: their text is a daemon template naming only the runtime and
 * versions, and it is the actionable part.
 */
export function formatStartAgentError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    const detail =
      typeof body?.error === "string"
        ? body.error
        : typeof body?.message === "string"
          ? body.message
          : err.body || err.message;
    if (code === "host_attach_pending") {
      return t("channels.cantStartTheAgent");
    }
    if (code === "workspace_bundle_missing") {
      return t("channels.cantStartTheAgent2");
    }
    if (code === "registry_unavailable") {
      return t("channels.cantStartTheAgent3");
    }
    if (code === "runtime_binary_missing" || code === "runtime_version_unsupported") {
      // The daemon composes this text from a fixed template (runtime and versions only).
      return t("channels.startFailed", { reason: detail });
    }
    if (code === "workspace_not_provisioned") {
      return t("channels.cantStartTheAgent4");
    }
    return t("channels.startFailed", { reason: detail });
  }
  return t("channels.startFailed", { reason: err instanceof Error ? err.message : String(err) });
}

/**
 * Stop-agent refusals (`POST /api/channels/:id/agents/:aid/stop` and
 * `POST /api/agents/:id/stop`). Surfaces typed placement/permission codes so
 * an offline or revoked computer tells the user why instead of a blind retry.
 */
export function formatStopAgentError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    if (code === "host_attach_pending" || code === "host_pending_attach") {
      return t("channels.cantStopHostOffline");
    }
    if (code === "host_revoked") {
      return t("channels.cantStopHostRevoked");
    }
    if (code === "host_missing") {
      return t("channels.cantStopHostMissing");
    }
    if (code === "host_not_owned" || err.status === 403) {
      return t("channels.cantStopForbidden");
    }
  }
  return t("channels.stopFailed");
}

/**
 * Clear-session refusals (`POST /api/channels/:id/agents/:aid/clear-session`
 * and `POST /api/agents/:id/clear-session`).
 */
export function formatClearSessionError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    if (code === "host_attach_pending" || code === "host_pending_attach") {
      return t("channels.cantClearHostOffline");
    }
    if (code === "host_revoked") {
      return t("channels.cantClearHostRevoked");
    }
    if (code === "clear_session_timeout") {
      return t("channels.cantClearTimeout");
    }
    if (code === "clear_session_in_progress") {
      return t("channels.cantClearInProgress");
    }
    if (code === "host_not_owned" || err.status === 403) {
      return t("channels.cantClearForbidden");
    }
  }
  return t("channels.clearSessionFailed");
}

/**
 * Workspace tree/file read faults (`GET /api/agents/:id/workspace/{tree,file}`).
 * Maps the backend's closed data-plane taxonomy so offline hosts and timeouts
 * explain the actionable cause instead of a generic failure.
 */
export function formatWorkspaceError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    if (code === "host_attach_pending") {
      return t("agents.workspaceHostOffline");
    }
    if (code === "daemon_timeout") {
      return t("agents.workspaceTimeout");
    }
    if (code === "fs_unavailable") {
      return t("agents.workspaceFsUnavailable");
    }
    if (code === "registry_unavailable") {
      return t("agents.workspaceRegistryUnavailable");
    }
    if (code === "forbidden" || err.status === 403) {
      return t("agents.workspaceForbidden");
    }
    if (
      code === "not_found" ||
      code === "workspace_not_found" ||
      code === "workspace_agent_not_member"
    ) {
      return t("agents.workspaceNotFound");
    }
  }
  return fallback;
}

export function formatRemoveAgentError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    if (code === "conversation_member_remove_unsupported") {
      // Capability, not kind (#task:2044): a direct pair and a fixed-roster
      // agent-space channel both land here, so the line can't name one of them.
      return t("channels.thisConversationsMembersAre");
    }
    if (code === "conversation_closed") {
      return t("channels.thisConversationIsClosed");
    }
    if (err.status === 403) return t("channels.youDontHavePermission");
    if (err.status === 404) return t("channels.thisAgentIsNo");
    const detail =
      typeof body?.error === "string"
        ? body.error
        : typeof body?.message === "string"
          ? body.message
          : `HTTP ${err.status}`;
    return t("channels.removeAgentFailed", { reason: detail });
  }
  return t("channels.removeAgentFailed", {
    reason: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Refusals of `DELETE /api/conversations/:id/members/users/:userId` (#task:1688).
 * The members modal already HIDES the control per the `member_removability`
 * carrier, so every line here is reached only through a stale carrier (the
 * target's role or the channel's state changed after the read) — which is
 * precisely why the carrier is advisory and the route authoritative.
 *
 * Each guard keeps its own sentence because it names a DIFFERENT fact about the
 * target, and the viewer's next step differs (restore the channel vs. nothing
 * they can do). `self_target` is intentionally not special-cased: the modal
 * renders Leave — never Remove — on the viewer's own row.
 */
export function formatRemoveHumanError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = parseApiErrorBody(err);
    const code = typeof body?.code === "string" ? body.code : null;
    if (code === "conversation_member_remove_unsupported") {
      // Same capability line as the agent path above — one fact, one wording.
      return t("channels.thisConversationsMembersAre");
    }
    if (code === "conversation_closed") {
      return t("channels.thisChannelIsClosed");
    }
    if (code === "channel_archived") {
      return t("channels.restoreTheChannelBefore");
    }
    if (code === "target_outranks_actor") {
      return t("channels.thisMemberHoldsA");
    }
    if (code === "channel_owner") {
      return t("channels.theOwnerOfA");
    }
    if (code === "last_human_member") {
      return t("channels.theLastMemberOf");
    }
    if (err.status === 403) return t("channels.youDontHavePermission2");
    // 404 on this route means the CHANNEL is gone, never the member: a target
    // with no membership row is an idempotent 200.
    if (err.status === 404) return t("channels.thisChannelNoLonger");
    const detail =
      typeof body?.error === "string"
        ? body.error
        : typeof body?.message === "string"
          ? body.message
          : `HTTP ${err.status}`;
    return t("channels.removeMemberFailed", { reason: detail });
  }
  return t("channels.removeMemberFailed", {
    reason: err instanceof Error ? err.message : String(err),
  });
}
