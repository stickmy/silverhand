import { useState } from "react";
import * as Select from "@radix-ui/react-select";
import { buildInviteUrl, type InviteLinkDto } from "@silverhand/shared";
import { ChevronDownIcon, DeleteIcon, EditIcon, PlusIcon, SpinnerIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SkeletonBlock, SkeletonRegion } from "@/components/layout/skeleton";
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

const GROUP_SURFACE_CLASS =
  "flex flex-col divide-y divide-border-subtle overflow-hidden rounded-(--card-radius) border border-border-subtle bg-bg-floating";
const ICON_ACTION_CLASS =
  "inline-flex size-7 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline";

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

function parseMaxUsesDraft(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { valid: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return { valid: false, value: null };
  return { valid: true, value: parsed };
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
  const [maxUsesDraft, setMaxUsesDraft] = useState("");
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
    setMaxUsesDraft(invite.max_uses === null ? "" : String(invite.max_uses));
  };

  const maxUsesValidity = parseMaxUsesDraft(maxUsesDraft);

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

    if (!maxUsesValidity.valid) return;

    try {
      await updateInvite.mutateAsync({
        inviteId: invite.id,
        patch: {
          expires_at: nextExpiresAt,
          max_uses: maxUsesValidity.value,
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

  const newLinkTrigger = (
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
  );

  return (
    <section className={`flex flex-col ${sectionGapClass}`}>
      {!hideHeader ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className={headingClass}>{t("invites.title")}</h3>
          {newLinkTrigger}
        </div>
      ) : (
        <div className="flex justify-end">{newLinkTrigger}</div>
      )}

      {invitesQuery.isLoading ? (
        <SkeletonRegion label={t("common.loading")}>
          <div className="flex items-center justify-between gap-3 py-1">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <SkeletonBlock className="h-3 w-44 max-w-[75%]" />
              <SkeletonBlock className="h-2.5 w-24" />
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <SkeletonBlock className="size-5" />
              <SkeletonBlock className="size-5" />
            </div>
          </div>
        </SkeletonRegion>
      ) : invites.length === 0 ? (
        <p
          className={
            hideHeader
              ? "py-4 text-center text-xs text-text-muted/70"
              : "text-xs text-text-muted/70"
          }
        >
          {t("invites.noActiveLinks")}
        </p>
      ) : (
        <div data-settings-group className={GROUP_SURFACE_CLASS}>
          {invites.map((invite) => {
            const url = formatInviteUrl(serverUrl, invite.code);
            const displayUrl = formatDisplayInviteUrl(url, invite.code);
            const expiryMeta = formatExpiryMeta(invite.expires_at, locale);
            const usesMeta = formatUsesMeta(invite.use_count, invite.max_uses);
            const isEditing = editingId === invite.id;

            return (
              <div key={invite.id} className="flex flex-col">
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <button
                    type="button"
                    title={url}
                    onClick={() => void copyLink(invite)}
                    className="flex min-w-0 flex-1 flex-col items-start text-left focus-outline"
                  >
                    <span className="w-full truncate font-mono text-xs text-text-primary">
                      {displayUrl}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-tight text-text-muted">
                      <span className={expiryMeta.expired ? "text-error" : undefined}>
                        {expiryMeta.label}
                      </span>
                      <span aria-hidden>·</span>
                      <span className={usesMeta.exhausted ? "text-error" : undefined}>
                        {usesMeta.label}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={t("invites.copyLink")}
                      title={t("invites.copyLink")}
                      onClick={() => void copyLink(invite)}
                      className={ICON_ACTION_CLASS}
                    >
                      <CopyFeedbackIcon copied={copiedId === invite.id} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("invites.editLimits")}
                      title={t("invites.editLimits")}
                      aria-expanded={isEditing}
                      onClick={() => beginEdit(invite)}
                      className={`${ICON_ACTION_CLASS} ${isEditing ? "bg-bg-hover text-text-primary" : ""}`}
                    >
                      <EditIcon className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("invites.revoke")}
                      title={t("invites.revoke")}
                      onClick={() => setRevokeTarget(invite)}
                      className="inline-flex size-7 items-center justify-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-bg-hover hover:text-error focus-outline"
                    >
                      <DeleteIcon className="size-3.5" />
                    </button>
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
                        <Label htmlFor={`invite-max-uses-${invite.id}`}>
                          {t("invites.maxUsesLabel")}
                        </Label>
                        <Input
                          id={`invite-max-uses-${invite.id}`}
                          type="number"
                          min={1}
                          inputMode="numeric"
                          value={maxUsesDraft}
                          placeholder={t("invites.maxUsesUnlimited")}
                          onChange={(e) => setMaxUsesDraft(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>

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
