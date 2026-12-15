import type { HostDto } from "@silverhand/shared";

/**
 * The lifecycle/credential actions the Computer Detail page exposes:
 *
 *   - `connection` — user-managed (`user_invite`) only: generate a new
 *     reveal-once connection command (rotate connect token) or disconnect
 *     the live WS without touching credentials.
 *   - `delete`     — owned user-managed (`user_invite`) and app-managed
 *     (`app_install`) computers share one unified hard-delete flow with
 *     agent impact preview and cascade confirmation.
 */
export type ComputerAction = "connection" | "delete";

export interface ComputerActionsInput {
  host: HostDto;
  /** The viewer's user id, or `null` while unauthenticated. */
  viewerId: string | null;
}

export interface ComputerActionsResult {
  readonly connection: boolean;
  readonly delete: boolean;
}

const NONE: ComputerActionsResult = Object.freeze({
  connection: false,
  delete: false,
});

/**
 * Decide which mutation actions the Computer Detail page renders for
 * a given host. Pure — testable without React.
 *
 * Invariants:
 *   - A viewer who does not own the host gets no mutations.
 *   - `user_invite` computers expose `connection` and `delete`.
 *   - `app_install` computers expose `delete` (no connection command).
 *   - `system` and any unknown `provisioning_source` fail closed to `NONE`.
 */
export function computerActions(input: ComputerActionsInput): ComputerActionsResult {
  const { host, viewerId } = input;

  const owns = viewerId !== null && host.creator_user_id === viewerId;
  if (!owns) return NONE;

  if (host.provisioning_source === "user_invite") {
    return { connection: true, delete: true };
  }
  if (host.provisioning_source === "app_install") {
    return { connection: false, delete: true };
  }
  return NONE;
}
