import { paneChrome } from "@/components/layout/pane-chrome";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { iconMarkup, useNativeBarPlatform } from "@/components/layout/native-page-bar";
import { useCompactLayout } from "@/navigation/layout";
import {
  BellIcon,
  BellOffIcon,
  DownloadIcon,
  EditIcon,
  ExpandIcon,
  FolderIcon,
  LayersIcon,
  LockIcon,
  MoreIcon,
  UnlockIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { ArtifactCommentsDrawer } from "./artifact-comments-drawer";
import {
  ARTIFACT_ACTION_BUTTON_CLASS,
  ArtifactControlsStrip,
  ArtifactViewerBody,
  useArtifactViewer,
} from "./channel-artifact-tab";
import { RenameArtifactDialog } from "./rename-artifact-dialog";

/**
 * An artifact previewed in the right side panel beside the conversation,
 * mirroring `AttachmentSidePanel`. Expand hands the preview to a main-pane
 * tab and is withheld on compact, where this panel already fills the screen.
 */
export function ArtifactSidePanel({
  artifactId,
  directory,
  onClose,
  onBack,
  onExpand,
}: {
  artifactId: string;
  directory?: ComposerDirectory;
  onClose: () => void;
  /** Returns to the channel's Artifacts list inside the same pane. */
  onBack?: () => void;
  onExpand?: (artifact: { id: string; title: string }) => void;
}): JSX.Element {
  const compact = useCompactLayout();
  const compactNativeBar = useNativeBarPlatform();
  const viewer = useArtifactViewer(artifactId);
  const { detail, activeVersion } = viewer;

  const title = detail?.title ?? t("conversationShell.artifacts");
  const expand =
    !compact && onExpand && detail ? () => onExpand({ id: detail.id, title: detail.title }) : null;

  const nativeBarActions = compactNativeBar
    ? detail
      ? [
          [
            {
              id: "files",
              label: t("conversationShell.artifactFilesCount", {
                count: detail.files.length,
              }),
              icon: iconMarkup(FolderIcon),
              selected: viewer.mode === "files",
            },
            {
              id: "rename",
              label: t("conversationShell.artifactRename"),
              icon: iconMarkup(EditIcon),
            },
            {
              id: "download",
              label: t("messages.download"),
              icon: iconMarkup(DownloadIcon),
            },
            {
              id: "follow",
              label: viewer.following
                ? t("conversationShell.artifactFollowing")
                : t("conversationShell.artifactFollow"),
              icon: iconMarkup(viewer.following ? BellIcon : BellOffIcon),
              selected: viewer.following,
            },
            {
              id: "settle",
              label:
                detail.status === "settled"
                  ? t("conversationShell.artifactReopen")
                  : t("conversationShell.artifactSettle"),
              icon: iconMarkup(detail.status === "settled" ? UnlockIcon : LockIcon),
            },
          ],
        ]
      : []
    : expand
      ? [
          [
            {
              id: "expand",
              label: t("conversationShell.openInMainPane"),
              icon: iconMarkup(ExpandIcon),
            },
          ],
        ]
      : [];

  return (
    <aside
      data-panel="side"
      data-pane="artifact"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={paneChrome}
    >
      <SidePanelHeader
        onClose={onClose}
        onBack={onBack}
        nativeIdentity={{ kind: "glyph", icon: iconMarkup(LayersIcon) }}
        nativeFloating={false}
        nativeBar={{
          title,
          titleAction: null,
          actions: nativeBarActions,
          overflow:
            compactNativeBar && detail
              ? { label: t("conversationShell.more"), icon: iconMarkup(MoreIcon) }
              : undefined,
          tabs: null,
          addTabs: null,
        }}
        nativeHandlers={{
          action: ({ id }) => {
            if (id === "expand") {
              expand?.();
            } else if (id === "rename") {
              viewer.openRename();
            } else if (id === "files") {
              if (viewer.commentsOpen) {
                viewer.setCommentsOpen(false);
                viewer.setMode("files");
              } else {
                viewer.toggleFilesView();
              }
            } else if (id === "download") {
              viewer.downloadArtifact();
            } else if (id === "follow") {
              viewer.toggleFollow();
            } else if (id === "settle") {
              viewer.toggleSettle();
            }
          },
        }}
        actions={
          expand ? (
            <button
              type="button"
              onClick={expand}
              data-sticker
              data-sticker-size="md"
              data-sticker-tone="neutral"
              className={ARTIFACT_ACTION_BUTTON_CLASS}
              aria-label={t("conversationShell.openInMainPane")}
              title={t("conversationShell.openInMainPane")}
            >
              <ExpandIcon className="size-3.5" aria-hidden />
            </button>
          ) : undefined
        }
      >
        <SidePanelHeaderTitle
          icon={<LayersIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />}
          title={title}
        />
      </SidePanelHeader>

      {viewer.commentsOpen && detail && activeVersion ? (
        <ArtifactCommentsDrawer
          key={detail.id}
          artifactId={detail.id}
          conversationId={detail.home_conversation_id}
          workspaceId={detail.workspace_id}
          composerDirectory={directory}
          activeVersion={activeVersion}
          pendingAnchor={viewer.pendingAnchor}
          onClearPendingAnchor={viewer.clearPendingAnchor}
          onSelectAnchor={(anchor) => viewer.highlightAnchor(anchor, true)}
          activeTab={viewer.commentsTab}
          onTabChange={viewer.setCommentsTab}
          onBack={() => viewer.setCommentsOpen(false)}
          compact
        />
      ) : (
        <>
          <ArtifactControlsStrip viewer={viewer} compact hideMoreMenu={compactNativeBar} />
          <ArtifactViewerBody viewer={viewer} compact composerDirectory={directory} />
        </>
      )}
      {detail ? (
        <RenameArtifactDialog
          open={viewer.renameOpen}
          onOpenChange={viewer.setRenameOpen}
          artifactId={detail.id}
          currentTitle={detail.title}
        />
      ) : null}
    </aside>
  );
}
