// AUTO-SPLIT from the former monolithic api/dto.ts (#task:963).
// Bounded context: server. Re-exported via api/index.ts → @silverhand/shared.
import { z } from 'zod';
import { DesktopApiAdvertisementSchema } from '../desktop-server-api-epoch.js';

export const BindAddressScopeSchema = z.enum(['loopback', 'lan', 'public']);
export type BindAddressScope = z.infer<typeof BindAddressScopeSchema>;

/**
 * Capabilities this server offers. Discovery only: every route still enforces its
 * own. Absent on older servers; read through {@link serverFeatures}.
 */
export const ServerFeaturesSchema = z.object({
  signup_enabled: z.boolean().optional(),
  password_recovery_enabled: z.boolean().optional(),
  account_deletion_enabled: z.boolean().optional(),
});
export type ServerFeatures = z.infer<typeof ServerFeaturesSchema>;

export const ServerInfoSchema = z.object({
  /** Kept for clients that predate `features`. */
  signup_enabled: z.boolean(),
  features: ServerFeaturesSchema.optional(),
  /**
   * Exact outbound daemon protocol version accepted by this server build.
   *
   * The websocket handshake is exact-version gated, so desktop can compare
   * this value with the protocol compiled into its bundled daemon and explain
   * a required upgrade before an agent action fails. Optional on receive so a
   * new desktop can still connect to a server build that predates this field;
   * production servers emit it unconditionally.
   */
  outbound_protocol_version: z.number().int().nonnegative().optional(),
  /**
   * Classification of the address the standalone /
   * embedded backend is bound to, so desktop and ops tooling can
   * read "signup_enabled + bind_address_scope" together
   * programmatically.
   *
   *   - 'loopback' — `127.0.0.1` / `::1` / `localhost`. Embedded
   *     backend's default. No external reachability.
   *   - 'lan' — RFC1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16),
   *     link-local (169.254/16, fe80::/10), unique-local IPv6
   *     (fc00::/7), or an mDNS `*.local` name. Reachable from
   *     hosts on the same network but not the public internet.
   *   - 'public' — anything else: a public IP, a globally
   *     resolvable DNS name, or a wildcard bind (`0.0.0.0` / `::`)
   *     because the latter exposes whichever interfaces the host
   *     has, including public ones. The conservative classification
   *     for wildcards (Cindy D4.a invariant: never under-state
   *     exposure scope in a field used to gate a warning).
   *
   * Optional in the schema for backward compat — older standalone
   * builds without the field still parse — but production
   * `/api/server/info` MUST populate it.
   */
  bind_address_scope: BindAddressScopeSchema.optional(),
  /**
   * #task:1761 — desktop↔server application API epoch advertisement
   * (`current_epoch` + `minimum_client_epoch`). The discovery half of the
   * safe-version-skew contract: an epoch-aware desktop compares this against
   * its own compiled range BEFORE issuing business requests and renders a
   * typed upgrade gate on mismatch. Optional on receive so a new desktop can
   * parse a pre-epoch server's response (classified as server epoch 0 during
   * the symmetric bootstrap); epoch-aware servers emit it unconditionally.
   * Enforcement does NOT rely on this field — the REST middleware and WS
   * admission are the authoritative gates. See docs/desktop-server-api-epoch.md.
   */
  desktop_api: DesktopApiAdvertisementSchema.optional(),
  /**
   * Maximum allowed byte size per uploaded attachment, configured server-side
   * (`SILVERHAND_MAX_ATTACHMENT_BYTES`, default 20 MiB). Optional in the schema
   * for backward compatibility with older servers; current servers emit it
   * unconditionally. Discovery only: upload endpoints remain authoritative.
   */
  max_attachment_bytes: z.number().int().positive().optional(),
  /**
   * Maximum aggregate attachment bytes accepted in a direct-pair first-send
   * multipart request. Optional for compatibility with older servers; current
   * servers derive and emit it unconditionally from the attachment config.
   */
  max_first_send_attachment_bytes: z.number().int().positive().optional(),
});
export type ServerInfo = z.infer<typeof ServerInfoSchema>;

/** Resolves capabilities, falling back to the legacy field; unknown means off. */
export function serverFeatures(info: ServerInfo): Required<ServerFeatures> {
  return {
    signup_enabled: info.features?.signup_enabled ?? info.signup_enabled,
    password_recovery_enabled: info.features?.password_recovery_enabled ?? false,
    account_deletion_enabled: info.features?.account_deletion_enabled ?? false,
  };
}
