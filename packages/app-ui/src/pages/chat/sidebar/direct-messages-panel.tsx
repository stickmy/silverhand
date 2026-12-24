import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { SidebarReveal, SidebarRevealRow } from "@/components/layout/sidebar-reveal";
import { useMemo } from "react";
import { CloseIcon, DirectMessageIcon, StarFilledIcon, StarIcon } from "@/icons";
import { AppContextMenuEntries } from "@/components/menus/app-context-menu";
import type { MenuSections } from "@/components/menus/menu-model";
import {
  lineConversation,
  SidebarConversationRow,
  type AvatarUrls,
  type SidebarConversation,
} from "./sidebar-conversation";
import { useFavoritesList, useStarDirectPair } from "@/features/workspaces/favorites";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { useDraftCounterpart } from "@/features/direct-pairs/use-draft-counterpart";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import {
  useCloseDirectDraft,
  useCloseDirectPair,
} from "@/features/direct-pairs/use-close-direct-pair";
import { collectCounterpartAvatarSources } from "@/features/direct-pairs/counterpart-presentation";
import { mergeDirectLineRows, type DirectLineRow } from "@/features/direct-pairs/direct-line-rows";
import { SidebarSection, SidebarEmptyRow } from "../../../components/layout/sidebar-shared";
import {
  directLineRowLine,
  revealedLines,
  unstarredPairs,
  type TreeLine,
} from "../model/tree-sections";
import { filterUnreadRows } from "../model/use-sidebar-unread-filter";
import { t } from "@/lib/i18n";

export function DirectMessagesGroup(props: {
  /** The open conversation — the ONLY thing that highlights a row here. */
  selectedChannelId: string | null;
  /** The participant whose pre-mint draft pane is open, if any. Nothing about it is
   *  stored: it comes from the route and leaves with it. */
  draftTarget?: DirectMessageTarget | null;
  /** When true, hide read rows (keeping the active selection) and temporarily
   *  expand the group without altering persisted collapse state. */
  unreadOnly?: boolean;
  /** Open a pair. Takes no workspace: there is none, and that is the point. */
  onSelectDirectPair: (conversationId: string) => void;
  /** Re-open the draft pane — the transient row's only action. */
  onSelectDirectDraft?: (target: DirectMessageTarget) => void;
}): JSX.Element | null {
  const pairsQuery = useDirectPairsList();
  const favorites = useFavoritesList();
  const closePair = useCloseDirectPair();
  const closeDraft = useCloseDirectDraft();
  // A starred pair moves to STARRED, like a starred channel leaves its parent.
  const pairs = useMemo(
    () => unstarredPairs(pairsQuery.data?.direct_pairs ?? [], favorites.data),
    [pairsQuery.data, favorites.data],
  );
  const target = props.draftTarget ?? null;
  const { counterpart } = useDraftCounterpart(target);
  const draft = useMemo(
    () => (target && counterpart ? { target, counterpart } : null),
    [target, counterpart],
  );
  // Merging, ordering and selection are ONE pure decision (`mergeDirectLineRows`),
  // so this component only paints what it is handed.
  const rows = useMemo(
    () =>
      mergeDirectLineRows({
        pairs,
        draft,
        selectedConversationId: props.selectedChannelId,
      }),
    [pairs, draft, props.selectedChannelId],
  );
  // ONE avatar batch for the section, over the counterpart set of the rows that
  // are actually rendered — the same discipline every author surface follows (a
  // leaf row never fetches its own blob). Deleted counterparts contribute nothing
  // and fetch nothing.
  const { agents, users } = useMemo(() => collectCounterpartAvatarSources(rows), [rows]);
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);
  const humanAvatarUrls = useUserAvatarObjectUrls(users);

  const urls = { agentAvatarUrls, humanAvatarUrls };
  const conversationOf = (row: DirectLineRow, line: TreeLine): SidebarConversation =>
    row.kind === "pair"
      ? directConversation(
          line,
          urls,
          false,
          () => props.onSelectDirectPair(row.conversationId),
          () => closePair(row.conversationId, row.selected),
        )
      : directDraftConversation(
          line,
          urls,
          () => props.onSelectDirectDraft?.(row.target),
          () => closeDraft(row.target, row.existingConversationId),
        );
  const lines = rows.map((row) => ({ row, line: directLineRowLine(row) }));
  const lineOf = ({ row, line }: (typeof lines)[number]): JSX.Element => (
    <SidebarConversationRow conversation={conversationOf(row, line)} selected={row.selected} />
  );
  const revealed = revealedLines(lines, true, ({ row }) => row.selected);

  if (props.unreadOnly) {
    const filtered = filterUnreadRows(lines, {
      unreadOnly: true,
      badgeOf: ({ line }) => line.badge,
      isSelected: ({ row }) => row.selected,
    });
    if (filtered.length === 0) {
      return null;
    }
    return (
      <SidebarSection
        label={t("chat.directMessages")}
        labelClassName="text-xs"
        icon={<DirectMessageIcon className="size-3.5" />}
        count={filtered.length}
        collapsible
        defaultExpanded
        persistId="direct-messages"
        forceExpanded
      >
        {filtered.map((entry) => (
          <li key={entry.row.key}>{lineOf(entry)}</li>
        ))}
      </SidebarSection>
    );
  }

  return (
    <SidebarSection
      label={t("chat.directMessages")}
      labelClassName="text-xs"
      icon={<DirectMessageIcon className="size-3.5" />}
      // The count is the number of lines the section shows, draft included —
      // a count that disagreed with the visible rows would read as a bug.
      count={rows.length}
      collapsible
      defaultExpanded
      persistId="direct-messages"
      collapsedContent={
        <SidebarReveal>
          {revealed.map((entry) => (
            <SidebarRevealRow key={entry.row.key}>{lineOf(entry)}</SidebarRevealRow>
          ))}
        </SidebarReveal>
      }
    >
      {rows.length === 0 ? (
        pairsQuery.isLoading ? (
          <li>
            <SidebarRowsSkeleton label={t("chat.loadingDirectMessages")} nested />
          </li>
        ) : (
          <SidebarEmptyRow>{t("chat.noDirectMessages")}</SidebarEmptyRow>
        )
      ) : null}
      {lines.map((entry) => (
        <li key={entry.row.key}>{lineOf(entry)}</li>
      ))}
    </SidebarSection>
  );
}

