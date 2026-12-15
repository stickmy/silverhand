import type { DaemonFatalExitInfo } from "@silverhand/host";
import type { LocalHostClaimStatus } from "./local-host-claim.js";

export function applyFatalExitToClaim(
  current: LocalHostClaimStatus,
  info: Pick<DaemonFatalExitInfo, "kind">,
): LocalHostClaimStatus {
  // A handshake failure does not imply that the crash budget was exhausted.
  if (info.kind !== "restart_budget_exhausted") {
    return current;
  }
  return { status: "failed", hostId: current.hostId };
}
