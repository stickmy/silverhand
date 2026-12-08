import type { WorkspaceRole } from "@silverhand/shared";

/**
 * Whether this viewer may put someone OTHER than their own agents on a
 * conversation roster — every human, and agents somebody else created. That
 * half of `addConversationMember` is workspace `admin` governance (#task:1683);
 * the own-agent half needs no role at all, only membership of the conversation.
 */
export function canAddForeignConversationMembers(viewerRole: WorkspaceRole | null): boolean {
  return viewerRole === "owner" || viewerRole === "admin";
}
