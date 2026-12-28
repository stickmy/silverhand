import { paneChrome } from "@/components/layout/pane-chrome";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { iconMarkup } from "@/components/layout/native-page-bar";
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
  ThreadIcon,
  UnlockIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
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
  onClose,
  onBack,
  onExpand,
}: {
  artifactId: string;
  onClose: () => void;
  /** Returns to the channel's Artifacts list inside the same pane. */
  onBack?: () => void;
  onExpand?: (artifact: { id: string; title: string }) => void;
}): JSX.Element {
  const compact = useCompactLayout();
  const viewer = useArtifactViewer(artifactId);
  const { detail, activeVersion } = viewer;

  const title = detail?.title ?? t("conversationShell.artifacts");
  const subtitle = detail ? `#${detail.artifact_number}` : undefined;
  const expand =
    !compact && onExpand && detail ? () => onExpand({ id: detail.id, title: detail.title }) : null;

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
          subtitle,
          titleAction: null,
          actions: detail
            ? [
                [
                  {
                    id: "comments",
                    label: t("conversationShell.artifactComments"),
                    icon: iconMarkup(ThreadIcon),
                    selected: viewer.commentsOpen,
                  },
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
            : [],
          tabs: null,
          addTabs: null,
        }}
        nativeHandlers={{
          action: ({ id }) => {
            if (id === "comments") {
              viewer.toggleComments();
            } else if (id === "rename") {
              viewer.openRename();
            } else if (id === "files") {
              viewer.toggleFilesView();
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
          subtitle={
            subtitle ? <span className="font-mono tabular-nums">{subtitle}</span> : undefined
          }
        />
      </SidePanelHeader>

      {viewer.commentsOpen && detail && activeVersion ? (
        <ArtifactCommentsDrawer
          key={detail.id}
          artifactId={detail.id}
          conversationId={detail.home_conversation_id}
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
          <ArtifactControlsStrip viewer={viewer} compact />
          <ArtifactViewerBody viewer={viewer} compact />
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
