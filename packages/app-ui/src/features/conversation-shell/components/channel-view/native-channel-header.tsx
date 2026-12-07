import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ChannelHeaderAction,
  ChannelHeaderAddTabMenu,
  ChannelHeaderEvent,
  ChannelHeaderMember,
  ChannelHeaderPalette,
  ChannelHeaderState,
  ChannelHeaderTab,
} from "@silverhand/client";
import type { AgentDto, ConversationAgentRuntimeDto } from "@silverhand/shared";
import { useAppearance } from "@/features/appearance/use-appearance";
import { useAgents } from "@/features/agents/hooks/hooks";
import { projectMemberRuntimeStatus } from "@/features/agents/model/member-runtime-status";
import { projectPresence } from "@/features/agents/model/presence-projection";
import { channelInitial } from "@/features/conversations/components/channel-avatar";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useUsersById } from "@/features/users/hooks";
import { presenceDotStatus, usePresenceById } from "@/features/users/presence";
import { observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { usePageOverlayKey } from "@/navigation/page-instance";
import { usePageLive } from "@/navigation/page-stack";
import { getPlatform } from "@/platform";

const HEADER_HEIGHT = 48;
const TAB_STRIP_HEIGHT = 38;
const NATIVE_MEMBER_CAP = 6;
const EMPTY_AGENTS: readonly AgentDto[] = [];

const PRESENCE_COLOR_BY_TONE: Record<string, string> = {
  online: "#22c55e",
  active: "#22c55e",
  busy: "#f59e0b",
  working: "#3b82f6",
  idle: "#9ca3af",
  offline: "#9ca3af",
  error: "#ef4444",
};

function readCss(style: CSSStyleDeclaration, fallback: CSSStyleDeclaration, prop: string): string {
  return style.getPropertyValue(prop).trim() || fallback.getPropertyValue(prop).trim();
}

function sampleHeaderPalette(el: HTMLElement | null): ChannelHeaderPalette {
  const rootStyle = getComputedStyle(document.documentElement);
  const paneEl = el?.closest<HTMLElement>("[data-panel]") ?? el;
  const paneStyle = paneEl ? getComputedStyle(paneEl) : rootStyle;

  const background =
    paneStyle.backgroundColor && paneStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
      ? paneStyle.backgroundColor
      : readCss(paneStyle, rootStyle, "--pane-bg") ||
        readCss(paneStyle, rootStyle, "--bg-base") ||
        "#ffffff";

  const topLeadingRadius = paneEl ? Number.parseFloat(paneStyle.borderTopLeftRadius) || 0 : 0;
  const topTrailingRadius = paneEl ? Number.parseFloat(paneStyle.borderTopRightRadius) || 0 : 0;
  const borderWidth = paneEl ? Number.parseFloat(paneStyle.borderTopWidth) || 0 : 0;

  return {
    background,
    border:
      readCss(paneStyle, rootStyle, "--border-subtle") ||
      readCss(paneStyle, rootStyle, "--border") ||
      "rgba(0,0,0,0.08)",
    textPrimary: readCss(paneStyle, rootStyle, "--text-primary") || "#171717",
    textSecondary: readCss(paneStyle, rootStyle, "--text-secondary") || "#525252",
    textMuted: readCss(paneStyle, rootStyle, "--text-muted") || "#737373",
    accent: readCss(paneStyle, rootStyle, "--accent") || "#2563eb",
    unread: readCss(paneStyle, rootStyle, "--unread") || "#ef4444",
    hoverFill: readCss(paneStyle, rootStyle, "--bg-hover") || "rgba(0,0,0,0.06)",
    badgeFill: readCss(paneStyle, rootStyle, "--bg-elevated") || "rgba(0,0,0,0.06)",
    accentBadgeFill: readCss(paneStyle, rootStyle, "--accent-soft") || "rgba(37,99,235,0.12)",
    topLeadingRadius: Math.max(0, topLeadingRadius - borderWidth),
    topTrailingRadius: Math.max(0, topTrailingRadius - borderWidth),
    borderWidth,
  };
}

/**
 * Projects conversation members for the native wide header strip using the same
 * viewer-exclusion and presence/runtime rules as Web `MemberStrip`.
 */
export function useNativeHeaderMembers(input: {
  enabled: boolean;
  channelId: string;
  agentRuntime: readonly ConversationAgentRuntimeDto[] | undefined;
}): { members: ChannelHeaderMember[]; overflowCount: number } {
  const membersResult = useConversationMembers(input.enabled ? input.channelId : null);
  const { data: agents = EMPTY_AGENTS } = useAgents();
  const usersById = useUsersById();
  const { data: viewer } = useViewerUser();
  const presenceById = usePresenceById();

  const viewerUserId =
    viewer &&
    !isRegistrationRequired(viewer) &&
    !isBackendUnreachable(viewer) &&
    !isUpdateRequired(viewer)
      ? viewer.id
      : null;

  const agentById = useMemo(() => {
    const map = new Map<string, AgentDto>();
    for (const agent of agents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [agents]);

  return useMemo(() => {
    if (!input.enabled || membersResult.status !== "resolved") {
      return { members: [], overflowCount: 0 };
    }
    const visible = membersResult.members.filter(
      (member) => member.kind !== "human" || member.user_id !== viewerUserId,
    );
    const projected: ChannelHeaderMember[] = [];
    for (const member of visible) {
      if (member.kind === "agent") {
        const agent = agentById.get(member.agent_id);
        if (!agent) {
          continue;
        }
        const label = agent.display_name || agent.name;
        const presence = projectPresence({
          scope: "conversation",
          runtime: projectMemberRuntimeStatus({
            membership: "member",
            runtime: input.agentRuntime,
            agentId: member.agent_id,
          }),
        });
        projected.push({
          id: agent.id,
          kind: "agent",
          label,
          ...(agent.avatar_url ? { avatar: agent.avatar_url } : {}),
          initial: channelInitial(label),
          ...(presence ? { statusColor: PRESENCE_COLOR_BY_TONE[presence.tone] ?? "#9ca3af" } : {}),
        });
      } else {
        const user = usersById.get(member.user_id);
        const label = member.display_name || user?.display_name || member.name || user?.name || "";
        const avatar = member.avatar_url ?? user?.avatar_url ?? null;
        const dotStatus = presenceDotStatus(presenceById.get(member.user_id)?.presence);
        projected.push({
          id: member.user_id,
          kind: "human",
          label,
          ...(avatar ? { avatar } : {}),
          initial: channelInitial(label),
          ...(dotStatus ? { statusColor: PRESENCE_COLOR_BY_TONE[dotStatus] } : {}),
        });
      }
    }
    const inline = projected.slice(0, NATIVE_MEMBER_CAP);
    const overflowCount = Math.max(0, projected.length - NATIVE_MEMBER_CAP);
    return { members: inline, overflowCount };
  }, [
    input.enabled,
    membersResult,
    viewerUserId,
    agentById,
    input.agentRuntime,
    usersById,
    presenceById,
  ]);
}

export interface NativeChannelHeaderProps {
  /** Stable per-pane suffix (`channel:<id>` or `thread:<rootId>`). */
  headerKey: string;
  backLabel?: string;
  identity: ChannelHeaderState["identity"];
  title: string;
  subtitle?: string;
  titleInteractive?: boolean;
  statusPill?: ChannelHeaderState["statusPill"];
  linkAction?: ChannelHeaderState["linkAction"];
  members?: ChannelHeaderMember[];
  memberOverflowCount?: number;
  memberOverflowLabel?: string;
  addMemberLabel?: string;
  actions: ChannelHeaderAction[];
  tabs?: ChannelHeaderTab[];
  addTabs?: ChannelHeaderAddTabMenu;
  onEvent: (event: ChannelHeaderEvent) => void;
}

/**
 * Native wide-layout channel / thread pane top chrome (header + optional view
 * tab strip). Reserves the exact vertical band in the DOM so native
 * `MessageStreamView` or embedded WebView tabs (Tasks / Threads / Attachments)
 * sit seamlessly underneath.
 */
export function NativeChannelHeader(props: NativeChannelHeaderProps): JSX.Element {
  const capability = getPlatform().channelHeader!;
  const scopedKey = usePageOverlayKey(`ch-header:${props.headerKey}`);
  const pageLive = usePageLive();
  const { appearance } = useAppearance();
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<ChannelHeaderState["frame"] | null>(null);
  const onEventRef = useRef(props.onEvent);
  onEventRef.current = props.onEvent;

  const hasTabs = Boolean(props.tabs && props.tabs.length > 0);
  const reservedHeight = hasTabs ? HEADER_HEIGHT + TAB_STRIP_HEIGHT : HEADER_HEIGHT;

  useLayoutEffect(() => {
    const el = spacerRef.current;
    if (!el || !pageLive) {
      setFrame(null);
      return undefined;
    }
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        setFrame(null);
        return;
      }
      const next = {
        left: Math.round(rect.left * 2) / 2,
        top: Math.round(rect.top * 2) / 2,
        width: Math.round(rect.width * 2) / 2,
        height: Math.round(rect.height * 2) / 2,
      };
      setFrame((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    };
    return observePaneGeometry(el, measure);
  }, [pageLive, reservedHeight]);

  const palette = useMemo<ChannelHeaderPalette>(() => {
    void appearance.theme;
    void frame?.width;
    return sampleHeaderPalette(spacerRef.current);
  }, [appearance.theme, frame?.width]);

  const lastSerializedRef = useRef("");

  useEffect(() => {
    if (!pageLive || !frame) {
      if (lastSerializedRef.current) {
        lastSerializedRef.current = "";
        void capability.remove(scopedKey);
      }
      return;
    }

    const state: ChannelHeaderState = {
      key: scopedKey,
      visible: true,
      frame,
      ...(props.backLabel ? { backLabel: props.backLabel } : {}),
      identity: props.identity,
      title: props.title,
      ...(props.subtitle ? { subtitle: props.subtitle } : {}),
      ...(props.titleInteractive ? { titleInteractive: true } : {}),
      ...(props.statusPill ? { statusPill: props.statusPill } : {}),
      ...(props.linkAction ? { linkAction: props.linkAction } : {}),
      ...(props.members && props.members.length > 0 ? { members: props.members } : {}),
      ...(props.memberOverflowCount ? { memberOverflowCount: props.memberOverflowCount } : {}),
      ...(props.memberOverflowLabel ? { memberOverflowLabel: props.memberOverflowLabel } : {}),
      ...(props.addMemberLabel ? { addMemberLabel: props.addMemberLabel } : {}),
      actions: props.actions,
      ...(hasTabs ? { tabs: props.tabs } : {}),
      ...(hasTabs && props.addTabs && props.addTabs.items.length > 0
        ? { addTabs: props.addTabs }
        : {}),
      palette,
    };

    const serialized = JSON.stringify(state);
    if (serialized === lastSerializedRef.current) {
      return;
    }
    lastSerializedRef.current = serialized;
    void capability.sync(state);
  }, [
    capability,
    scopedKey,
    pageLive,
    frame,
    props.backLabel,
    props.identity,
    props.title,
    props.subtitle,
    props.titleInteractive,
    props.statusPill,
    props.linkAction,
    props.members,
    props.memberOverflowCount,
    props.memberOverflowLabel,
    props.addMemberLabel,
    props.actions,
    hasTabs,
    props.tabs,
    props.addTabs,
    palette,
  ]);

  useEffect(() => {
    return () => {
      lastSerializedRef.current = "";
      void capability.remove(scopedKey);
    };
  }, [capability, scopedKey]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    void capability
      .subscribe((event) => {
        if (active && event.key === scopedKey) {
          onEventRef.current(event);
        }
      })
      .then((unsub) => {
        if (active) {
          dispose = unsub;
        } else {
          unsub();
        }
      });
    return () => {
      active = false;
      dispose?.();
    };
  }, [capability, scopedKey]);

  return (
    <div
      ref={spacerRef}
      aria-hidden
      data-native-channel-header
      className="w-full shrink-0"
      style={{ height: reservedHeight }}
    />
  );
}