/** Hover-revealed trailing `×` button to close/hide a DM row (fine pointer only;
 *  coarse/touch devices use the context menu / native swipe). */
export function DirectPairCloseButton({
  onClose,
  className,
}: {
  onClose: () => void;
  className?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      data-dm-close-button
      aria-label={t("chat.closeDirectMessage")}
      title={t("chat.closeDirectMessage")}
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      className={
        className ??
        "hidden size-5 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-elevated hover:text-text-primary focus-visible:inline-flex focus-outline [@media(hover:hover)]:group-hover/convrow:inline-flex [@media(hover:hover)]:group-focus-within/convrow:inline-flex"
      }
    >
      <CloseIcon className="size-3" />
    </button>
  );
}

/** A direct line as a sidebar conversation, shared by DIRECT MESSAGES and
 *  STARRED. The counterpart IS the row: its avatar, its name, and — when the
 *  principal is gone — the same quiet deleted marker a byline shows, which is
 *  also the ONLY on-row explanation for the pane's read-only composer. */
export function directConversation(
  line: TreeLine,
  urls: AvatarUrls,
  starred: boolean,
  open: () => void,
  onClose?: () => void,
): SidebarConversation {
  return {
    ...lineConversation(line, urls),
    open,
    trailingAction: onClose ? <DirectPairCloseButton onClose={onClose} /> : undefined,
    menu: <DirectPairStarMenuItem conversationId={line.id} starred={starred} onClose={onClose} />,
  };
}

/** A pre-mint DM draft row: same close affordance as a formal DM (hover `×` +
 *  context menu "Close conversation"), without Star since no conversation id
 *  exists yet. */
export function directDraftMenuSections(onClose: () => void): MenuSections {
  return [
    [
      {
        id: "close",
        label: t("chat.closeDirectMessage"),
        Icon: CloseIcon,
        run: onClose,
      },
    ],
  ];
}

function directDraftConversation(
  line: TreeLine,
  urls: AvatarUrls,
  open: () => void,
  onClose: () => void,
): SidebarConversation {
  return {
    ...lineConversation(line, urls),
    open,
    trailingAction: <DirectPairCloseButton onClose={onClose} />,
    menu: <AppContextMenuEntries sections={directDraftMenuSections(onClose)} />,
  };
}

/** A direct pair's menu: its star (moves between STARRED and DIRECT MESSAGES)
 *  and Close conversation (hides it from the sidebar until reopened or new activity). */
export function directPairMenuSections(
  starred: boolean,
  onStar: () => void,
  onClose?: () => void,
): MenuSections {
  const sections: MenuSections = [
    [
      {
        id: "star",
        label: starred ? t("chat.unstar") : t("chat.star"),
        Icon: starred ? StarFilledIcon : StarIcon,
        run: onStar,
      },
    ],
  ];
  if (onClose) {
    sections.push([
      {
        id: "close",
        label: t("chat.closeDirectMessage"),
        Icon: CloseIcon,
        run: onClose,
      },
    ]);
  }
  return sections;
}

export function DirectPairStarMenuItem(props: {
  conversationId: string;
  starred: boolean;
  /** Optional explicit close callback; defaults to hiding this pair (and
   *  departing to the empty chat stage when `selected` is true). */
  onClose?: () => void;
  selected?: boolean;
}): JSX.Element {
  const star = useStarDirectPair();
  const closePair = useCloseDirectPair();

  const handleClose =
    props.onClose ?? (() => closePair(props.conversationId, props.selected === true));

  return (
    <AppContextMenuEntries
      sections={directPairMenuSections(
        props.starred,
        () => star.mutate({ conversationId: props.conversationId, starred: !props.starred }),
        handleClose,
      )}
    />
  );
}
