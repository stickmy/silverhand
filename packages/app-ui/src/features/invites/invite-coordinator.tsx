import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  buildInviteDeepLink,
  parseInviteInput,
  parseSilverhandDeepLink,
  type InviteJoinedSummary,
} from "@silverhand/shared";
import { HashIcon, LockIcon, ServerIcon, SpinnerIcon } from "@/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { UserAvatar } from "@/components/user-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { getAvatarBlobUrl, loadAvatarBlobUrl } from "@/features/identity/avatar-blob-cache";
import { getPlatform } from "@/platform";
import { useServerEnvironment } from "@/features/session/server-environment";
import { saveServerAddress } from "@/features/app-shell/server-address-control";
import { useNav } from "@/router";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { describeInviteApiError, fetchInvitePreview, useAcceptInviteLink } from "./hooks";
import {
  InviteCoordinatorContext,
  useInviteCoordinator,
  useOptionalInviteCoordinator,
  type InviteCoordinatorContextValue,
  type PendingInviteState,
} from "./invite-coordinator-context";

export { useInviteCoordinator, useOptionalInviteCoordinator };
export type { InviteCoordinatorContextValue, PendingInviteState };

export const PENDING_INVITE_STORAGE_KEY = "silverhand:pending-invite";
const PENDING_INVITE_TTL_MS = 10 * 60 * 1000;

interface StoredPendingInvite {
  code: string;
  serverUrl: string | null;
  savedAt: number;
}

function normalizeOriginSafe(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return null;
  }
}

