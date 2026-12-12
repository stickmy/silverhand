import { BellIcon, BellOffIcon, BellPlusIcon, BellRingIcon, type IconComponent } from "@/icons";
import type { ChannelAttentionMode } from "@silverhand/shared";
import { t } from "@/lib/i18n";

/**
 * Shared options for context menus and the channel settings personal control.
 * These preferences change only the current viewer's projection; the settings
 * control uses the same viewer-only authority alongside shared channel configuration.
 *
 * The internal vocabulary (eligibility / ambient / tier / suppressor) never
 * surfaces; the user sees only the three labels below (§3 / §13.5).
 */
export const attentionOptions = (): {
  mode: ChannelAttentionMode;
  label: string;
  Icon: IconComponent;
}[] => [
  { mode: "all", label: t("conversationShell.allMessages"), Icon: BellRingIcon },
  { mode: "mentions", label: t("conversationShell.mentionsOnly"), Icon: BellPlusIcon },
  { mode: "mute", label: t("conversationShell.mute"), Icon: BellOffIcon },
];

/** The glyph for a channel's current tier; the plain bell before it is known. */
export function attentionIcon(mode: ChannelAttentionMode | undefined): IconComponent {
  return attentionOptions().find((option) => option.mode === mode)?.Icon ?? BellIcon;
}
