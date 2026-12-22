import { createContext, useContext } from "react";
import type { InviteJoinedSummary, InvitePreviewDto } from "@silverhand/shared";

export interface PendingInviteState {
  code: string;
  serverUrl: string | null;
  preview: InvitePreviewDto | null;
}

export interface InviteCoordinatorContextValue {
  pendingInvite: PendingInviteState | null;
  openJoinByLinkDialog: (initialRaw?: string) => void;
  clearPendingInvite: () => void;
  recordJoinedInvite: (summary: InviteJoinedSummary) => void;
  consumeJoinedNavigation: () => InviteJoinedSummary | null;
  joinedNavigationVersion: number;
}

export const InviteCoordinatorContext = createContext<InviteCoordinatorContextValue | null>(null);

export function useInviteCoordinator(): InviteCoordinatorContextValue {
  const ctx = useContext(InviteCoordinatorContext);
  if (!ctx) {
    throw new Error("useInviteCoordinator must be used within InviteCoordinatorProvider");
  }
  return ctx;
}

export function useOptionalInviteCoordinator(): InviteCoordinatorContextValue | null {
  return useContext(InviteCoordinatorContext);
}