function readStoredPendingInvite(): StoredPendingInvite | null {
  try {
    const raw = window.localStorage.getItem(PENDING_INVITE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPendingInvite>;
    if (
      typeof parsed.code !== "string" ||
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > PENDING_INVITE_TTL_MS
    ) {
      window.localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
      return null;
    }
    return {
      code: parsed.code,
      serverUrl: typeof parsed.serverUrl === "string" ? parsed.serverUrl : null,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

function writeStoredPendingInvite(entry: { code: string; serverUrl: string | null } | null): void {
  try {
    if (!entry) {
      window.localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
      return;
    }
    const payload: StoredPendingInvite = {
      code: entry.code,
      serverUrl: entry.serverUrl,
      savedAt: Date.now(),
    };
    window.localStorage.setItem(PENDING_INVITE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function InviteCoordinatorProvider({
  authenticated,
  children,
}: {
  authenticated: boolean;
  children: ReactNode;
}): JSX.Element {
  const qc = useQueryClient();
  const environment = useServerEnvironment();
  const acceptInvite = useAcceptInviteLink();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [inputDraft, setInputDraft] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [switchingServer, setSwitchingServer] = useState(false);

  // Invite currently displayed in the Join dialog (could be same-server or cross-server).
  const [activeTarget, setActiveTarget] = useState<PendingInviteState | null>(null);
  // Invite queued for the current server while signed out (so RegistrationGate / NativeAuthScreen
  // can show the invite banner, unlock signup, and auto-join after login).
  const [pendingInvite, setPendingInvite] = useState<PendingInviteState | null>(null);

  const joinedNavigationRef = useRef<InviteJoinedSummary | null>(null);
  const [joinedNavigationVersion, setJoinedNavigationVersion] = useState(0);
  const autoAcceptInFlightRef = useRef<string | null>(null);

  const currentServerOrigin = normalizeOriginSafe(environment.data?.url);
  const currentMode = environment.data?.mode ?? "remote";

  const recordJoinedInvite = useCallback((summary: InviteJoinedSummary) => {
    joinedNavigationRef.current = summary;
    setJoinedNavigationVersion((v) => v + 1);
  }, []);

  const consumeJoinedNavigation = useCallback((): InviteJoinedSummary | null => {
    const next = joinedNavigationRef.current;
    joinedNavigationRef.current = null;
    return next;
  }, []);

  const clearPendingInvite = useCallback(() => {
    setPendingInvite(null);
    writeStoredPendingInvite(null);
    void getPlatform().deepLink?.setPendingDeepLink?.(null);
  }, []);

  const loadInviteTarget = useCallback(
    async (parsed: { code: string; serverUrl: string | null }, openModal: boolean) => {
      setInputError(null);
      setLoadingPreview(true);
      if (openModal) setDialogOpen(true);

      const outcome = await fetchInvitePreview({
        code: parsed.code,
        serverUrl: parsed.serverUrl ?? undefined,
      });
      setLoadingPreview(false);

      if (!outcome.ok) {
        setActiveTarget(null);
        setInputError(outcome.message);
        if (!openModal) {
          toast.error(outcome.message);
        }
        return;
      }

      const nextState: PendingInviteState = {
        code: parsed.code,
        serverUrl: parsed.serverUrl,
        preview: outcome.preview,
      };
      setActiveTarget(nextState);

      const targetOrigin = normalizeOriginSafe(parsed.serverUrl);
      const sameServer =
        !targetOrigin || !currentServerOrigin || targetOrigin === currentServerOrigin;
      if (sameServer && !authenticated) {
        setPendingInvite(nextState);
        writeStoredPendingInvite({ code: parsed.code, serverUrl: parsed.serverUrl });
        // When signed out on the same server, let the auth screen banner carry it cleanly
        // unless the user manually opened the join dialog.
        if (!openModal) {
          setDialogOpen(false);
        }
      } else {
        setDialogOpen(true);
      }
    },
    [authenticated, currentServerOrigin],
  );

  const handleIncomingDeepLink = useCallback(
    async (rawUrl: string) => {
      const policy = await getPlatform()
        .client.getConnectionPolicy()
        .catch(() => ({
          allow_insecure_remote: false,
        }));
      const parsed = parseSilverhandDeepLink(rawUrl, {
        allowInsecureRemote: policy.allow_insecure_remote,
      });
      if (!parsed) return;
      setInputDraft(rawUrl);
      await loadInviteTarget({ code: parsed.code, serverUrl: parsed.serverUrl }, false);
    },
    [loadInviteTarget],
  );

  // Drain any cold-start or post-reload pending deep link & subscribe to live deep links.
  useEffect(() => {
    const deepLink = getPlatform().deepLink;
    let alive = true;

    const hydratePending = async () => {
      const fromHost = deepLink ? await deepLink.consumePendingDeepLink().catch(() => null) : null;
      if (!alive) return;
      if (fromHost) {
        await handleIncomingDeepLink(fromHost);
        return;
      }
      const stored = readStoredPendingInvite();
      if (stored && alive) {
        await loadInviteTarget({ code: stored.code, serverUrl: stored.serverUrl }, false);
      }
    };
    void hydratePending();

    if (!deepLink) {
      return () => {
        alive = false;
      };
    }
    const unsubscribe = deepLink.onDeepLink((url) => {
      void handleIncomingDeepLink(url);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [handleIncomingDeepLink, loadInviteTarget]);

  // If the user logged in (existing account) while holding a pending same-server invite,
  // automatically redeem it and navigate straight to the target Project or Channel.
  useEffect(() => {
    if (!authenticated || !pendingInvite) return;
    if (autoAcceptInFlightRef.current === pendingInvite.code) return;

    const targetOrigin = normalizeOriginSafe(pendingInvite.serverUrl);
    if (targetOrigin && currentServerOrigin && targetOrigin !== currentServerOrigin) {
      return;
    }

    autoAcceptInFlightRef.current = pendingInvite.code;
    const code = pendingInvite.code;
    const preview = pendingInvite.preview;

    void acceptInvite
      .mutateAsync(code)
      .then((res) => {
        clearPendingInvite();
        setActiveTarget(null);
        setDialogOpen(false);
        recordJoinedInvite({
          scope_kind: res.scope_kind,
          workspace_id: res.workspace_id,
          conversation_id: res.conversation_id,
        });
        if (res.already_member) {
          toast(t("invites.alreadyMember"));
        } else if (res.scope_kind === "conversation" && preview?.conversation) {
          toast.success(t("invites.joinedChannel", { title: preview.conversation.title }));
        } else if (preview) {
          toast.success(t("invites.joinedProject", { name: preview.workspace.name }));
        }
      })
      .catch((err) => {
        clearPendingInvite();
        toast.error(describeInviteApiError(err));
      })
      .finally(() => {
        if (autoAcceptInFlightRef.current === code) {
          autoAcceptInFlightRef.current = null;
        }
      });
  }, [
    authenticated,
    pendingInvite,
    currentServerOrigin,
    acceptInvite,
    clearPendingInvite,
    recordJoinedInvite,
  ]);

  const openJoinByLinkDialog = useCallback(
    (initialRaw?: string) => {
      setInputError(null);
      setActiveTarget(null);
      setInputDraft(initialRaw ?? "");
      setDialogOpen(true);
      if (initialRaw?.trim()) {
        void (async () => {
          const policy = await getPlatform()
            .client.getConnectionPolicy()
            .catch(() => ({
              allow_insecure_remote: false,
            }));
          const parsed = parseInviteInput(initialRaw, {
            allowInsecureRemote: policy.allow_insecure_remote,
          });
          if (parsed) {
            await loadInviteTarget(parsed, true);
          }
        })();
      }
    },
    [loadInviteTarget],
  );

  const handleSubmitInput = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setInputError(null);
    const policy = await getPlatform()
      .client.getConnectionPolicy()
      .catch(() => ({
        allow_insecure_remote: false,
      }));
    const parsed = parseInviteInput(inputDraft, {
      allowInsecureRemote: policy.allow_insecure_remote,
    });
    if (!parsed) {
      setInputError(t("invites.invalidInput"));
      return;
    }
    await loadInviteTarget(parsed, true);
  };

  const targetOrigin = normalizeOriginSafe(activeTarget?.serverUrl);
  const needsServerSwitch = Boolean(
    targetOrigin && (!currentServerOrigin || targetOrigin !== currentServerOrigin),
  );
  const targetHostLabel = activeTarget?.serverUrl
    ? activeTarget.serverUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "")
    : "";

  const handleSwitchServer = async (): Promise<void> => {
    if (!activeTarget?.serverUrl || switchingServer) return;
    setSwitchingServer(true);
    setInputError(null);
    const deepUri = buildInviteDeepLink(activeTarget.serverUrl, activeTarget.code);
    writeStoredPendingInvite({ code: activeTarget.code, serverUrl: activeTarget.serverUrl });
    await getPlatform().deepLink?.setPendingDeepLink?.(deepUri);

    const failure = await saveServerAddress(qc, activeTarget.serverUrl);
    if (failure) {
      setSwitchingServer(false);
      setInputError(failure);
      return;
    }

    // Embedded Desktop mode writes the remote profile to disk without hot-retargeting;
    // relaunch so bootstrap comes up cleanly in remote mode with our persisted deep link.
    if (currentMode === "embedded") {
      const boot = getPlatform().boot;
      if (boot) {
        await boot.relaunch();
        return;
      }
    }
    setSwitchingServer(false);
  };

  const handleAcceptNow = async (): Promise<void> => {
    if (!activeTarget || acceptInvite.isPending) return;
    setInputError(null);
    try {
      const res = await acceptInvite.mutateAsync(activeTarget.code);
      const preview = activeTarget.preview;
      clearPendingInvite();
      setActiveTarget(null);
      setDialogOpen(false);
      recordJoinedInvite({
        scope_kind: res.scope_kind,
        workspace_id: res.workspace_id,
        conversation_id: res.conversation_id,
      });
      if (res.already_member) {
        toast(t("invites.alreadyMember"));
      } else if (res.scope_kind === "conversation" && preview?.conversation) {
        toast.success(t("invites.joinedChannel", { title: preview.conversation.title }));
      } else if (preview) {
        toast.success(t("invites.joinedProject", { name: preview.workspace.name }));
      }
    } catch (err) {
      setInputError(describeInviteApiError(err));
    }
  };

  const handleContinueToAuth = (): void => {
    if (!activeTarget) return;
    setPendingInvite(activeTarget);
    writeStoredPendingInvite({ code: activeTarget.code, serverUrl: activeTarget.serverUrl });
    setDialogOpen(false);
  };

  const contextValue = useMemo<InviteCoordinatorContextValue>(
    () => ({
      pendingInvite,
      openJoinByLinkDialog,
      clearPendingInvite,
      recordJoinedInvite,
      consumeJoinedNavigation,
      joinedNavigationVersion,
    }),
    [
      pendingInvite,
      openJoinByLinkDialog,
      clearPendingInvite,
      recordJoinedInvite,
      consumeJoinedNavigation,
      joinedNavigationVersion,
    ],
  );

  const preview = activeTarget?.preview ?? null;
  const inviterRawAvatarUrl = preview?.inviter?.avatar_url ?? null;
  const [inviterAvatarUrl, setInviterAvatarUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!dialogOpen || !inviterRawAvatarUrl) {
      setInviterAvatarUrl(null);
      return;
    }
    if (needsServerSwitch && activeTarget?.serverUrl) {
      try {
        setInviterAvatarUrl(new URL(inviterRawAvatarUrl, activeTarget.serverUrl).toString());
      } catch {
        setInviterAvatarUrl(null);
      }
      return;
    }
    const cached = getAvatarBlobUrl(inviterRawAvatarUrl);
    if (cached) {
      setInviterAvatarUrl(cached);
      return;
    }
    let cancelled = false;
    void loadAvatarBlobUrl(inviterRawAvatarUrl).then((url) => {
      if (!cancelled) setInviterAvatarUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [dialogOpen, inviterRawAvatarUrl, needsServerSwitch, activeTarget?.serverUrl]);

  return (
    <InviteCoordinatorContext.Provider value={contextValue}>
      {children}
      <Dialog
        open={dialogOpen}
        onOpenChange={(next) => {
          setDialogOpen(next);
          if (!next) {
            setInputError(null);
            setActiveTarget(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("invites.joinTitle")}</DialogTitle>
            {!preview ? (
              <DialogDescription>{t("invites.joinDescription")}</DialogDescription>
            ) : null}
          </DialogHeader>

          {loadingPreview ? (
            <div className="flex items-center gap-2 py-6 text-sm text-text-muted">
              <SpinnerIcon className="size-4 animate-spin" />
              <span>{t("invites.checking")}</span>
            </div>
          ) : preview ? (
            <div className="flex flex-col gap-4">
              <div
                data-settings-group
                className="flex flex-col gap-2 rounded-(--card-radius) border border-border-subtle bg-bg-floating p-3.5"
              >
                <div className="text-xs font-semibold tracking-wide text-text-secondary uppercase">
                  {preview.scope_kind === "conversation"
                    ? t("invites.channelBadge")
                    : t("invites.projectBadge")}
                </div>
                {preview.scope_kind === "conversation" && preview.conversation ? (
                  <>
                    <div className="flex items-center gap-1.5 text-base font-semibold text-text-primary">
                      {preview.conversation.visibility === "private" ? (
                        <LockIcon className="size-4 shrink-0 text-text-secondary" />
                      ) : (
                        <HashIcon className="size-4 shrink-0 text-text-secondary" />
                      )}
                      <span className="truncate">{preview.conversation.title}</span>
                    </div>
                    <p className="text-xs text-text-secondary">
                      {t("invites.inProject", { name: preview.workspace.name })}
                    </p>
                  </>
                ) : (
                  <div className="text-base font-semibold text-text-primary">
                    {preview.workspace.name}
                  </div>
                )}
                {preview.inviter ? (
                  <div className="flex items-center gap-2 pt-0.5 text-xs text-text-muted">
                    <UserAvatar
                      size={AVATAR_PX.sm}
                      avatarObjectUrl={inviterAvatarUrl}
                      alt={preview.inviter.display_name}
                      className="border-(length:--border-avatar-width) border-border-avatar"
                    />
                    <span>{t("invites.invitedBy", { name: preview.inviter.display_name })}</span>
                  </div>
                ) : null}
              </div>

              {needsServerSwitch ? (
                <div className="flex items-start gap-2 rounded-(--control-radius) bg-(--warning-surface) px-3 py-2.5 text-xs text-text-primary">
                  <ServerIcon className="mt-0.5 size-4 shrink-0 text-text-secondary" />
                  <p>
                    {currentMode === "embedded"
                      ? t("invites.switchEmbeddedWarning", { server: targetHostLabel })
                      : t("invites.switchServerWarning", { server: targetHostLabel })}
                  </p>
                </div>
              ) : null}

              {inputError ? <p className="text-xs text-error">{inputError}</p> : null}

              <DialogFooter>
                <Button variant="cancel" onClick={() => setDialogOpen(false)}>
                  {t("common.cancel")}
                </Button>
                {needsServerSwitch ? (
                  <Button
                    variant="primary"
                    disabled={switchingServer}
                    onClick={() => void handleSwitchServer()}
                  >
                    {switchingServer
                      ? t("invites.switchingServer")
                      : t("invites.switchServerAction")}
                  </Button>
                ) : authenticated ? (
                  <Button
                    variant="primary"
                    disabled={acceptInvite.isPending}
                    onClick={() => void handleAcceptNow()}
                  >
                    {acceptInvite.isPending
                      ? t("invites.joining")
                      : preview.scope_kind === "conversation"
                        ? t("invites.joinChannel")
                        : t("invites.joinProject")}
                  </Button>
                ) : (
                  <Button variant="primary" onClick={handleContinueToAuth}>
                    {t("invites.continueToAuth")}
                  </Button>
                )}
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmitInput(e)} className="flex flex-col gap-3">
              <Input
                autoFocus
                value={inputDraft}
                onChange={(e) => {
                  setInputDraft(e.target.value);
                  if (inputError) setInputError(null);
                }}
                placeholder={t("invites.joinPlaceholder")}
                spellCheck={false}
              />
              {inputError ? <p className="text-xs text-error">{inputError}</p> : null}
              <DialogFooter>
                <Button type="button" variant="cancel" onClick={() => setDialogOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" variant="primary" disabled={!inputDraft.trim()}>
                  {t("invites.continueAction")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </InviteCoordinatorContext.Provider>
  );
}

/**
 * Mounted inside `NavigationProvider` once authenticated: consumes any joined invite
 * navigation target (from signup, post-login auto-accept, or in-app join dialog) and
 * navigates straight into the joined Project or Channel.
 */
export function InviteNavigationBridge(): null {
  const nav = useNav();
  const { consumeJoinedNavigation, joinedNavigationVersion } = useInviteCoordinator();

  useEffect(() => {
    const joined = consumeJoinedNavigation();
    if (!joined) return;
    if (joined.scope_kind === "conversation" && joined.conversation_id) {
      nav.toChannel(joined.workspace_id, joined.conversation_id);
    } else {
      nav.toWorkspace(joined.workspace_id);
    }
  }, [joinedNavigationVersion, consumeJoinedNavigation, nav]);

  return null;
}
