import { BellIcon, BellOffIcon, BellPlusIcon, BellRingIcon, type IconComponent } from "@/icons";
import type { ChannelAttentionMode } from "@silverhand/shared";
import { AppContextMenuItem } from "@/components/menus/app-context-menu";
import {
  useSetWorkspaceAttentionPreference,
  useWorkspaceAttentionPreference,
} from "@/features/attention/hooks";
import { resolveWorkspaceMuteToggle } from "@/features/attention/attention-mode";
import { t } from "@/lib/i18n";

/**
 * The context-menu surfaces of the two Attention write aggregates (#task:1227
 * §13.3, extended to three tiers + the workspace suppressor in #task:1870).
 * Both write per-viewer view-state, gated only by "can you see it" — never an
 * owner/admin role — and neither ever touches Follow / thread delivery
 * (delivery ⊥ attention, §5.2).
 *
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

/**
 * The workspace mute suppressor as ONE toggle item — a boolean gets a toggle, not
 * a submenu of two options. Since #task:1900 it is the container menu's only item.
 *
 * PEOPLE-OWNED workspaces only: an agent space can never carry a suppressor row
 * — a DB trigger refuses it for an agent-owned workspace — because those
 * conversations are directed-grade and have no ambient traffic to silence. Callers
 * gate on OWNERSHIP (`canMuteWorkspace` → `isAgentSpace`, #task:2078); this
 * component fires its GET lazily with the menu, so a right-click on an agent
 * space's row costs nothing.
 *
 * A toggle cannot be built from an unknown current value — unlike the channel
 * tiers above, whose three options are absolute assignments that write correctly
 * regardless. So until the GET resolves the item is DISABLED rather than
 * defaulted: see `resolveWorkspaceMuteToggle` for why a `false` default silently
 * turns the user's Unmute into a second `true`.
 */
export function WorkspaceMuteMenuItem({ workspaceId }: { workspaceId: string }): JSX.Element {
  const { data } = useWorkspaceAttentionPreference(workspaceId);
  const setPref = useSetWorkspaceAttentionPreference(workspaceId);
  const { label, next } = resolveWorkspaceMuteToggle(data?.muted);

  return (
    <AppContextMenuItem
      icon={
        next === false ? (
          <BellRingIcon className="size-3.5" />
        ) : (
          <BellOffIcon className="size-3.5" />
        )
      }
      disabled={next === null}
      onSelect={() => {
        // Belt and braces with `disabled`: the guarantee is "never write a
        // fabricated reverse value", and that belongs on the write path, not on a
        // presentational prop.
        if (next === null) return;
        setPref.mutate(next);
      }}
    >
      {label}
    </AppContextMenuItem>
  );
}
