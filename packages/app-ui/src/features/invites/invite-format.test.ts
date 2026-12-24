import { describe, expect, it } from "vitest";
import {
  buildInviteUpdatePatch,
  formatDisplayInviteUrl,
  formatInviteUrl,
  initialExpiryChoiceForInvite,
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

  it("defaults existing timed or expired links to keep and permanent links to never", () => {
    const now = 1_700_000_000_000;
    expect(initialExpiryChoiceForInvite({ expires_at: null })).toBe("never");
    expect(initialExpiryChoiceForInvite({ expires_at: now + 12 * 60 * 60 * 1000 })).toBe("keep");
    expect(initialExpiryChoiceForInvite({ expires_at: now - 60_000 })).toBe("keep");

    expect(resolveExpiresAt("never", now)).toBeNull();
    expect(resolveExpiresAt("1d", now)).toBe(now + DAY_MS);
    expect(resolveExpiresAt("7d", now)).toBe(now + 7 * DAY_MS);
    expect(resolveExpiresAt("30d", now)).toBe(now + 30 * DAY_MS);
  });

  it("builds partial PATCH payloads without resetting expires_at when only max_uses changes", () => {
    const now = 1_700_000_000_000;
    const remaining12h = now + 12 * 60 * 60 * 1000;

    // Only changing max_uses on a timed link omits expires_at completely.
    expect(
      buildInviteUpdatePatch(
        { expires_at: remaining12h, max_uses: 5 },
        { expiryChoice: "keep", maxUses: 10 },
        now,
      ),
    ).toEqual({ max_uses: 10 });

    // Only changing max_uses on an already-expired link also preserves its expired timestamp.
    expect(
      buildInviteUpdatePatch(
        { expires_at: now - 60_000, max_uses: 5 },
        { expiryChoice: "keep", maxUses: 10 },
        now,
      ),
    ).toEqual({ max_uses: 10 });

    // Explicitly selecting 1d renews a 12h-remaining link to now + 1d without resending unchanged max_uses.
    expect(
      buildInviteUpdatePatch(
        { expires_at: remaining12h, max_uses: 5 },
        { expiryChoice: "1d", maxUses: 5 },
        now,
      ),
    ).toEqual({ expires_at: now + DAY_MS });

    // Clearing expiration on a timed link sends expires_at: null.
    expect(
      buildInviteUpdatePatch(
        { expires_at: remaining12h, max_uses: 5 },
        { expiryChoice: "never", maxUses: 5 },
        now,
      ),
    ).toEqual({ expires_at: null });

    // Only changing max_uses on a permanent link omits redundant expires_at: null.
    expect(
      buildInviteUpdatePatch(
        { expires_at: null, max_uses: 5 },
        { expiryChoice: "never", maxUses: 10 },
        now,
      ),
    ).toEqual({ max_uses: 10 });

    // Unchanged drafts return null so no empty PATCH is sent.
    expect(
      buildInviteUpdatePatch(
        { expires_at: remaining12h, max_uses: 5 },
        { expiryChoice: "keep", maxUses: 5 },
        now,
      ),
    ).toBeNull();
    expect(
      buildInviteUpdatePatch(
        { expires_at: null, max_uses: null },
        { expiryChoice: "never", maxUses: null },
        now,
      ),
    ).toBeNull();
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
