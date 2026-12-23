import { buildInviteUrl, type InviteLinkDto } from "@silverhand/shared";
import { t } from "@/lib/i18n";

const DAY_MS = 24 * 60 * 60 * 1000;

export type InviteExpiryPreset = "never" | "1d" | "7d" | "30d";

export function formatInviteUrl(serverUrl: string | undefined, code: string): string {
  if (!serverUrl) return code;
  try {
    return buildInviteUrl(serverUrl, code);
  } catch {
    return code;
  }
}

export function formatDisplayInviteUrl(url: string, code: string): string {
  const stripped = url.replace(/^https?:\/\//i, "");
  return stripped || code;
}

export function formatExpiryMeta(
  expiresAt: number | null,
  locale: string,
): { label: string; expired: boolean } {
  if (expiresAt === null) {
    return { label: t("invites.neverExpires"), expired: false };
  }
  if (Date.now() >= expiresAt) {
    return { label: t("invites.expiredBadge"), expired: true };
  }
  const dateStr = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
  }).format(new Date(expiresAt));
  return { label: t("invites.expiresAt", { date: dateStr }), expired: false };
}

export function formatUsesMeta(
  useCount: number,
  maxUses: number | null,
): { label: string; exhausted: boolean } {
  if (maxUses !== null) {
    return {
      label: t("invites.usesOfMax", { used: useCount, max: maxUses }),
      exhausted: useCount >= maxUses,
    };
  }
  if (useCount === 0) {
    return { label: t("invites.unlimitedUses"), exhausted: false };
  }
  if (useCount === 1) {
    return {
      label: `${t("invites.unlimitedUses")} · ${t("invites.usesCountOne")}`,
      exhausted: false,
    };
  }
  return {
    label: `${t("invites.unlimitedUses")} · ${t("invites.usesCount", { count: useCount })}`,
    exhausted: false,
  };
}

export function parseMaxUsesDraft(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { valid: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return { valid: false, value: null };
  return { valid: true, value: parsed };
}

export function expiryPresetForInvite(
  invite: Pick<InviteLinkDto, "expires_at">,
  now: number = Date.now(),
): InviteExpiryPreset {
  if (invite.expires_at === null) {
    return "never";
  }
  const remaining = invite.expires_at - now;
  if (remaining <= 2 * DAY_MS) return "1d";
  if (remaining <= 14 * DAY_MS) return "7d";
  return "30d";
}

export function resolveExpiresAt(
  preset: InviteExpiryPreset,
  now: number = Date.now(),
): number | null {
  if (preset === "never") return null;
  if (preset === "1d") return now + DAY_MS;
  if (preset === "7d") return now + 7 * DAY_MS;
  return now + 30 * DAY_MS;
}
