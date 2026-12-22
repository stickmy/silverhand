import { useEffect, useMemo, useRef } from "react";
import { useQueries } from "@tanstack/react-query";
import type { MePageActivityState, MePageState } from "@silverhand/client";
import type { UserDto } from "@silverhand/shared";
import { ComputerIcon, InviteLinkIcon, MembersIcon, SettingsIcon } from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { useAppearance } from "@/features/appearance/use-appearance";
import {
  messageActivityCalendar,
  messageActivityLevel,
  messageActivityRange,
  messageActivityYears,
} from "@/features/profile/message-activity-calendar";
import { profileMessageCountsOptions, shanghaiDate } from "@/features/profile/message-counts";
import { getCurrentUserId } from "@/features/session/current-user";
import { localeTag, t, useLocale } from "@/lib/i18n";
import { useCompactLayout } from "@/navigation/layout";
import { usePageLive, usePageOverlayKey } from "@/navigation/page-stack";
import { getPlatform } from "@/platform";
import { readColorToken } from "@/lib/color-token";

export function useNativeMePageEnabled(): boolean {
  return getPlatform().mePage !== undefined;
}

function readActivityAccentColor(): string {
  if (typeof document === "undefined") {
    return "#0071e3";
  }
  return readColorToken("--message-activity-color", "#0071e3");
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : "?";
}

