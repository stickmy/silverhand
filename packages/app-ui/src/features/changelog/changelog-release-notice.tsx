import type { ReleaseNotice, ReleaseNoticeEvent } from "@silverhand/client";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { ChangelogIcon, CloseIcon } from "@/icons";
import { useAppearance } from "@/features/appearance/use-appearance";
import { persistSettingsSection } from "@/features/settings/model/settings-section";
import { cn } from "@/lib/cn";
import { readColorToken } from "@/lib/color-token";
import { t, useLocale } from "@/lib/i18n";
import { useCompactLayout } from "@/navigation/layout";
import { getPlatform } from "@/platform";
import { useNav } from "@/router";
import {
  findPendingChangelogForVersion,
  markChangelogVersionSeen,
  useChangelogSeenRevision,
} from "./changelog-storage";
import { useAppVersion, useChangelogEnabled, useChangelogs } from "./use-changelogs";

export function buildNativeReleaseNotice(version: string): ReleaseNotice {
  return {
    id: version,
    glyph: "changelog",
    title: t("settings.changelog.noticeLead", { version }),
    actionLabel: t("settings.changelog.view"),
    dismissLabel: t("settings.changelog.dismiss"),
    accentColor: readColorToken("--accent", "#0071e3"),
  };
}

export function applyReleaseNoticeEvent(
  event: ReleaseNoticeEvent,
  currentVersion: string | null,
  go: (to: string) => void,
): void {
  markChangelogVersionSeen(currentVersion ?? event.id);
  if (event.kind === "open") {
    persistSettingsSection("changelog");
    go("/settings?settingsSection=changelog");
  }
}

/**
 * Non-blocking bottom-center release prompt shown once when the user enters a
 * version that has a published changelog on the server. Viewing or dismissing
 * persists locally on the device so it never reappears for that version.
 *
 * On platforms with a native `releaseNotice` capability (iOS), the pill is
 * drawn in native Liquid Glass chrome above the tab bar so it remains visible
 * over native SwiftUI/UIKit surfaces as well as WebView pages.
 */
export function ChangelogReleaseNotice(): JSX.Element | null {
  const nativeNotice = getPlatform().releaseNotice;
  const nav = useNav();
  const location = useLocation();
  const compact = useCompactLayout();
  const locale = useLocale();
  const { appearance } = useAppearance();
  const changelogEnabled = useChangelogEnabled();
  const currentVersion = useAppVersion();
  const seenRevision = useChangelogSeenRevision();
  const query = useChangelogs(changelogEnabled && currentVersion !== null);

  // Reference `seenRevision` so React re-evaluates after localStorage updates.
  void seenRevision;

  const isViewingChangelog =
    location.pathname === "/settings" &&
    new URLSearchParams(location.search).get("settingsSection") === "changelog";

  const pending =
    changelogEnabled && !isViewingChangelog && currentVersion && query.data
      ? findPendingChangelogForVersion(query.data, currentVersion)
      : null;

  const currentVersionRef = useRef(currentVersion);
  currentVersionRef.current = currentVersion;
  const navRef = useRef(nav);
  navRef.current = nav;

  useEffect(() => {
    if (!nativeNotice) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void nativeNotice
      .subscribe((event) => {
        if (!active) return;
        applyReleaseNoticeEvent(event, currentVersionRef.current, (to) => navRef.current.go(to));
      })
      .then((unsub) => {
        if (active) {
          unsubscribe = unsub;
        } else {
          unsub();
        }
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [nativeNotice]);

  useEffect(() => {
    if (!nativeNotice) return;
    if (!pending) {
      void nativeNotice.dismiss();
      return;
    }
    void nativeNotice.show(buildNativeReleaseNotice(pending.version));
  }, [nativeNotice, pending, locale, appearance.theme]);

  useEffect(() => {
    if (!nativeNotice) return;
    return () => {
      void nativeNotice.dismiss();
    };
  }, [nativeNotice]);

  if (nativeNotice || !pending || !currentVersion) {
    return null;
  }

  const handleOpen = (): void => {
    markChangelogVersionSeen(currentVersion);
    persistSettingsSection("changelog");
    nav.go("/settings?settingsSection=changelog");
  };

  const handleDismiss = (): void => {
    markChangelogVersionSeen(currentVersion);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4",
        compact ? "bottom-[calc(env(safe-area-inset-bottom)+4.5rem)]" : "bottom-38",
      )}
    >
      <div className="pointer-events-auto flex max-w-md items-center gap-(--space-item) rounded-(--pill-radius) border-(length:--control-border-width) border-(--border-control) bg-bg-floating py-1.5 pr-(--space-item) pl-(--space-group) shadow-popover backdrop-blur-md">
        <button
          type="button"
          onClick={handleOpen}
          className="flex min-w-0 items-center gap-(--space-item) text-left text-xs text-text-primary transition-opacity hover:opacity-85 focus-outline"
        >
          <ChangelogIcon className="size-3.5 shrink-0 text-accent" aria-hidden />
          <span className="shrink-0 font-semibold">
            {t("settings.changelog.noticeLead", { version: pending.version })}
          </span>
          <span className="ml-(--space-tight) shrink-0 rounded-(--pill-radius) bg-(--accent-soft) px-(--space-item) py-0.5 text-[11px] font-medium text-accent">
            {t("settings.changelog.view")}
          </span>
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t("settings.changelog.dismiss")}
          className="flex size-6 shrink-0 items-center justify-center rounded-(--pill-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          <CloseIcon className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
