import { describe, expect, it } from "vitest";
import {
  dismissOnboarding,
  markOnboardingFirstMessageSent,
  onboardingStorageKey,
  patchOnboardingRecord,
  readOnboardingRecord,
  requestCreateAgent,
  subscribeCreateAgentRequest,
} from "./onboarding-storage";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("onboarding-storage", () => {
  it("scopes keys per user and falls back to local", () => {
    expect(onboardingStorageKey("u_123")).toBe("silverhand:onboarding:v1:u_123");
    expect(onboardingStorageKey(null)).toBe("silverhand:onboarding:v1:local");
    expect(onboardingStorageKey("")).toBe("silverhand:onboarding:v1:local");
  });

  it("reads default false flags when empty or malformed", () => {
    const store = memoryStorage();
    expect(readOnboardingRecord("u_1", store)).toEqual({
      dismissed: false,
      completed: false,
      firstMessageSent: false,
      seenIncomplete: false,
    });
    store.setItem(onboardingStorageKey("u_1"), "{bad json");
    expect(readOnboardingRecord("u_1", store)).toEqual({
      dismissed: false,
      completed: false,
      firstMessageSent: false,
      seenIncomplete: false,
    });
  });

  it("patches, dismisses, and records first message sent independently", () => {
    const store = memoryStorage();
    patchOnboardingRecord({ seenIncomplete: true }, "u_1", store);
    markOnboardingFirstMessageSent("u_1", store);
    dismissOnboarding("u_1", store);

    expect(readOnboardingRecord("u_1", store)).toEqual({
      dismissed: true,
      completed: false,
      firstMessageSent: true,
      seenIncomplete: true,
    });
    expect(readOnboardingRecord("u_2", store).dismissed).toBe(false);
  });

  it("buffers requestCreateAgent until the Members shell subscribes", () => {
    let calls = 0;
    requestCreateAgent();
    const unsub = subscribeCreateAgentRequest(() => {
      calls += 1;
    });
    expect(calls).toBe(1);
    requestCreateAgent();
    expect(calls).toBe(2);
    unsub();
  });
});
