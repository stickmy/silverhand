import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  DaemonHostConfigSchema,
  HOST_DISPLAY_LABEL_MAX_LENGTH,
  HostClaimOrCreateInputSchema,
  apiPaths,
  type DaemonHostConfig,
  type HostClaimOrCreateInput,
} from "@silverhand/shared";
import { z } from "zod";

const InstallationIdSchema = z.string().uuid();

export type LocalHostClaimStatus =
  | { status: "unclaimed"; hostId: null }
  | { status: "claimed"; hostId: string }
  | { status: "revoked"; hostId: string | null }
  | { status: "error"; hostId: string | null }
  | { status: "failed"; hostId: string | null };

export function loadOrCreateInstallationId(installationIdPath: string): string {
  const path = installationIdPath;
  if (existsSync(path)) {
    const parsed = InstallationIdSchema.safeParse(readFileSync(path, "utf8").trim());
    if (parsed.success) return parsed.data;
  }

  const installationId = randomUUID();
  writeSecretFile(path, `${installationId}\n`);
  return installationId;
}

export function readDaemonHostConfig(daemonConfigPath: string): DaemonHostConfig | null {
  const path = daemonConfigPath;
  // Stat-first safe read (Cindy `#task:634` re-review P1). The daemon
  // side already uses this pattern in `readHostConfig`
  // (`packages/host/src/daemon/outbound-client.ts`) for the same
  // reason: a non-regular file at this path (FIFO / directory /
  // device) would otherwise either hang `readFileSync` indefinitely
  // (renderer-triggered `backend:info` → main blocked) or surface as
  // a misleading parse error. `statSync` follows symlinks, so symlink-
  // to-file is fine and symlink-to-FIFO is correctly rejected.
  //
  // Desktop policy is fail-closed/null on every failure class — main
  // doesn't need typed reasons here (the renderer Settings pane only
  // needs "have a value or don't"); the daemon-side `readHostConfig`
  // exposes a typed reason because the supervisor reload IPC must
  // report different rejects to the caller.
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    // EACCES / EIO / etc. — fail-closed; the renderer just sees null
    // and falls back to the embedded backend URL hint.
    return null;
  }
  if (!stat.isFile()) return null;
  try {
    const parsed = DaemonHostConfigSchema.safeParse(
      JSON.parse(readFileSync(path, "utf8")) as unknown,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeDaemonHostConfig(daemonConfigPath: string, config: DaemonHostConfig): void {
  const parsed = DaemonHostConfigSchema.parse(config);
  writeSecretFile(daemonConfigPath, `${JSON.stringify(parsed, null, 2)}\n`);
}

export function removeDaemonHostConfig(daemonConfigPath: string): void {
  try {
    unlinkSync(daemonConfigPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function defaultClaimLabel(machineName: string): string | null {
  const fitted = machineName.trim().slice(0, HOST_DISPLAY_LABEL_MAX_LENGTH).trim();
  return fitted.length > 0 ? fitted : null;
}

export function buildHostClaimInput(input: {
  installationId: string;
  existingConfig: DaemonHostConfig | null;
  label?: string;
}): HostClaimOrCreateInput {
  // A label the caller passed explicitly is left alone so an over-long
  // one fails loudly at its source instead of being silently reshaped.
  const label = input.label ?? defaultClaimLabel(hostname());
  return HostClaimOrCreateInputSchema.parse({
    installation_id: input.installationId,
    ...(label !== null ? { label } : {}),
    ...(input.existingConfig ? { current_host_id: input.existingConfig.host_id } : {}),
  });
}

/** Normalize a renderer-supplied path to its pathname, stripping
 *  query strings and fragments. The renderer hands us strings like
 *  `/api/hosts/<id>/rotate-token?x=1` or `.../revoke#frag`; the
 *  pathname is what the backend routes against, so all route matching
 *  MUST be done against the pathname rather than the raw string.
 *
 *  This helper is intentionally lossy and does NOT validate the
 *  input — anything `new URL(input, base)` can resolve becomes a
 *  pathname (including absolute URLs like `http://evil/api/x` and
 *  bare strings like `not-a-path`). Callers that need to reject
 *  non-relative input (e.g. {@link assertApiProxyPath}) must run a
 *  raw check on the original string FIRST. */
export function apiProxyPathname(rawPath: string): string {
  try {
    return new URL(rawPath, "http://silverhand.local").pathname;
  } catch {
    return rawPath;
  }
}

export function isHostRevokeApiPath(path: string): boolean {
  return /^\/api\/hosts\/[^/]+\/revoke$/.test(apiProxyPathname(path));
}

/** Routes that the desktop main process owns end-to-end and that
 *  must NEVER be reachable through the generic renderer proxy
 *  (`backend:request` / `backend:upload`):
 *
 *  - `claim-or-create` and `rotate-token` responses carry cleartext
 *    `host_token` bytes that belong in `computer-binding.json`, not in
 *    any value the renderer can read.
 *
 *  `POST /api/hosts/:id/revoke` is intentionally allowed through the
 *  generic proxy: its response carries only `{ host: HostDto }` (no
 *  secret token bytes), and `proxyBackendRequest` reconciles local
 *  binding cleanup via `reconcileRevokedLocalHost` on success.
 *
 *  GET `/api/hosts` is likewise allowed — it is owner-filtered
 *  server-side and returns no token.
 *
 *  IMPORTANT: matching is done against the normalized pathname (no
 *  query, no fragment). A naive `endsWith('/rotate-token')` against
 *  the raw input would let `/api/hosts/<id>/rotate-token?x=1` slip
 *  past, and the renderer could then receive cleartext `host_token`
 *  bytes via the generic proxy. */
function isMainManagedHostPath(path: string): boolean {
  const pathname = apiProxyPathname(path);
  if (pathname === apiPaths.hostClaimOrCreate) return true;
  if (pathname.startsWith("/api/hosts/") && pathname.endsWith("/rotate-token")) return true;
  return false;
}

/** Gate applied to every renderer-issued `backend:request` /
 *  `backend:upload` proxy call. Two layers:
 *
 *  1. RAW startsWith `/api/`. This rejects absolute URLs
 *     (`http://evil.example/api/x`) and protocol-relative URLs
 *     (`//evil.example/api/x`) before any normalization happens.
 *     Without this layer, `apiProxyPathname()` would happily extract
 *     `/api/x` from an attacker-controlled origin, the deny-list
 *     would miss because the path isn't in the main-managed set, and
 *     `backendUrl()` (which uses `new URL(path, backendBase)` —
 *     `new URL('http://evil/api/x', base)` keeps the evil origin)
 *     would then forward the user's session bearer to the
 *     attacker's host.
 *  2. Main-managed deny-list (`isMainManagedHostPath`). After the
 *     raw gate accepts only relative `/api/...` strings, this
 *     normalizes the pathname (stripping `?` and `#`) and rejects
 *     claim / rotate so the renderer can never read cleartext
 *     `host_token` bytes through the generic proxy. */
export function assertApiProxyPath(path: string): void {
  if (!path.startsWith("/api/")) {
    throw new Error(`desktop backend proxy only accepts /api/* paths: ${path}`);
  }
  if (isMainManagedHostPath(path)) {
    throw new Error(`desktop backend proxy refuses main-managed host route: ${path}`);
  }
}

export function applyRotateSideEffects(input: {
  daemonConfigPath: string;
  serverUrl: string;
  hostId: string;
  hostToken: string;
}): void {
  const existing = readDaemonHostConfig(input.daemonConfigPath);
  writeDaemonHostConfig(input.daemonConfigPath, {
    server_url: input.serverUrl,
    host_id: input.hostId,
    host_token: input.hostToken,
    // Preserve when present; omit (-> undefined in JSON / absent in
    // the on-disk file) when the current config doesn't have it. The
    // 5b fingerprint encoding keeps `<none>` and explicit values in
    // distinct buckets.
    ...(existing?.profile_version !== undefined
      ? { profile_version: existing.profile_version }
      : {}),
    // Preserve the local/package insecure-remote opt-in across token
    // rotation. Rotate refreshes only the host token; dropping this
    // field would make a daemon attached to an explicitly allowed
    // http:// remote start rejecting the same config on the next
    // reload/restart.
    ...(existing?.allow_insecure_remote === true ? { allow_insecure_remote: true } : {}),
  });
}

/** Reconcile local daemon-config when a host is revoked. Returns
 *  `'cleared'` when the revoked host id matches the desktop's current
 *  local-host binding (config dropped), `'unchanged'` otherwise. */
export function applyRevokeSideEffects(input: {
  daemonConfigPath: string;
  hostId: string;
}): "cleared" | "unchanged" {
  const existing = readDaemonHostConfig(input.daemonConfigPath);
  if (existing?.host_id !== input.hostId) return "unchanged";
  removeDaemonHostConfig(input.daemonConfigPath);
  return "cleared";
}

function writeSecretFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, content, { mode: 0o600 });
    renameSync(tmp, path);
    chmodSync(path, 0o600);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort cleanup only.
    }
    throw err;
  }
}
