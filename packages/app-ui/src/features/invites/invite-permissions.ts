import type { WorkspaceRole } from "@silverhand/shared";

/** Workspace owners and admins may create, edit, and revoke project invite links. */
export function canManageWorkspaceInvites(role: WorkspaceRole | null): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Channel invite links enroll non-members into the parent project as well as the channel,
 * so creation/management aligns with workspace governance (`owner` / `admin`) on active,
 * open-roster workspace channels.
 */
export function canManageChannelInvites(
  role: WorkspaceRole | null,
  channel?: {
    placement_kind?: string | null;
    roster_policy?: string | null;
    archived_at?: number | null;
    closed_at?: number | null;
  } | null,
): boolean {
  if (!canManageWorkspaceInvites(role)) return false;
  if (!channel) return true;
  if (channel.placement_kind && channel.placement_kind !== "workspace") return false;
  if (channel.roster_policy && channel.roster_policy !== "open") return false;
  if (channel.archived_at !== undefined && channel.archived_at !== null) return false;
  if (channel.closed_at !== undefined && channel.closed_at !== null) return false;
  return true;
}
