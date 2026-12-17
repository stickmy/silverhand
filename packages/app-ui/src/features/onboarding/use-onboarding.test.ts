import { describe, expect, it } from "vitest";
import { deriveOnboardingState } from "./use-onboarding";
import type { OnboardingRecord } from "./onboarding-storage";

const EMPTY_RECORD: OnboardingRecord = {
  dismissed: false,
  completed: false,
  firstMessageSent: false,
  seenIncomplete: false,
};

describe("deriveOnboardingState", () => {
  it("shows 4 steps in remote mode for a brand-new user", () => {
    const res = deriveOnboardingState({
      isEmbedded: false,
      hasComputer: false,
      hasAgent: false,
      hasProject: false,
      record: EMPTY_RECORD,
    });
    expect(res.steps.map((s) => s.id)).toEqual(["computer", "agent", "project", "message"]);
    expect(res.completedCount).toBe(0);
    expect(res.totalCount).toBe(4);
    expect(res.nextStepId).toBe("computer");
    expect(res.active).toBe(true);
    expect(res.isVeteranAutoComplete).toBe(false);
  });

  it("omits Computer step in embedded mode", () => {
    const res = deriveOnboardingState({
      isEmbedded: true,
      hasComputer: true,
      hasAgent: false,
      hasProject: false,
      record: EMPTY_RECORD,
    });
    expect(res.steps.map((s) => s.id)).toEqual(["agent", "project", "message"]);
    expect(res.totalCount).toBe(3);
    expect(res.nextStepId).toBe("agent");
    expect(res.active).toBe(true);
  });

  it("auto-completes silently for existing veteran users with all prerequisites already present", () => {
    const res = deriveOnboardingState({
      isEmbedded: false,
      hasComputer: true,
      hasAgent: true,
      hasProject: true,
      record: EMPTY_RECORD,
    });
    expect(res.isVeteranAutoComplete).toBe(true);
    expect(res.allDone).toBe(true);
    expect(res.active).toBe(false);
  });

  it("keeps tracking message step for new users who were seen incomplete and just finished setup", () => {
    const res = deriveOnboardingState({
      isEmbedded: true,
      hasComputer: true,
      hasAgent: true,
      hasProject: true,
      record: { ...EMPTY_RECORD, seenIncomplete: true },
    });
    expect(res.isVeteranAutoComplete).toBe(false);
    expect(res.completedCount).toBe(2);
    expect(res.nextStepId).toBe("message");
    expect(res.active).toBe(true);
  });

  it("finishes cleanly once first message is sent", () => {
    const res = deriveOnboardingState({
      isEmbedded: true,
      hasComputer: true,
      hasAgent: true,
      hasProject: true,
      record: { ...EMPTY_RECORD, seenIncomplete: true, firstMessageSent: true },
    });
    expect(res.allDone).toBe(true);
    expect(res.active).toBe(false);
  });

  it("stays inactive once dismissed", () => {
    const res = deriveOnboardingState({
      isEmbedded: true,
      hasComputer: true,
      hasAgent: false,
      hasProject: false,
      record: { ...EMPTY_RECORD, dismissed: true, seenIncomplete: true },
    });
    expect(res.active).toBe(false);
  });
});
