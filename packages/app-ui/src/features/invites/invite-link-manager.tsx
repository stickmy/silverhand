import { useState } from "react";
import { buildInviteUrl, type InviteLinkDto } from "@silverhand/shared";
import { EditIcon, LinkIcon, PlusIcon, SpinnerIcon, UnlinkIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyFeedbackIcon } from "@/features/messages/components/copy-feedback-icon";
import { useServerEnvironment } from "@/features/session/server-environment";
import { toast } from "@/lib/toast";
import { t, useLocale } from "@/lib/i18n";
import {
  describeInviteApiError,
  useCreateInviteLink,
  useInviteLinks,
  useRevokeInviteLink,
  useUpdateInviteLink,
} from "./hooks";

const EMPTY_INVITES: InviteLinkDto[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

type ExpiryPreset = "never" | "1d" | "7d" | "30d";

function formatInviteUrl(serverUrl: string | undefined, code: string): string {
  if (!serverUrl) return code;
  try {
    return buildInviteUrl(serverUrl, code);
  } catch {
    return code;
  }
}

function formatExpiryMeta(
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

function formatUsesMeta(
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

export interface InviteLinkManagerProps {
  workspaceId: string;
  conversationId?: string | null;
  /** Compact heading omitted when hosted inside a dedicated dialog that already has a title. */
  hideHeader?: boolean;
}

export function InviteLinkManager({
  workspaceId,
  conversationId = null,
  hideHeader = false,
}: InviteLinkManagerProps): JSX.Element {
  const locale = useLocale();
  const env = useServerEnvironment();
  const invitesQuery = useInviteLinks(workspaceId, conversationId, true);
  const createInvite = useCreateInviteLink(workspaceId, conversationId);
  const updateInvite = useUpdateInviteLink(workspaceId, conversationId);
  const revokeInvite = useRevokeInviteLink(workspaceId, conversationId);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("never");
  const [maxUsesMode, setMaxUsesMode] = useState<"unlimited" | "custom">("unlimited");
  const [maxUsesDraft, setMaxUsesDraft] = useState("10");
  const [revokeTarget, setRevokeTarget] = useState<InviteLinkDto | null>(null);

  const invites = invitesQuery.data ?? EMPTY_INVITES;
  const serverUrl = env.data?.url;

  const copyLink = async (invite: InviteLinkDto): Promise<void> => {
    const url = formatInviteUrl(serverUrl, invite.code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(invite.id);
      toast.success(t("invites.copied"));
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === invite.id ? null : cur));
      }, 1800);
    } catch {
      toast.error(t("common.copyFailed"));
    }
  };

  const handleCreate = async (): Promise<void> => {
    try {
      const created = await createInvite.mutateAsync({});
      await copyLink(created);
    } catch (err) {
      toast.error(describeInviteApiError(err));
    }
  };

  const beginEdit = (invite: InviteLinkDto): void => {
    if (editingId === invite.id) {
      setEditingId(null);
      return;
    }
    setEditingId(invite.id);
    if (invite.expires_at === null) {
      setExpiryPreset("never");
    } else {
      const remaining = invite.expires_at - Date.now();
      if (remaining <= 2 * DAY_MS) setExpiryPreset("1d");
      else if (remaining <= 14 * DAY_MS) setExpiryPreset("7d");
      else setExpiryPreset("30d");
    }
    if (invite.max_uses === null) {
      setMaxUsesMode("unlimited");
      setMaxUsesDraft("10");
    } else {
      setMaxUsesMode("custom");
      setMaxUsesDraft(String(invite.max_uses));
    }
  };

  const saveEdit = async (invite: InviteLinkDto): Promise<void> => {
    const now = Date.now();
    const nextExpiresAt =
      expiryPreset === "never"
        ? null
        : expiryPreset === "1d"
          ? now + DAY_MS
          : expiryPreset === "7d"
            ? now + 7 * DAY_MS
            : now + 30 * DAY_MS;

    let nextMaxUses: number | null = null;
    if (maxUsesMode === "custom") {
      const parsed = Number.parseInt(maxUsesDraft.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        return;
      }
      nextMaxUses = parsed;
    }

    try {
      await updateInvite.mutateAsync({
        inviteId: invite.id,
        patch: {
          expires_at: nextExpiresAt,
          max_uses: nextMaxUses,
        },
      });
      setEditingId(null);
    } catch (err) {
      toast.error(describeInviteApiError(err));
    }
  };

  const confirmRevoke = async (): Promise<void> => {
    if (!revokeTarget) return;
    try {
      await revokeInvite.mutateAsync(revokeTarget.id);
      if (editingId === revokeTarget.id) setEditingId(null);
      toast.success(t("invites.revokedToast"));
      setRevokeTarget(null);
    } catch (err) {
      toast.error(describeInviteApiError(err));
    }
  };

  const heading = conversationId ? t("invites.channelTitle") : t("invites.projectTitle");

  return (
    <section className="flex flex-col gap-2">
      {!hideHeader ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-(length:--text-meta) font-semibold tracking-wider text-text-muted uppercase">
            <LinkIcon className="size-3.5" />
            <span>{heading}</span>
          </div>
          {invites.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={createInvite.isPending}
              onClick={() => void handleCreate()}
              className="h-6 px-2 text-xs"
            >
              <PlusIcon className="size-3" />
              {t("invites.createNew")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {invitesQuery.isLoading ? (
        <div className="flex h-10 items-center gap-2 text-xs text-text-muted">
          <SpinnerIcon className="size-3.5 animate-spin" />
          <span>{t("common.loading")}</span>
        </div>
      ) : invites.length === 0 ? (
        <div className="flex items-center justify-between gap-3 rounded-(--control-radius) border-(length:--control-border-width) border-border-subtle bg-bg-inset px-3 py-2.5">
          <p className="text-xs text-text-muted">{t("invites.emptyHint")}</p>
          <Button
            variant="primary"
            size="sm"
            disabled={createInvite.isPending}
            onClick={() => void handleCreate()}
            className="shrink-0"
          >
            {createInvite.isPending ? t("invites.creating") : t("invites.create")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {invites.map((invite) => {
            const url = formatInviteUrl(serverUrl, invite.code);
            const expiryMeta = formatExpiryMeta(invite.expires_at, locale);
            const usesMeta = formatUsesMeta(invite.use_count, invite.max_uses);
            const isEditing = editingId === invite.id;
            const inactive = expiryMeta.expired || usesMeta.exhausted;

            return (
              <div
                key={invite.id}
                className="flex flex-col gap-2 rounded-(--control-radius) border-(length:--control-border-width) border-border-subtle bg-bg-base p-2.5"
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={url}
                    aria-label={heading}
                    onFocus={(e) => e.currentTarget.select()}
                    className="h-7 min-w-0 flex-1 truncate rounded-(--control-radius) border-(length:--control-border-width) border-border-subtle bg-bg-inset px-2 font-mono text-xs text-text-primary focus-outline"
                  />
                  <Button
                    variant="neutral"
                    size="sm"
                    onClick={() => void copyLink(invite)}
                    className="h-7 shrink-0 px-2.5 text-xs"
                  >
                    <CopyFeedbackIcon copied={copiedId === invite.id} />
                    <span>{t("invites.copyLink")}</span>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={inactive ? "text-error" : undefined}>{expiryMeta.label}</span>
                    <span aria-hidden>·</span>
                    <span className={usesMeta.exhausted ? "text-error" : undefined}>
                      {usesMeta.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => beginEdit(invite)}
                      className="inline-flex h-6 items-center gap-1 rounded-(--control-radius) px-1.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
                    >
                      <EditIcon className="size-3" />
                      <span>{t("invites.editLimits")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRevokeTarget(invite)}
                      className="inline-flex h-6 items-center gap-1 rounded-(--control-radius) px-1.5 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-error focus-outline"
                    >
                      <UnlinkIcon className="size-3" />
                      <span>{t("invites.revoke")}</span>
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="mt-1 flex flex-col gap-3 border-t border-border-subtle pt-2.5">
                    <div className="flex flex-col gap-1.5">
                      <Label>{t("invites.expiryLabel")}</Label>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            ["never", t("invites.expiryNever")],
                            ["1d", t("invites.expiry1d")],
                            ["7d", t("invites.expiry7d")],
                            ["30d", t("invites.expiry30d")],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setExpiryPreset(value)}
                            className={`h-7 rounded-(--control-radius) border-(length:--control-border-width) px-2.5 text-xs transition-colors focus-outline ${
                              expiryPreset === value
                                ? "border-text-primary bg-bg-selected font-medium text-text-primary"
                                : "border-border-subtle bg-bg-base text-text-secondary hover:border-border"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label>{t("invites.maxUsesLabel")}</Label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setMaxUsesMode("unlimited")}
                          className={`h-7 rounded-(--control-radius) border-(length:--control-border-width) px-2.5 text-xs transition-colors focus-outline ${
                            maxUsesMode === "unlimited"
                              ? "border-text-primary bg-bg-selected font-medium text-text-primary"
                              : "border-border-subtle bg-bg-base text-text-secondary hover:border-border"
                          }`}
                        >
                          {t("invites.maxUsesUnlimited")}
                        </button>
                        {([1, 5, 25] as const).map((preset) => {
                          const selected =
                            maxUsesMode === "custom" && maxUsesDraft === String(preset);
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setMaxUsesMode("custom");
                                setMaxUsesDraft(String(preset));
                              }}
                              className={`h-7 rounded-(--control-radius) border-(length:--control-border-width) px-2.5 text-xs transition-colors focus-outline ${
                                selected
                                  ? "border-text-primary bg-bg-selected font-medium text-text-primary"
                                  : "border-border-subtle bg-bg-base text-text-secondary hover:border-border"
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                        <Input
                          type="number"
                          min={1}
                          value={maxUsesMode === "custom" ? maxUsesDraft : ""}
                          placeholder={t("invites.maxUsesCustomPlaceholder")}
                          onFocus={() => setMaxUsesMode("custom")}
                          onChange={(e) => {
                            setMaxUsesMode("custom");
                            setMaxUsesDraft(e.target.value);
                          }}
                          className="h-7 w-24 text-xs"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <Button variant="cancel" size="sm" onClick={() => setEditingId(null)}>
                        {t("common.cancel")}
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={
                          updateInvite.isPending ||
                          (maxUsesMode === "custom" &&
                            (!Number.isFinite(Number.parseInt(maxUsesDraft.trim(), 10)) ||
                              Number.parseInt(maxUsesDraft.trim(), 10) < 1))
                        }
                        onClick={() => void saveEdit(invite)}
                      >
                        {updateInvite.isPending ? t("invites.saving") : t("invites.save")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}

          {hideHeader ? (
            <div className="flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                disabled={createInvite.isPending}
                onClick={() => void handleCreate()}
              >
                <PlusIcon className="size-3.5" />
                {t("invites.createNew")}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title={t("invites.revokeConfirmTitle")}
        description={t("invites.revokeConfirmDescription")}
        confirmLabel={t("invites.revoke")}
        pendingLabel={t("invites.revoking")}
        pending={revokeInvite.isPending}
        variant="destructive"
        onConfirm={confirmRevoke}
      />
    </section>
  );
}
