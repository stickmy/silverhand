import { useEffect, useState } from "react";
import { CheckIcon, CloseIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { t, useLocale } from "@/lib/i18n";
import { useNav } from "@/router";
import { requestCreateAgent, requestCreateProject } from "./onboarding-storage";
import { useOnboarding, type OnboardingStepId } from "./use-onboarding";

function stepLabel(id: OnboardingStepId): string {
  switch (id) {
    case "computer":
      return t("onboarding.steps.computerTitle");
    case "agent":
      return t("onboarding.steps.agentTitle");
    case "project":
      return t("onboarding.steps.projectTitle");
    case "message":
      return t("onboarding.steps.messageTitle");
  }
}

/** Compact progress card docked at the bottom of the desktop chat sidebar
 *  while the viewer is inside a conversation and still has remaining steps. */
export function OnboardingSidebarDock({
  visible,
  defaultExpanded = true,
}: {
  visible: boolean;
  /** Starts collapsed while the Welcome card is already open on the stage, and
   *  auto-expands once the viewer enters a conversation. */
  defaultExpanded?: boolean;
}): JSX.Element | null {
  useLocale();
  const nav = useNav();
  const onboarding = useOnboarding();
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  if (!visible || !onboarding.ready || !onboarding.active) {
    return null;
  }

  const pct = onboarding.totalCount > 0 ? onboarding.completedCount / onboarding.totalCount : 0;
  const circumference = 50.2;
  const dash = Math.round(pct * circumference);

  function runStep(id: OnboardingStepId): void {
    switch (id) {
      case "computer":
        nav.toUtilitySection("computers");
        return;
      case "agent":
        requestCreateAgent();
        nav.toUtilitySection("members");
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
    <div data-onboarding-dock className="shrink-0 border-t border-border-subtle px-2 pt-2 pb-2">
      <div className="overflow-hidden rounded-(--card-radius,10px) border border-border-subtle bg-[color-mix(in_srgb,var(--text-primary)_2.6%,var(--bg-base))]">
        <div className="flex items-center gap-2 px-2.5 py-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={t("onboarding.dockToggle")}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" className="shrink-0" aria-hidden>
              <circle cx="10" cy="10" r="8" fill="none" stroke="var(--border)" strokeWidth="2.2" />
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2.2"
                strokeDasharray={`${dash} ${circumference}`}
                strokeLinecap="round"
                transform="rotate(-90 10 10)"
              />
            </svg>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold leading-tight text-text-primary">
                {t("onboarding.dockTitle")}
              </div>
              <div className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                {t("onboarding.progressCount", {
                  done: onboarding.completedCount,
                  total: onboarding.totalCount,
                })}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onboarding.dismiss}
            aria-label={t("onboarding.dockHide")}
            title={t("onboarding.dockHide")}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            <CloseIcon className="size-3.5" />
          </button>
        </div>

        {expanded ? (
          <div className="flex flex-col gap-0.5 border-t border-border-subtle p-1.5">
            {onboarding.steps.map((step) => {
              const isNext = step.id === onboarding.nextStepId;
              const disabled = step.done || (step.id === "message" && !onboarding.firstProjectId);
              return (
                <button
                  key={step.id}
                  type="button"
                  disabled={disabled}
                  title={
                    !step.done && step.id === "message" && !onboarding.firstProjectId
                      ? t("onboarding.steps.messageRequiresProject")
                      : undefined
                  }
                  onClick={() => {
                    if (!disabled) runStep(step.id);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[11.5px] transition-colors",
                    step.done
                      ? "cursor-default text-text-muted line-through"
                      : disabled
                        ? "cursor-not-allowed text-text-muted/70"
                        : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                      step.done
                        ? "border-[color-mix(in_srgb,var(--status-ok,#15803d)_60%,transparent)] bg-[color-mix(in_srgb,var(--status-ok,#15803d)_12%,transparent)] text-(--status-ok,#15803d)"
                        : isNext
                          ? "border-accent bg-[color-mix(in_srgb,var(--accent)_11%,transparent)]"
                          : "border-border",
                    )}
                  >
                    {step.done ? <CheckIcon className="size-2.5" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{stepLabel(step.id)}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