export function NativeMePage({
  user,
  memberCount,
  computerCount,
  onEditProfile,
  onOpenMembers,
  onOpenComputers,
  onJoinByInvite,
  onOpenSettings,
}: {
  user: UserDto | null;
  memberCount: number | null;
  computerCount: number | null;
  onEditProfile: () => void;
  onOpenMembers: () => void;
  onOpenComputers: () => void;
  onJoinByInvite?: () => void;
  onOpenSettings: () => void;
}): null {
  const mePage = getPlatform().mePage!;
  const key = usePageOverlayKey("me-page");
  const pageLive = usePageLive();
  const compact = useCompactLayout();
  const locale = useLocale();
  const { appearance } = useAppearance();

  const today = shanghaiDate();
  const range = useMemo(() => messageActivityRange("recent", today), [today]);
  const years = useMemo(() => messageActivityYears(range), [range]);
  const subjectId = user?.id ?? "";
  const queries = useQueries({
    queries: user
      ? years.map((year) =>
          profileMessageCountsOptions(getCurrentUserId(), { kind: "user", id: subjectId }, year),
        )
      : [],
  });

  const queriesRef = useRef(queries);
  queriesRef.current = queries;
  const handlersRef = useRef({
    onEditProfile,
    onOpenMembers,
    onOpenComputers,
    onJoinByInvite,
    onOpenSettings,
  });
  handlersRef.current = {
    onEditProfile,
    onOpenMembers,
    onOpenComputers,
    onJoinByInvite,
    onOpenSettings,
  };

  const allLoaded = queries.length > 0 && queries.every((query) => query.data !== undefined);
  const isError = queries.some((query) => query.isError);
  const activityColor = useMemo(() => {
    void appearance.theme;
    return readActivityAccentColor();
  }, [appearance.theme]);

  const rawDaysSignature = allLoaded
    ? queries
        .flatMap((query) => query.data?.days ?? [])
        .filter((day) => day.date >= range.start && day.date <= range.end)
        .map((day) => `${day.date}:${day.count}`)
        .join(",")
    : "";

  const activity: MePageActivityState | null = useMemo(() => {
    void locale;
    void rawDaysSignature;
    if (!user) {
      return null;
    }
    if (isError) {
      return {
        status: "error",
        total: "0",
        suffix: t("profile.messagesLastYearSuffix", { count: 0 }),
        errorLabel: t("profile.messageActivityUnavailable"),
        retryLabel: t("common.retry"),
        color: activityColor,
        cells: [],
      };
    }
    if (!allLoaded) {
      return {
        status: "loading",
        total: "0",
        suffix: t("profile.messagesLastYearSuffix", { count: 0 }),
        errorLabel: t("profile.messageActivityUnavailable"),
        retryLabel: t("common.retry"),
        color: activityColor,
        cells: [],
      };
    }

    const days = queriesRef.current
      .flatMap((query) => query.data?.days ?? [])
      .filter((day) => day.date >= range.start && day.date <= range.end);
    const total = days.reduce((sum, day) => sum + day.count, 0);
    const calendar = messageActivityCalendar("recent", days, today);
    const monthFormat = new Intl.DateTimeFormat(localeTag, { month: "short", timeZone: "UTC" });
    const dateFormat = new Intl.DateTimeFormat(localeTag, {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });

    const cells = calendar.map((cell) => {
      const utcDate = new Date(`${cell.date}T00:00:00Z`);
      const formattedDate = dateFormat.format(utcDate);
      return {
        date: cell.date,
        count: cell.count,
        level: messageActivityLevel(cell.count),
        visible: cell.visible,
        label: t("profile.messagesOnDate", {
          count: cell.count,
          date: formattedDate,
          total: cell.count.toLocaleString(),
        }),
        ...(cell.visible && cell.date.endsWith("-01")
          ? { month: monthFormat.format(utcDate) }
          : {}),
      };
    });

    return {
      status: "ready",
      total: total.toLocaleString(),
      suffix: t("profile.messagesLastYearSuffix", { count: total }),
      errorLabel: t("profile.messageActivityUnavailable"),
      retryLabel: t("common.retry"),
      color: activityColor,
      cells,
    };
  }, [user, isError, allLoaded, rawDaysSignature, range, today, activityColor, locale]);

  const ownsPageStack = Boolean(getPlatform().navigation?.ownsPageStack);
  const state: MePageState = useMemo(() => {
    void locale;
    const displayName = user ? user.display_name || user.name : "";
    return {
      key,
      visible: pageLive || ownsPageStack,
      ...(compact ? {} : { headerTitle: t("me.me") }),
      user: user
        ? {
            displayName,
            handle: user.name,
            ...(user.avatar_url ? { avatar: user.avatar_url } : {}),
            initial: initialOf(displayName),
            editLabel: t("me.editProfile"),
          }
        : null,
      activity,
      rows: [
        {
          id: "members",
          title: t("me.members"),
          icon: iconMarkup(MembersIcon),
          ...(memberCount !== null ? { detail: String(memberCount) } : {}),
        },
        {
          id: "computers",
          title: t("me.computers"),
          icon: iconMarkup(ComputerIcon),
          ...(computerCount !== null ? { detail: String(computerCount) } : {}),
        },
        ...(onJoinByInvite
          ? [
              {
                id: "join-invite" as const,
                title: t("invites.joinAction"),
                icon: iconMarkup(InviteLinkIcon),
              },
            ]
          : []),
        {
          id: "settings",
          title: t("me.settings"),
          icon: iconMarkup(SettingsIcon),
        },
      ],
    };
  }, [
    key,
    pageLive,
    ownsPageStack,
    compact,
    user,
    activity,
    memberCount,
    computerCount,
    onJoinByInvite,
    locale,
  ]);

  const serialized = JSON.stringify(state);
  const lastSentRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastSentRef.current === serialized) {
      return;
    }
    lastSentRef.current = serialized;
    void mePage.sync(state).catch(() => {});
  }, [mePage, serialized, state]);

  useEffect(() => {
    const subscription = mePage.subscribe((event) => {
      if (event.key !== key) {
        return;
      }
      if (event.kind === "retryActivity") {
        void Promise.all(queriesRef.current.map((query) => query.refetch()));
        return;
      }
      if (event.kind === "open") {
        if (event.id === "edit") {
          handlersRef.current.onEditProfile();
        } else if (event.id === "members") {
          handlersRef.current.onOpenMembers();
        } else if (event.id === "computers") {
          handlersRef.current.onOpenComputers();
        } else if (event.id === "join-invite") {
          handlersRef.current.onJoinByInvite?.();
        } else if (event.id === "settings") {
          handlersRef.current.onOpenSettings();
        }
      }
    });

    return () => {
      lastSentRef.current = null;
      void subscription.then((remove) => remove());
      void mePage.remove(key).catch(() => {});
    };
  }, [mePage, key]);

  return null;
}
