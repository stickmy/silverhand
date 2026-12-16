import type { ReactNode } from "react";
import type { RowBadge } from "@/features/attention/attention-mode";
import { AppContextMenu } from "@/components/menus/app-context-menu";
import { ChannelIcon } from "@/components/channel-icon";
import {
  ConversationRowLayout,
  MutedMarker,
  UnreadBadge,
} from "@/components/layout/sidebar-shared";
import {
  AuthorAvatarView,
  DeletedActorMarker,
} from "@/features/messages/components/author-avatar-view";
import { cn } from "@/lib/cn";
import type { TreeLine } from "../model/tree-sections";

/**
 * A conversation as every sidebar list shows it — a channel in the tree, a
 * STARRED row, a direct line — so one row renders them all and click and menu
 * behave the same everywhere. Each list adapts its own data source into this.
 */
export interface SidebarConversation {
  id: string;
  /** Null for a direct pair, which has no workspace. */
  workspaceId: string | null;
  face: RowFace;
  muted: boolean;
  /** A trailing marker after the title (a deleted counterpart). */
  marker?: ReactNode;
  /** Hover text when the title alone is ambiguous. */
  tooltip?: string;
  /** False for a row that is not a conversation yet (a DM draft): no menu. */
  openable?: boolean;
  /** Optional hover-revealed trailing control rendered beside the row button. */
  trailingAction?: ReactNode;
  open: () => void;
  menu: ReactNode;
}

export interface RowFace {
  glyph: ReactNode;
  title: string;
  badge: RowBadge | null;
}

export interface AvatarUrls {
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
}

/** A tree line drawn for the desktop row: a channel's sticker glyph, or the
 *  counterpart's avatar with the deleted marker a byline shows. */
export function lineConversation(
  line: TreeLine,
  urls: AvatarUrls,
): Omit<SidebarConversation, "open" | "menu"> {
  const glyph =
    line.face.kind === "channel" ? (
      <ChannelIcon variant="sticker" visibility={line.face.visibility} />
    ) : (
      <AuthorAvatarView
        avatar={line.face.counterpart.avatar}
        size={16}
        label={line.face.counterpart.label}
        agentAvatarUrls={urls.agentAvatarUrls}
        humanAvatarUrls={urls.humanAvatarUrls}
      />
    );

  return {
    id: line.id,
    workspaceId: line.workspaceId,
    face: { glyph, title: line.title, badge: line.badge },
    muted: line.muted,
    marker:
      line.face.kind === "counterpart" && line.face.counterpart.isDeleted ? (
        <DeletedActorMarker />
      ) : undefined,
  };
}

/** The one sidebar conversation row: the conversation with its menu. */
export function SidebarConversationRow({
  conversation,
  selected,
  draggable = false,
}: {
  conversation: SidebarConversation;
  selected: boolean;
  /** Paint the grab cursor: the row reorders in its list. */
  draggable?: boolean;
}): JSX.Element {
  const { face } = conversation;
  const row = (
    <ConversationRowLayout
      selected={selected}
      column="nested"
      draggable={draggable}
      title={conversation.tooltip}
      onSelect={conversation.open}
      trailingAction={conversation.trailingAction}
    >
      <div className="flex size-5.5 shrink-0 items-center justify-center">{face.glyph}</div>
      <span className={cn("min-w-0 truncate", selected && "font-medium")}>{face.title}</span>
      {conversation.marker ? (
        <span className="flex shrink-0 items-center">{conversation.marker}</span>
      ) : null}
      {conversation.muted ? (
        <span className="flex shrink-0 items-center">
          <MutedMarker />
        </span>
      ) : null}
      {face.badge ? (
        <UnreadBadge
          count={face.badge.count}
          tier={face.badge.tier}
          className={cn(
            "ml-auto",
            conversation.trailingAction &&
              "[@media(hover:hover)]:group-hover/convrow:hidden [@media(hover:hover)]:group-focus-within/convrow:hidden",
          )}
        />
      ) : null}
    </ConversationRowLayout>
  );
  if (conversation.openable === false) return row;
  return <AppContextMenu trigger={row}>{conversation.menu}</AppContextMenu>;
}
