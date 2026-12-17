import type { ChangelogPlatform } from "@silverhand/shared";
import { useEffect } from "react";
import { SkeletonBlock as Block, SkeletonRegion as Region } from "@/components/layout/skeleton";
import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/lib/i18n";
import { SettingsPage } from "@/pages/settings/components/settings-section";
import { ChangelogMarkdown } from "./changelog-markdown";
import { markChangelogVersionSeen } from "./changelog-storage";
import { useAppVersion, useChangelogs } from "./use-changelogs";

function formatReleaseDate(ms: number | null, locale: string): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function platformLabel(platform: ChangelogPlatform): string {
  if (platform === "desktop") return t("settings.changelog.platformDesktop");
  if (platform === "ios") return t("settings.changelog.platformIos");
  return t("settings.changelog.platformAll");
}

const SKELETON_CARDS = [
  { title: "w-2/5", lines: ["w-full", "w-11/12", "w-3/4"] },
  { title: "w-1/2", lines: ["w-full", "w-5/6", "w-2/3"] },
  { title: "w-1/3", lines: ["w-11/12", "w-4/5"] },
] as const;

function ChangelogListSkeleton(): JSX.Element {
  return (
    <Region label={t("settings.changelog.loading")}>
      <div className="flex flex-col gap-4">
        {SKELETON_CARDS.map((card, index) => (
          <div
            key={index}
            className="rounded-(--card-radius) border border-border bg-bg-surface px-5 py-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Block className="h-5 w-16 rounded-(--chip-radius)" />
                <Block className="h-5 w-14 rounded-(--chip-radius)" />
              </div>
              <Block className="h-3.5 w-20" />
            </div>
            <Block className={`mt-3.5 h-5 ${card.title}`} />
            <div className="mt-3 space-y-2">
              {card.lines.map((width, lineIndex) => (
                <Block key={lineIndex} className={`h-3.5 ${width}`} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Region>
  );
}

export function ChangelogPane(): JSX.Element {
  const locale = useLocale();
  const currentVersion = useAppVersion();
  const query = useChangelogs(true);

  useEffect(() => {
    if (!currentVersion || !query.data) return;
    if (query.data.some((entry) => entry.version.trim() === currentVersion)) {
      markChangelogVersionSeen(currentVersion);
    }
  }, [currentVersion, query.data]);

  return (
    <SettingsPage>
      {query.isPending ? (
        <ChangelogListSkeleton />
      ) : query.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-(--card-radius) border border-border bg-bg-surface px-4 py-3.5 text-sm text-text-secondary">
          <span>{t("settings.changelog.loadFailed")}</span>
          <Button variant="neutral" size="xs" onClick={() => void query.refetch()}>
            {t("settings.changelog.retry")}
          </Button>
        </div>
      ) : !query.data || query.data.length === 0 ? (
        <div className="rounded-(--card-radius) border border-border bg-bg-surface px-5 py-10 text-center text-sm text-text-muted">
          {t("settings.changelog.empty")}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {query.data.map((entry) => {
            const isCurrent = currentVersion !== null && entry.version.trim() === currentVersion;
            const date = formatReleaseDate(entry.published_at ?? entry.created_at, locale);

            return (
              <article
                key={entry.id}
                className="rounded-(--card-radius) border border-border bg-bg-surface px-5 py-4"
              >
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono rounded-(--chip-radius) bg-(--chip-bg) px-2 py-0.5 text-xs font-semibold text-text-primary">
                      v{entry.version}
                    </span>
                    {isCurrent ? (
                      <span className="rounded-(--chip-radius) bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                        {t("settings.changelog.currentVersion")}
                      </span>
                    ) : null}
                    <span className="rounded-(--chip-radius) bg-(--chip-bg) px-2 py-0.5 text-[11px] font-medium text-text-muted">
                      {platformLabel(entry.platform)}
                    </span>
                  </div>
                  {date ? (
                    <time className="tabular-nums text-xs text-text-muted">{date}</time>
                  ) : null}
                </header>

                <h3 className="mt-3 text-base font-semibold tracking-[-0.01em] text-text-primary">
                  {entry.title}
                </h3>

                <div className="mt-2.5">
                  <ChangelogMarkdown content={entry.body_markdown} />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </SettingsPage>
  );
}
