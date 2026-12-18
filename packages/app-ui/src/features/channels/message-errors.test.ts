import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";
import {
  formatClearSessionError,
  formatStopAgentError,
  formatWorkspaceError,
} from "./message-errors";

function apiErr(status: number, code?: string, error = "wire detail"): ApiError {
  const body = code ? JSON.stringify({ code, error }) : JSON.stringify({ error });
  return new ApiError(status, "Error", body);
}

describe("formatStopAgentError (#task:3334)", () => {
  it("maps typed placement and permission refusals to actionable copy", () => {
    expect(formatStopAgentError(apiErr(503, "host_attach_pending"))).toBe(
      t("channels.cantStopHostOffline"),
    );
    expect(formatStopAgentError(apiErr(409, "host_pending_attach"))).toBe(
      t("channels.cantStopHostOffline"),
    );
    expect(formatStopAgentError(apiErr(409, "host_revoked"))).toBe(
      t("channels.cantStopHostRevoked"),
    );
    expect(formatStopAgentError(apiErr(404, "host_missing"))).toBe(
      t("channels.cantStopHostMissing"),
    );
    expect(formatStopAgentError(apiErr(403))).toBe(t("channels.cantStopForbidden"));
    expect(formatStopAgentError(apiErr(500))).toBe(t("channels.stopFailed"));
    expect(formatStopAgentError(new Error("boom"))).toBe(t("channels.stopFailed"));
  });
});

describe("formatClearSessionError (#task:3334)", () => {
  it("maps offline host, timeout, conflict, and forbidden codes", () => {
    expect(formatClearSessionError(apiErr(503, "host_attach_pending"))).toBe(
      t("channels.cantClearHostOffline"),
    );
    expect(formatClearSessionError(apiErr(409, "host_revoked"))).toBe(
      t("channels.cantClearHostRevoked"),
    );
    expect(formatClearSessionError(apiErr(503, "clear_session_timeout"))).toBe(
      t("channels.cantClearTimeout"),
    );
    expect(formatClearSessionError(apiErr(409, "clear_session_in_progress"))).toBe(
      t("channels.cantClearInProgress"),
    );
    expect(formatClearSessionError(apiErr(403))).toBe(t("channels.cantClearForbidden"));
    expect(formatClearSessionError(apiErr(500))).toBe(t("channels.clearSessionFailed"));
  });
});

describe("formatWorkspaceError (#task:3334)", () => {
  it("maps workspace data-plane codes and falls back to the caller copy", () => {
    const fallback = t("agents.failedToLoadWorkspace");
    expect(formatWorkspaceError(apiErr(503, "host_attach_pending"), fallback)).toBe(
      t("agents.workspaceHostOffline"),
    );
    expect(formatWorkspaceError(apiErr(504, "daemon_timeout"), fallback)).toBe(
      t("agents.workspaceTimeout"),
    );
    expect(formatWorkspaceError(apiErr(503, "fs_unavailable"), fallback)).toBe(
      t("agents.workspaceFsUnavailable"),
    );
    expect(formatWorkspaceError(apiErr(503, "registry_unavailable"), fallback)).toBe(
      t("agents.workspaceRegistryUnavailable"),
    );
    expect(formatWorkspaceError(apiErr(403, "forbidden"), fallback)).toBe(
      t("agents.workspaceForbidden"),
    );
    expect(formatWorkspaceError(apiErr(404, "not_found"), fallback)).toBe(
      t("agents.workspaceNotFound"),
    );
    expect(formatWorkspaceError(apiErr(502, "daemon_internal_error"), fallback)).toBe(fallback);
    expect(formatWorkspaceError(new Error("network"), fallback)).toBe(fallback);
  });
});
