import { ChangelogIcon, CheckIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { t, useLocale } from "@/lib/i18n";
import { useNav } from "@/router";
import { requestCreateAgent, requestCreateProject } from "./onboarding-storage";
import { useOnboarding, type OnboardingStepId } from "./use-onboarding";

function stepCopy(id: OnboardingStepId): { title: string; desc: string; cta: string } {
  switch (id) {
    case "computer":
      return {
        title: t("onboarding.steps.computerTitle"),
        desc: t("onboarding.steps.computerDesc"),
        cta: t("onboarding.steps.computerCta"),
      };
    case "agent":
      return {
        title: t("onboarding.steps.agentTitle"),
        desc: t("onboarding.steps.agentDesc"),
        cta: t("onboarding.steps.agentCta"),
      };
    case "project":
      return {
        title: t("onboarding.steps.projectTitle"),
        desc: t("onboarding.steps.projectDesc"),
        cta: t("onboarding.steps.projectCta"),
      };
    case "message":
      return {
        title: t("onboarding.steps.messageTitle"),
        desc: t("onboarding.steps.messageDesc"),
        cta: t("onboarding.steps.messageCta"),
      };
  }
}

export function OnboardingWelcome({
  onRunStep,
}: {
  /** Optional override for tests; defaults to live navigation & dialogs. */
  onRunStep?: (id: OnboardingStepId) => void;
} = {}): JSX.Element | null {
  useLocale();
  const nav = useNav();
  const onboarding = useOnboarding();

  if (!onboarding.ready || !onboarding.active) {
    return null;
  }

  const pct =
    onboarding.totalCount > 0
      ? Math.round((onboarding.completedCount / onboarding.totalCount) * 100)
      : 0;

  function runStep(id: OnboardingStepId): void {
    if (onRunStep) {
      onRunStep(id);
      return;
    }
    switch (id) {
      case "computer":
        nav.toUtilitySection("computers");
        return;
      case "agent":
        requestCreateAgent();
        return;
      case "project":
        requestCreateProject();
        return;
      case "message":
        if (onboarding.firstProjectId && onboarding.firstChannelId) {
          nav.toChannel(onboarding.firstProjectId, onboarding.firstChannelId);
        } else if (onboarding.firstProjectId) {
          nav.toWorkspace(onboarding.firstProjectId);
        }
        return;
    }
  }

  return (
    <div
      data-onboarding-welcome
      className="flex h-full min-h-0 flex-1 items-center justify-center overflow-y-auto px-(--space-section) py-(--space-section)"
    >
      <div className="w-full max-w-140">
        <div className="mb-(--space-group) inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--accent)_11%,transparent)] px-2.5 py-0.5 text-[11.5px] font-semibold text-accent">
          <ChangelogIcon className="size-3.5 shrink-0" aria-hidden />
          <span>
            {onboarding.isEmbedded
              ? t("onboarding.eyebrowEmbedded")
              : t("onboarding.eyebrowRemote")}
          </span>
        </div>

        <h1 className="font-serif text-2xl font-semibold tracking-tight text-text-primary">
          {t("onboarding.welcomeTitle")}
        </h1>
        <p className="mt-(--space-item) text-[13.5px] leading-relaxed text-text-muted">
          {onboarding.isEmbedded
            ? t("onboarding.welcomeDescEmbedded")
            : t("onboarding.welcomeDescRemote")}
        </p>

        <div className="mt-(--space-section) flex items-center gap-(--space-group)">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--text-primary)_7%,transparent)]">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="shrink-0 text-[11.5px] tabular-nums text-text-muted">
            {t("onboarding.progressCount", {
              done: onboarding.completedCount,
              total: onboarding.totalCount,
            })}
          </span>
        </div>

        <div className="mt-(--space-surface) flex flex-col gap-(--space-item)">
          {onboarding.steps.map((step, index) => {
            const copy = stepCopy(step.id);
            const isNext = step.id === onboarding.nextStepId;
            const disabled = step.id === "message" && !onboarding.firstProjectId;
            return (
              <div
                key={step.id}
                data-onboarding-step={step.id}
                data-done={step.done ? "true" : "false"}
                className={cn(
                  "flex items-center gap-(--space-group) rounded-(--card-radius) border px-(--space-surface) py-(--space-group) transition-colors",
                  isNext
                    ? "border-[color-mix(in_srgb,var(--accent)_45%,var(--border))] bg-bg-base shadow-xs"
                    : "border-border-subtle bg-[color-mix(in_srgb,var(--text-primary)_2.6%,var(--bg-base))]",
                  step.done && "opacity-70",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11.5px] font-semibold",
                    step.done
                      ? "border-[color-mix(in_srgb,var(--status-ok,#15803d)_60%,transparent)] bg-[color-mix(in_srgb,var(--status-ok,#15803d)_12%,transparent)] text-(--status-ok,#15803d)"
                      : isNext
                        ? "border-accent bg-[color-mix(in_srgb,var(--accent)_11%,transparent)] text-accent"
                        : "border-border text-text-muted",
                  )}
                >
                  {step.done ? <CheckIcon className="size-3.5" /> : index + 1}
                </span>

                <div className="min-w-0 flex-1">
                  <div
                    className={cn(
                      "text-[13.5px] font-semibold text-text-primary",
                      step.done && "text-text-muted line-through",
                    )}
                  >
                    {copy.title}
                  </div>
                  <div className="mt-0.5 text-xs leading-snug text-text-muted">{copy.desc}</div>
                </div>

                {step.done ? (
                  <span className="shrink-0 text-[11.5px] font-medium text-(--status-ok,#15803d)">
                    {t("onboarding.stepDone")}
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant={isNext ? "default" : "neutral"}
                    disabled={disabled}
                    title={disabled ? t("onboarding.steps.messageRequiresProject") : undefined}
                    onClick={() => runStep(step.id)}
                    className="shrink-0"
                  >
                    {copy.cta}
                  </Button>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onboarding.dismiss}
            className="rounded-(--control-radius) px-2 py-1 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            {t("onboarding.skipGuide")}
          </button>
        </div>
      </div>
    </div>
  );
}
