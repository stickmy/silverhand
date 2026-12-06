import { ArchiveIcon, CopyIcon, JoinIcon, StarFilledIcon, StarIcon, UnarchiveIcon } from "@/icons";
import type { ChannelAttentionMode, ChannelAttentionModeRowDto } from "@silverhand/shared";
import { AppContextMenuEntries } from "@/components/menus/app-context-menu";
import type { MenuSections } from "@/components/menus/menu-model";
import type { MembershipState } from "@/features/channels/membership";
import { useSetChannelAttentionPreference } from "@/features/attention/hooks";
import {
  attentionIcon,
  attentionOptions,
} from "../../../features/conversation-shell/components/channel-attention-surfaces";
import { copyConversationName } from "../../../components/layout/sidebar-shared";
import { t } from "@/lib/i18n";

/** Only a resolved non-member of an unarchived open-roster channel sees Join;
 *  `unknown` fails closed so loading favorites never flash a Join item. */
export function canShowChannelRowJoin(
  membership: MembershipState,
  rosterPolicy: "open" | "fixed",
  isArchived: boolean,
  hasJoinHandler: boolean,
): boolean {
  return membership === "nonmember" && rosterPolicy === "open" && !isArchived && hasJoinHandler;
}

export interface ChannelRowMenuInput {
  title: string;
  rosterPolicy: "open" | "fixed";
  membership: MembershipState;
  isArchived: boolean;
  starred: boolean;
  /** The channel's own tier; nothing is checked before it is known. */
  attentionMode: ChannelAttentionMode | undefined;
  /** The project's mute, explained under the tiers while it is on. */
  workspaceMuted: boolean | undefined;
  onStar: () => void;
  onArchive: () => void;
  archivePending: boolean;
  onSetAttention: (mode: ChannelAttentionMode) => void;
  onJoin?: () => void;
  joinPending?: boolean;
}

/** A channel row's menu, wherever the row is listed. Sidebar placement changes
 *  star state, never channel management capabilities. */
export function channelRowMenuSections(input: ChannelRowMenuInput): MenuSections {
  const isMember = input.membership === "member";
  const canJoin = canShowChannelRowJoin(
    input.membership,
    input.rosterPolicy,
    input.isArchived,
    input.onJoin !== undefined,
  );

  const notifications: MenuSections = [
    attentionOptions().map((option) => ({
      id: `attention.${option.mode}`,
      label: option.label,
      Icon: option.Icon,
      checked: option.mode === input.attentionMode,
      run: () => {
        if (option.mode !== input.attentionMode) {
          input.onSetAttention(option.mode);
        }
      },
    })),
    // States what the viewer currently hears, since it differs from the checked
    // tier. Not an action: the mute is flipped on the project.
    input.workspaceMuted
      ? [
          {
            id: "attention.muted-by-project",
            label: t("conversationShell.mutedByProject"),
            Icon: null,
            disabled: true,
          },
        ]
      : [],
  ];

  return [
    [
      ...(canJoin
        ? [
            {
              id: "join",
              label: t("messages.joinChannel"),
              Icon: JoinIcon,
              disabled: input.joinPending,
              run: input.onJoin,
            },
          ]
        : []),
      {
        id: "star",
        label: input.starred ? t("chat.unstar") : t("chat.star"),
        Icon: input.starred ? StarFilledIcon : StarIcon,
        run: input.onStar,
      },
      ...(isMember && input.rosterPolicy === "open"
        ? [
            {
              id: "notifications",
              label: t("chat.notifications"),
              Icon: attentionIcon(input.attentionMode),
              submenu: notifications,
            },
          ]
        : []),
      ...(isMember
        ? [
            {
              id: "archive",
              label: input.isArchived ? t("chat.restore") : t("chat.archive"),
              Icon: input.isArchived ? UnarchiveIcon : ArchiveIcon,
              disabled: input.archivePending,
              run: input.onArchive,
            },
          ]
        : []),
    ],
    [
      {
        id: "copy-name",
        label: t("chat.copyName"),
        Icon: CopyIcon,
        run: () => void copyConversationName(input.title),
      },
    ],
  ];
}

export function ChannelRowMenuItems({
  channelId,
  attention,
  ...input
}: Omit<ChannelRowMenuInput, "attentionMode" | "onSetAttention"> & {
  channelId: string;
  attention?: ChannelAttentionModeRowDto;
}): JSX.Element {
  const setAttention = useSetChannelAttentionPreference(channelId);

  return (
    <AppContextMenuEntries
      sections={channelRowMenuSections({
        ...input,
        attentionMode: attention?.mode,
        onSetAttention: (mode) => setAttention.mutate(mode),
      })}
    />
  );
}
