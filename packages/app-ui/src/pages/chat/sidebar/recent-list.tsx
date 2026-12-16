import {
  forwardRef,
  useMemo,
  useState,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import type { AgentDto } from "@silverhand/shared";
import { cn } from "@/lib/cn";
import { AVATAR_PX } from "@/components/avatar-scale";
import { LockIcon, PlusIcon, SettingsIcon, StarIcon, ThreadIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { WorkspaceIcon } from "@/components/workspace-icon";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { MutedMarker, UnreadBadge } from "@/components/layout/sidebar-shared";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { collectCounterpartAvatarSources } from "@/features/direct-pairs/counterpart-presentation";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { AuthorAvatarView } from "@/features/messages/components/author-avatar-view";
import { ChannelAvatar } from "@/features/conversations/components/channel-avatar";
import { useArchiveChannel, useStarChannel } from "@/features/workspaces/hooks";
import { useSetDirectPairHidden } from "@/features/direct-pairs/hooks";
import { AppContextMenu } from "@/components/menus/app-context-menu";
import { DirectPairCloseButton, DirectPairStarMenuItem } from "./direct-messages-panel";
import { useNav } from "@/router";
import { ChannelRowMenuItems } from "./channel-row-menu-items";
import { ProjectFilterStrip } from "./project-filter-strip";
import { UnreadEmptyState } from "./unread-empty-state";
import { WorkspaceContextMenu } from "./workspace-context-menu";
import type { WorkspaceItem } from "./workspaces-panel";
import { canLeaveWorkspaceRow, canMuteWorkspace } from "../model/tree-sections";
import type { RecentRow } from "../model/recent-list-rows";
import { useRecentRows } from "../model/use-recent-rows";
import { filterUnreadRows } from "../model/use-sidebar-unread-filter";
import { useCoarsePointer } from "@/navigation/layout";
import { t } from "@/lib/i18n";

/**
 * The Recent sidebar: the rows `recentRowsOf` composes, with the project filter
 * and the focused project's entries pinned above them.
 */
export function RecentList(props: {
  workspaces: readonly WorkspaceItem[];
  selectedConversationId: string | null;
  unreadOnly?: boolean;
  onShowAll?: () => void;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  onSelectDirectPair: (conversationId: string) => void;
  /** Opens a thread reply where it was written. */
  onOpenThread: (target: {
    workspaceId: string | null;
    conversationId: string;
    threadRootId: string;
    messageId: string;
  }) => void;
  onCreateChannel: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
}): JSX.Element {
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  const nav = useNav();
  const setDirectPairHidden = useSetDirectPairHidden();

  const liveWorkspaces = useMemo(
    () => props.workspaces.filter((w) => !w.archived),
    [props.workspaces],
  );
  const focusedWorkspace =
    liveWorkspaces.find((w) => w.id === workspaceFilter) ??
    (liveWorkspaces.length === 1 ? liveWorkspaces[0]! : null);
  const { rows: visible, loading } = useRecentRows(liveWorkspaces, workspaceFilter);
  const unreadOnly = props.unreadOnly === true;
  const hasLoudUnread = useMemo(() => visible.some((row) => row.badge?.tier === "loud"), [visible]);
  const displayed = useMemo(
    () =>
      filterUnreadRows(visible, {
        unreadOnly,
        badgeOf: (row) => row.badge,
        isSelected: (row) => row.id === props.selectedConversationId,
      }),
    [visible, unreadOnly, props.selectedConversationId],
  );

  const { agents, users } = useMemo(
    () =>
      collectCounterpartAvatarSources(
        displayed.flatMap((row) => (row.kind === "direct" ? [{ counterpart: row.endpoint }] : [])),
      ),
    [displayed],
  );
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);
  const humanAvatarUrls = useUserAvatarObjectUrls(users);

  return (
    <>
      {/* Pinned while the list scrolls: the project filter stays in reach. */}
      {liveWorkspaces.length > 1 || focusedWorkspace ? (
        <div data-recent-filter className="sticky top-0 z-10 shrink-0 bg-(--pane-bg) pb-2">
          {liveWorkspaces.length > 1 ? (
            <div className="flex items-center gap-1">
              <ProjectFilterStrip
                workspaces={liveWorkspaces}
                value={workspaceFilter}
                onChange={setWorkspaceFilter}
                agentsById={props.agentsById}
                ownerAgentAvatarUrls={props.ownerAgentAvatarUrls}
              />
            </div>
          ) : null}
          {/* The list has no project header, so the project in focus carries its
              own entries here, where the filter put it. */}
          {focusedWorkspace ? (
            <ProjectBar
              workspace={focusedWorkspace}
              agentsById={props.agentsById}
              ownerAgentAvatarUrls={props.ownerAgentAvatarUrls}
              onCreateChannel={() => props.onCreateChannel(focusedWorkspace.id)}
              onOpenSettings={
                isAgentSpace(focusedWorkspace)
                  ? undefined
                  : () => props.onOpenWorkspaceSettings(focusedWorkspace.id)
              }
            />
          ) : null}
        </div>
      ) : null}

      {loading ? <SidebarRowsSkeleton label={t("chat.loadingConversations")} /> : null}

      <ul className="flex flex-col">
        {displayed.map((row, index) => {
          const isSelected = row.id === props.selectedConversationId;
          const handleCloseDirect =
            row.kind === "direct"
              ? () => {
                  if (isSelected) nav.toChat();
                  setDirectPairHidden.mutate({ conversationId: row.id, hidden: true });
                }
              : undefined;
          return (
            <li key={row.id}>
              <RecentRowMenu row={row} onCloseDirect={handleCloseDirect}>
                <RecentRow
                  row={row}
                  selected={isSelected}
                  divider={
                    index < displayed.length - 1 &&
                    !isSelected &&
                    displayed[index + 1]!.id !== props.selectedConversationId
                  }
                  agentAvatarUrls={agentAvatarUrls}
                  humanAvatarUrls={humanAvatarUrls}
                  onCloseDirect={handleCloseDirect}
                  onSelect={() => {
                    const workspaceId = row.kind === "channel" ? row.workspaceId : null;
                    if (row.thread) {
                      props.onOpenThread({
                        workspaceId,
                        conversationId: row.id,
                        threadRootId: row.thread.rootId,
                        messageId: row.thread.messageId,
                      });
                      return;
                    }
                    if (row.kind === "channel") {
                      props.onSelectChannel(row.id, row.workspaceId);
                    } else {
                      props.onSelectDirectPair(row.id);
                    }
                  }}
                />
              </RecentRowMenu>
            </li>
          );
        })}
      </ul>

      {unreadOnly && !loading && !hasLoudUnread && props.onShowAll ? (
        <UnreadEmptyState hasSelectedRow={displayed.length > 0} onShowAll={props.onShowAll} />
      ) : null}
    </>
  );
}

/** The project in focus, named the way the tree's project row names it, with the
 *  entries that row carries. */
function ProjectBar(props: {
  workspace: WorkspaceItem;
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
  onCreateChannel: () => void;
  onOpenSettings?: () => void;
}): JSX.Element {
  return (
    <WorkspaceContextMenu
      workspaceId={props.workspace.id}
      onCreateChannel={props.onCreateChannel}
      onOpenSettings={props.onOpenSettings}
      muteWorkspaceId={canMuteWorkspace(props.workspace) ? props.workspace.id : null}
      leaveWorkspace={
        canLeaveWorkspaceRow(props.workspace)
          ? { id: props.workspace.id, name: props.workspace.name }
          : null
      }
      trigger={
        <div className="mt-2 flex h-7 items-center gap-2 pl-2">
          <WorkspaceIcon
            ownerAgentId={props.workspace.owner_agent_id}
            agentsById={props.agentsById}
            ownerAgentAvatarUrls={props.ownerAgentAvatarUrls}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">
            {props.workspace.name}
          </span>
          <div className="flex shrink-0 items-center">
            <ProjectBarButton label={t("chat.newChannel")} onClick={props.onCreateChannel}>
              <PlusIcon className="size-4" />
            </ProjectBarButton>
            {props.onOpenSettings ? (
              <ProjectBarButton label={t("chat.projectSettings")} onClick={props.onOpenSettings}>
                <SettingsIcon className="size-4" />
              </ProjectBarButton>
            ) : null}
          </div>
        </div>
      }
    />
  );
}

function ProjectBarButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className="size-7 text-text-muted hover:text-text-primary"
    >
      {props.children}
    </Button>
  );
}

