import { ArrowDownToLineIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { RollingNumber } from "./rolling-number";
import { appUpdateEntry, openAppUpdateDialog, useAppUpdateState } from "./app-update-store";

/** The titlebar update entry: a muted icon with the download percent, an "Update" button once ready. */
export function AppUpdateEntry(): JSX.Element | null {
  const state = useAppUpdateState();
  const entry = appUpdateEntry(state);
  const percent =
    state?.status === "downloading" && state.total
      ? Math.min(99, Math.floor((state.transferred / state.total) * 100))
      : null;
  if (entry === null) return null;
  if (entry === "ready") {
    return (
      <button
        type="button"
        data-app-update="ready"
        onClick={openAppUpdateDialog}
        title={t("ui.updateSilverhand")}
        className="no-drag flex h-6 shrink-0 items-center rounded-(--control-radius) bg-accent px-2.5 text-xs font-medium text-text-on-accent transition-colors hover:bg-accent-hover focus-outline"
      >
        {t("common.update")}
      </button>
    );
  }
  return (
    <button
      type="button"
      data-app-update="pending"
      onClick={openAppUpdateDialog}
      title={t("ui.updateSilverhand")}
      aria-label={t("ui.updateSilverhand")}
      className="no-drag flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-(--control-radius) px-1 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
    >
      <ArrowDownToLineIcon className="size-3.5 shrink-0" />
      {percent !== null ? (
        <span className="inline-flex items-center">
          <RollingNumber value={percent} />%
        </span>
      ) : null}
    </button>
  );
}
