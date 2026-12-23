import { describe, expect, it } from "vitest";
import {
  expiryPresetForInvite,
  formatDisplayInviteUrl,
  formatInviteUrl,
  parseMaxUsesDraft,
  resolveExpiresAt,
} from "./invite-format";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("invite-format", () => {
  it("formats invite URLs and strips protocol for display", () => {
    const url = formatInviteUrl("https://api.silverhand.build", "abc123");
    expect(url).toBe("https://api.silverhand.build/invite/abc123");
    expect(formatDisplayInviteUrl(url, "abc123")).toBe("api.silverhand.build/invite/abc123");
    expect(formatInviteUrl(undefined, "abc123")).toBe("abc123");
  });

  it("maps expiry timestamps to presets and back", () => {
    const now = 1_700_000_000_000;
    expect(expiryPresetForInvite({ expires_at: null }, now)).toBe("never");
    expect(expiryPresetForInvite({ expires_at: now + DAY_MS }, now)).toBe("1d");
    expect(expiryPresetForInvite({ expires_at: now + 7 * DAY_MS }, now)).toBe("7d");
    expect(expiryPresetForInvite({ expires_at: now + 30 * DAY_MS }, now)).toBe("30d");

    expect(resolveExpiresAt("never", now)).toBeNull();
    expect(resolveExpiresAt("1d", now)).toBe(now + DAY_MS);
    expect(resolveExpiresAt("7d", now)).toBe(now + 7 * DAY_MS);
    expect(resolveExpiresAt("30d", now)).toBe(now + 30 * DAY_MS);
  });

  it("validates positive integer or unlimited max uses drafts", () => {
    expect(parseMaxUsesDraft("")).toEqual({ valid: true, value: null });
    expect(parseMaxUsesDraft("  ")).toEqual({ valid: true, value: null });
    expect(parseMaxUsesDraft("5")).toEqual({ valid: true, value: 5 });
    expect(parseMaxUsesDraft("0")).toEqual({ valid: false, value: null });
    expect(parseMaxUsesDraft("-2")).toEqual({ valid: false, value: null });
    expect(parseMaxUsesDraft("abc")).toEqual({ valid: false, value: null });
  });
});