interface RecentRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> {
  row: RecentRow;
  selected: boolean;
  /** A hairline under the text column, as in a native chat list; dropped next to
   *  the selected row, whose fill already separates it. */
  divider: boolean;
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
  onCloseDirect?: () => void;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}

// Forwards the ref and the menu trigger's handlers to the outer container,
// which keeps the hover close button a valid sibling (never nested buttons).
const RecentRow = forwardRef<HTMLDivElement, RecentRowProps>(function RecentRow(
  { row, selected, divider, agentAvatarUrls, humanAvatarUrls, onCloseDirect, onSelect, ...rest },
  ref,
) {
  // A touch list takes iOS list proportions, wide or not: a larger picture and
  // type, no hairlines, and unread told by weight with a number only when it
  // is loud.
  const compact = useCoarsePointer();
  const unread = row.badge !== null;
  const counterpart = row.kind === "direct" ? row.counterpart : null;
  const title = row.title;

  return (
    <div
      {...rest}
      ref={ref}
      data-row-selected={selected || undefined}
      className={cn(
        "group/recentrow sidebar-row-border relative flex w-full items-stretch border",
        compact ? "h-[72px]" : "h-14",
        selected
          ? "navigation-row border-transparent bg-bg-selected text-text-selected"
          : "navigation-row border-transparent text-text-secondary hover:bg-bg-nav-hover hover:text-text-primary",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "flex min-w-0 flex-1 items-center px-2 text-left",
          compact ? "gap-3" : "gap-2.5",
        )}
      >
        <span
          data-recent-avatar
          className={cn(
            "flex shrink-0 items-center justify-center",
            compact ? "size-12" : "size-9",
          )}
        >
          {counterpart ? (
            <AuthorAvatarView
              avatar={counterpart.avatar}
              size={compact ? AVATAR_PX["2xl"] : AVATAR_PX.lg}
              label={counterpart.label}
              agentAvatarUrls={agentAvatarUrls}
              humanAvatarUrls={humanAvatarUrls}
            />
          ) : (
            <ChannelAvatar
              id={row.id}
              title={title}
              size={compact ? AVATAR_PX["2xl"] : AVATAR_PX.lg}
            />
          )}
        </span>

        <span
          className={cn(
            "flex min-w-0 flex-1 flex-col justify-center gap-0.5 self-stretch border-b",
            divider && !compact ? "border-border-subtle" : "border-transparent",
          )}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span
              className={cn(
                "min-w-0 truncate text-text-primary",
                compact ? "text-base leading-5" : "text-[13px] leading-4",
                selected || unread ? "font-semibold" : compact ? "font-normal" : "font-medium",
                selected && "text-text-selected",
              )}
            >
              {title}
            </span>
            {!compact && row.kind === "channel" && row.visibility === "private" ? (
              <LockIcon
                role="img"
                aria-label={t("chat.private")}
                className="-mx-0.5 size-3 shrink-0 self-center text-text-muted"
              />
            ) : null}
            {row.kind === "channel" ? (
              <span className="min-w-0 shrink-[999] truncate text-(length:--text-meta) text-text-muted">
                {row.workspaceName}
              </span>
            ) : null}
            {row.pinned ? (
              <StarIcon
                role="img"
                aria-label={t("chat.starred2")}
                className="ml-auto size-3 shrink-0 self-center fill-current text-text-muted opacity-60"
              />
            ) : null}
            <span
              className={cn(
                "shrink-0 text-(length:--text-meta) tabular-nums text-text-muted",
                !row.pinned && "ml-auto",
              )}
            >
              {row.timeLabel}
            </span>
          </span>

          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                compact ? "text-sm leading-5" : "text-xs leading-4",
                compact && unread ? "text-text-primary" : "text-text-muted",
              )}
            >
              {row.thread ? (
                <ThreadIcon
                  role="img"
                  aria-label={t("chat.inAThread")}
                  className="mr-1 inline size-3 align-[-2px]"
                />
              ) : null}
              {row.senderLabel ? `${row.senderLabel}: ` : null}
              {row.preview}
            </span>
            {row.kind === "channel" && row.muted ? <MutedMarker /> : null}
            {row.badge && compact && row.badge.tier === "quiet" ? (
              <span
                role="img"
                aria-label={t("ui.unread")}
                className="size-2 shrink-0 rounded-full bg-(--unread)"
              />
            ) : row.badge ? (
              <UnreadBadge count={row.badge.count} tier={row.badge.tier} inverted={selected} />
            ) : null}
          </span>
        </span>
      </button>
      {onCloseDirect && !compact ? (
        <DirectPairCloseButton
          onClose={onCloseDirect}
          className="absolute top-1.5 right-1.5 hidden size-5 items-center justify-center rounded-(--control-radius) bg-bg-floating/90 text-text-muted shadow-xs transition-colors hover:bg-bg-elevated hover:text-text-primary focus-visible:inline-flex focus-outline [@media(hover:hover)]:group-hover/recentrow:inline-flex [@media(hover:hover)]:group-focus-within/recentrow:inline-flex"
        />
      ) : null}
    </div>
  );
});

