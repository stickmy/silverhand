import { useLocation } from "react-router-dom";
import { ChangelogIcon, CloseIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useCompactLayout } from "@/navigation/layout";
import { useNav } from "@/router";
import { persistSettingsSection } from "@/features/settings/model/settings-section";
import {
  findPendingChangelogForVersion,
  markChangelogVersionSeen,
  useChangelogSeenRevision,
} from "./changelog-storage";
import { useAppVersion, useChangelogEnabled, useChangelogs } from "./use-changelogs";

/**
 * Non-blocking bottom-center release prompt shown once when the user enters a
 * version that has a published changelog on the server. Viewing or dismissing
 * persists locally on the device so it never reappears for that version.
 */
export function ChangelogReleaseNotice(): JSX.Element | null {
  const nav = useNav();
  const location = useLocation();
  const compact = useCompactLayout();
  const changelogEnabled = useChangelogEnabled();
  const currentVersion = useAppVersion();
  const seenRevision = useChangelogSeenRevision();
  const query = useChangelogs(changelogEnabled && currentVersion !== null);

  // Reference `seenRevision` so React re-evaluates after localStorage updates.
  void seenRevision;

  const isViewingChangelog =
    location.pathname === "/settings" &&
    new URLSearchParams(location.search).get("settingsSection") === "changelog";

  if (!changelogEnabled || isViewingChangelog || !currentVersion || !query.data) {
    return null;
  }

  const pending = findPendingChangelogForVersion(query.data, currentVersion);
  if (!pending) {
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
        compact ? "bottom-[calc(env(safe-area-inset-bottom)+4.5rem)]" : "bottom-5",
      )}
    >
      <div className="pointer-events-auto flex max-w-md items-center gap-2 rounded-full border border-border bg-bg-floating py-1.5 pr-2 pl-3.5 shadow-popover backdrop-blur-md">
        <button
          type="button"
          onClick={handleOpen}
          className="flex min-w-0 items-center gap-2 text-left text-xs text-text-primary transition-opacity hover:opacity-85 focus-outline"
        >
          <ChangelogIcon className="size-3.5 shrink-0 text-accent" aria-hidden />
          <span className="shrink-0 font-semibold">
            {t("settings.changelog.noticeLead", { version: pending.version })}
          </span>
          <span className="truncate text-text-secondary">· {pending.title}</span>
          <span className="ml-1 shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
            {t("settings.changelog.view")}
          </span>
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t("settings.changelog.dismiss")}
          className="flex size-6 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
        >
          <CloseIcon className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
