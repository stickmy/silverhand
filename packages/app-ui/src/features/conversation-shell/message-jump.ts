import type { AppSection } from "@/components/layout/nav-rail";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import type { DirectPairAuthority } from "@/features/app-shell/chat-place-restore";
import {
  resolveJumpNav,
  resolveJumpRoute,
  jumpBasePath,
} from "@/features/conversation-shell/model/message-jump-nav";
import { paneUrl } from "@/router";
import {
  getArtifactViewerUiState,
  setArtifactViewerUiState,
} from "@/features/artifacts/model/comment-draft-cache";

export interface MessageJumpEnvironment {
  section: AppSection;
  pairs: DirectPairAuthority;
  resolveWorkspace: (workspaceId: string | undefined, conversationId: string) => string | null;
  prime: (target: MessageJumpTarget) => void;
  navigate: (url: string, options?: { replace?: boolean }) => void;
}

export function executeMessageJump(
  target: MessageJumpTarget,
  env: MessageJumpEnvironment,
): boolean {
  if (target.preserveSidePanel && !target.threadRootId) {
    env.prime(target);
    return false;
  }

  const decision = resolveJumpNav({
    hasWorkspaceCoordinate: !!target.workspaceId,
    channelId: target.channelId,
    pairs: env.pairs,
  });
  if (decision === "fail-closed") {
    return false;
  }

  const route = resolveJumpRoute({
    decision,
    channelId: target.channelId,
    navWorkspaceId: env.resolveWorkspace(target.workspaceId, target.channelId),
    threadRootId: target.threadRootId,
  });
  if (!route) {
    return false;
  }

  if (target.artifactId) {
    if (target.openArtifactComments) {
      const cur = getArtifactViewerUiState(target.artifactId);
      setArtifactViewerUiState(target.artifactId, {
        ...cur,
        commentsOpen: true,
        commentsTab: "open",
      });
    }
    const url = paneUrl(jumpBasePath(env.section, route), [
      { kind: "files", of: target.channelId, attachment: null, artifact: target.artifactId },
    ]);
    if (target.replace) {
      env.navigate(url, { replace: true });
    } else {
      env.navigate(url);
    }
    return true;
  }

  env.prime(target);
  const url = paneUrl(
    jumpBasePath(env.section, route),
    route.threadRootId
      ? [{ kind: "threads", of: target.channelId, thread: route.threadRootId }]
      : [],
  );
  if (target.replace) {
    env.navigate(url, { replace: true });
  } else {
    env.navigate(url);
  }
  return true;
}
