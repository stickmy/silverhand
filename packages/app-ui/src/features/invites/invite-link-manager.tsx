import { useState } from "react";
import * as Select from "@radix-ui/react-select";
import { buildInviteUrl, type InviteLinkDto } from "@silverhand/shared";
import { ChevronDownIcon, LinkIcon, PlusIcon, SpinnerIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_TRIGGER_CLASS,
  FilterSelectItem,
} from "@/components/ui/filter-select";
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
type MaxUsesPreset = "unlimited" | "1" | "5" | "25" | "custom";

const GROUP_SURFACE_CLASS =
  "flex flex-col divide-y divide-border-subtle overflow-hidden rounded-(--card-radius) border border-border-subtle bg-bg-floating";
const ACTION_ROW_CLASS =
  "flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-text-primary transition-colors hover:bg-bg-hover focus-outline disabled:pointer-events-none disabled:text-text-muted";

function formatInviteUrl(serverUrl: string | undefined, code: string): string {
  if (!serverUrl) return code;
  try {
    return buildInviteUrl(serverUrl, code);
  } catch {
    return code;
  }
}

function formatDisplayInviteUrl(url: string, code: string): string {
  const stripped = url.replace(/^https?:\/\//i, "");
  return stripped || code;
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
  /** Matches the host's section heading scale: `panel` for Channel Settings, `compact` for Workspace Members. */
  headerVariant?: "panel" | "compact";
}

export function InviteLinkManager({
  workspaceId,
  conversationId = null,
  hideHeader = false,
  headerVariant = "panel",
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
  const [maxUsesPreset, setMaxUsesPreset] = useState<MaxUsesPreset>("unlimited");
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
      setMaxUsesPreset("unlimited");
      setMaxUsesDraft("10");
    } else if (invite.max_uses === 1 || invite.max_uses === 5 || invite.max_uses === 25) {
      setMaxUsesPreset(String(invite.max_uses) as MaxUsesPreset);
      setMaxUsesDraft(String(invite.max_uses));
    } else {
      setMaxUsesPreset("custom");
      setMaxUsesDraft(String(invite.max_uses));
    }
  };

  const resolveMaxUses = (): { valid: boolean; value: number | null } => {
    if (maxUsesPreset === "unlimited") return { valid: true, value: null };
    if (maxUsesPreset === "1" || maxUsesPreset === "5" || maxUsesPreset === "25") {
      return { valid: true, value: Number.parseInt(maxUsesPreset, 10) };
    }
    const parsed = Number.parseInt(maxUsesDraft.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return { valid: false, value: null };
    }
    return { valid: true, value: parsed };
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

    const maxUses = resolveMaxUses();
    if (!maxUses.valid) return;

    try {
      await updateInvite.mutateAsync({
        inviteId: invite.id,
        patch: {
          expires_at: nextExpiresAt,
          max_uses: maxUses.value,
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

  const headingClass =
    headerVariant === "compact"
      ? "text-(length:--text-badge) font-medium uppercase tracking-wider text-text-muted"
      : "text-xs font-semibold uppercase tracking-wide text-text-secondary";
  const sectionGapClass = headerVariant === "compact" ? "gap-1.5" : "gap-3";
  const maxUsesValidity = resolveMaxUses();

  return (
    <section className={`flex flex-col ${sectionGapClass}`}>
      {!hideHeader ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className={headingClass}>{t("invites.title")}</h3>
          {invites.length > 0 ? (
            <button
              type="button"
              disabled={createInvite.isPending}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1 text-xs font-medium text-text-muted transition-colors hover:text-text-primary focus-outline disabled:pointer-events-none disabled:opacity-50"
            >
              {createInvite.isPending ? (
                <SpinnerIcon className="size-3 animate-spin" />
              ) : (
                <PlusIcon className="size-3" />
              )}
              <span>{t("invites.createNew")}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div data-settings-group className={GROUP_SURFACE_CLASS}>
        {invitesQuery.isLoading ? (
          <div className="flex min-h-10 items-center gap-2.5 px-3 py-2 text-xs text-text-muted">
            <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-text-secondary" />
            <span>{t("common.loading")}</span>
          </div>
        ) : invites.length === 0 ? (
          <button
            type="button"
            disabled={createInvite.isPending}
            onClick={() => void handleCreate()}
            className={ACTION_ROW_CLASS}
          >
            {createInvite.isPending ? (
              <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-text-secondary" />
            ) : (
              <LinkIcon className="size-3.5 shrink-0 text-text-secondary" />
            )}
            <span className="min-w-0 flex-1">
              {createInvite.isPending ? t("invites.creating") : t("invites.create")}
            </span>
            <PlusIcon className="size-3.5 shrink-0 text-text-muted" />
          </button>
        ) : (
          <>
            {invites.map((invite) => {
              const url = formatInviteUrl(serverUrl, invite.code);
              const displayUrl = formatDisplayInviteUrl(url, invite.code);
              const expiryMeta = formatExpiryMeta(invite.expires_at, locale);
              const usesMeta = formatUsesMeta(invite.use_count, invite.max_uses);
              const isEditing = editingId === invite.id;

              return (
                <div key={invite.id} className="flex flex-col">
                  <div className="flex flex-col gap-1.5 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <LinkIcon className="size-3.5 shrink-0 text-text-secondary" />
                      <button
                        type="button"
                        title={url}
                        onClick={() => void copyLink(invite)}
                        className="min-w-0 flex-1 truncate text-left font-mono text-xs text-text-primary hover:underline focus-outline"
                      >
                        {displayUrl}
                      </button>
                      <Button
                        type="button"
                        variant="neutral"
                        size="sm"
                        onClick={() => void copyLink(invite)}
                        className="shrink-0 gap-1.5 text-xs"
                      >
                        <CopyFeedbackIcon copied={copiedId === invite.id} />
                        <span>{t("invites.copyLink")}</span>
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pl-5.5 text-[11px] leading-tight text-text-muted">
                      <div className="flex flex-wrap items-center gap-x-1.5">
                        <span className={expiryMeta.expired ? "text-error" : undefined}>
                          {expiryMeta.label}
                        </span>
                        <span aria-hidden>·</span>
                        <span className={usesMeta.exhausted ? "text-error" : undefined}>
                          {usesMeta.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => beginEdit(invite)}
                          className={`transition-colors focus-outline ${
                            isEditing
                              ? "font-medium text-text-primary"
                              : "text-text-secondary hover:text-text-primary"
                          }`}
                        >
                          {t("invites.editLimits")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(invite)}
                          className="text-text-muted transition-colors hover:text-error focus-outline"
                        >
                          {t("invites.revoke")}
                        </button>
                      </div>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="flex flex-col gap-2.5 border-t border-border-subtle px-3 py-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="flex min-w-0 flex-col gap-1">
                          <Label>{t("invites.expiryLabel")}</Label>
                          <Select.Root
                            value={expiryPreset}
                            onValueChange={(value) => setExpiryPreset(value as ExpiryPreset)}
                          >
                            <Select.Trigger
                              className={FILTER_SELECT_TRIGGER_CLASS}
                              aria-label={t("invites.expiryLabel")}
                            >
                              <Select.Value />
                              <Select.Icon>
                                <ChevronDownIcon className="size-3.5" />
                              </Select.Icon>
                            </Select.Trigger>
                            <Select.Portal>
                              <Select.Content
                                position="popper"
                                sideOffset={4}
                                data-dropdown-frame
                                className={FILTER_SELECT_CONTENT_CLASS}
                              >
                                <Select.Viewport className="p-1">
                                  <FilterSelectItem value="never">
                                    {t("invites.expiryNever")}
                                  </FilterSelectItem>
                                  <FilterSelectItem value="1d">
                                    {t("invites.expiry1d")}
                                  </FilterSelectItem>
                                  <FilterSelectItem value="7d">
                                    {t("invites.expiry7d")}
                                  </FilterSelectItem>
                                  <FilterSelectItem value="30d">
                                    {t("invites.expiry30d")}
                                  </FilterSelectItem>
                                </Select.Viewport>
                              </Select.Content>
                            </Select.Portal>
                          </Select.Root>
                        </div>

                        <div className="flex min-w-0 flex-col gap-1">
                          <Label>{t("invites.maxUsesLabel")}</Label>
                          <Select.Root
                            value={maxUsesPreset}
                            onValueChange={(value) => {
                              const next = value as MaxUsesPreset;
                              setMaxUsesPreset(next);
                              if (next === "1" || next === "5" || next === "25") {
                                setMaxUsesDraft(next);
                              }
                            }}
                          >
                            <Select.Trigger
                              className={FILTER_SELECT_TRIGGER_CLASS}
                              aria-label={t("invites.maxUsesLabel")}
                            >
                              <Select.Value />
                              <Select.Icon>
                                <ChevronDownIcon className="size-3.5" />
                              </Select.Icon>
                            </Select.Trigger>
                            <Select.Portal>
                              <Select.Content
                                position="popper"
                                sideOffset={4}
                                data-dropdown-frame
                                className={FILTER_SELECT_CONTENT_CLASS}
                              >
                                <Select.Viewport className="p-1">
                                  <FilterSelectItem value="unlimited">
                                    {t("invites.maxUsesUnlimited")}
                                  </FilterSelectItem>
                                  <FilterSelectItem value="1">1</FilterSelectItem>
                                  <FilterSelectItem value="5">5</FilterSelectItem>
                                  <FilterSelectItem value="25">25</FilterSelectItem>
                                  <FilterSelectItem value="custom">
                                    {t("invites.maxUsesCustom")}
                                  </FilterSelectItem>
                                </Select.Viewport>
                              </Select.Content>
                            </Select.Portal>
                          </Select.Root>
                        </div>
                      </div>

                      {maxUsesPreset === "custom" ? (
                        <Input
                          type="number"
                          min={1}
                          value={maxUsesDraft}
                          placeholder={t("invites.maxUsesCustomPlaceholder")}
                          onChange={(e) => setMaxUsesDraft(e.target.value)}
                          className="h-8 text-xs"
                        />
                      ) : null}

                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="cancel"
                          size="sm"
                          className="text-xs"
                          onClick={() => setEditingId(null)}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          className="text-xs"
                          disabled={updateInvite.isPending || !maxUsesValidity.valid}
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
              <button
                type="button"
                disabled={createInvite.isPending}
                onClick={() => void handleCreate()}
                className={ACTION_ROW_CLASS}
              >
                {createInvite.isPending ? (
                  <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-text-secondary" />
                ) : (
                  <PlusIcon className="size-3.5 shrink-0 text-text-secondary" />
                )}
                <span className="min-w-0 flex-1">{t("invites.createNew")}</span>
              </button>
            ) : null}
          </>
        )}
      </div>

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