/** The tree's row menu on the same conversation here: the channel menu, or a
 *  direct pair's Star / Close items. */
function RecentRowMenu(props: {
  row: RecentRow;
  onCloseDirect?: () => void;
  children: ReactElement;
}): JSX.Element {
  return (
    <AppContextMenu trigger={props.children}>
      {props.row.kind === "channel" ? (
        <RecentChannelMenuItems row={props.row} />
      ) : (
        <DirectPairStarMenuItem
          conversationId={props.row.id}
          starred={props.row.pinned}
          onClose={props.onCloseDirect}
        />
      )}
    </AppContextMenu>
  );
}

function RecentChannelMenuItems({
  row,
}: {
  row: Extract<RecentRow, { kind: "channel" }>;
}): JSX.Element {
  const pinned = row.pinned;
  const star = useStarChannel(row.workspaceId);
  const archive = useArchiveChannel(row.workspaceId);

  return (
    <ChannelRowMenuItems
      channelId={row.id}
      title={row.title}
      rosterPolicy={row.rosterPolicy}
      membership="member"
      isArchived={false}
      starred={pinned}
      attention={row.attention}
      workspaceMuted={row.workspaceMuted}
      onStar={() => star.mutate({ channelId: row.id, starred: !pinned })}
      onArchive={() =>
        archive.mutate({ channelId: row.id, archived: true, workspaceId: row.workspaceId })
      }
      archivePending={archive.isPending}
    />
  );
}
