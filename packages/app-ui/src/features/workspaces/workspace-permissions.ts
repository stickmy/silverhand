import type { WorkspaceRole } from "@silverhand/shared";

/**
 * Renderer mirror of the backend workspace-governance gates (`canGovernWorkspace`
 * and per-verb member gates in `routes/workspaces.ts` + `application/delete-workspace.ts`).
 * Authorization itself stays server-side — hiding a control is never the boundary;
 * these predicates only decide which affordances the Workspace Settings UI renders
 * across both Web dialogs and iOS native sheets.
 *
 * FAIL-CLOSED by construction: a `null` role — the viewer is not a member, OR
 * the members query has not resolved yet — gets the least privilege, so the UI
 * never renders a writable control it then has to retract once the real role
 * arrives (#task:1772).
 */

/** Rename is admin-or-owner (the `'admin'` threshold — owner outranks admin). */
export function canRenameWorkspace(role: WorkspaceRole | null): boolean {
  return role === "owner" || role === "admin";
}

/** Archive and Delete are both owner-only — the two lifecycle writes share one
 *  backend gate, so they share one predicate here. */
export function canManageWorkspaceLifecycle(role: WorkspaceRole | null): boolean {
  return role === "owner";
}

/** Leave is self-removal: any non-owner member removes themselves (member ∨ admin). */
export function canLeaveWorkspace(role: WorkspaceRole | null): boolean {
  return role === "member" || role === "admin";
}

/** Any workspace member may enroll their own agents (`scope=owned`). */
export function canAddOwnWorkspaceAgents(role: WorkspaceRole | null): boolean {
  return role !== null;
}

/** Adding human members requires admin or owner. */
export function canAddWorkspaceHumans(role: WorkspaceRole | null): boolean {
  return role === "owner" || role === "admin";
}

/** Removing human members is owner-only. */
export function canRemoveWorkspaceHumans(role: WorkspaceRole | null): boolean {
  return role === "owner";
}

/** Whether this viewer may remove THIS human row (owner-only, and never the owner row). */
export function canRemoveWorkspaceHumanMember(
  viewerRole: WorkspaceRole | null,
  targetRole: WorkspaceRole,
): boolean {
  return canRemoveWorkspaceHumans(viewerRole) && targetRole !== "owner";
}

/** Reassigning human roles and transferring ownership is owner-only. */
export function canManageWorkspaceHumanRoles(role: WorkspaceRole | null): boolean {
  return role === "owner";
}

/** Whether this viewer may change THIS human row's role or transfer ownership to them. */
export function canEditWorkspaceHumanRole(
  viewerRole: WorkspaceRole | null,
  targetRole: WorkspaceRole,
): boolean {
  return canManageWorkspaceHumanRoles(viewerRole) && targetRole !== "owner";
}

/**
 * Whether this viewer may remove THIS agent from the workspace — the mirror of
 * `DELETE /api/workspaces/:id/members/:agentId` (#task:1683):
 *  - `admin`/`owner` govern the whole agent roster;
 *  - any member may retract an agent they created (`scope=owned`).
 */
export function canRemoveWorkspaceAgent(
  viewerRole: WorkspaceRole | null,
  ownedAgentIds: ReadonlySet<string>,
  agentId: string,
): boolean {
  if (viewerRole === null) return false;
  if (viewerRole === "owner" || viewerRole === "admin") return true;
  return ownedAgentIds.has(agentId);
}

export interface WorkspacePermissions {
  canRename: boolean;
  canManageLifecycle: boolean;
  canLeave: boolean;
  canAddOwnAgents: boolean;
  canAddHumans: boolean;
  canRemoveHumans: boolean;
  canAddAny: boolean;
  canManageHumanRoles: boolean;
}

export function projectWorkspacePermissions(role: WorkspaceRole | null): WorkspacePermissions {
  const canAddOwnAgents = canAddOwnWorkspaceAgents(role);
  const canAddHumans = canAddWorkspaceHumans(role);
  return {
    canRename: canRenameWorkspace(role),
    canManageLifecycle: canManageWorkspaceLifecycle(role),
    canLeave: canLeaveWorkspace(role),
    canAddOwnAgents,
    canAddHumans,
    canRemoveHumans: canRemoveWorkspaceHumans(role),
    canAddAny: canAddOwnAgents || canAddHumans,
    canManageHumanRoles: canManageWorkspaceHumanRoles(role),
  };
}
