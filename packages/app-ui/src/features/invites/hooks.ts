import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  INVITE_ERROR_CODES,
  InvitePreviewDtoSchema,
  apiPaths,
  type CreateInviteLinkInput,
  type InviteAcceptResponse,
  type InviteLinkDto,
  type InviteLinksResponse,
  type InvitePreviewDto,
  type UpdateInviteLinkInput,
} from "@silverhand/shared";
import { api, ApiError, toPathSegment } from "@/lib/api";
import { parseApiErrorBody } from "@/lib/api-error-message";
import { getPlatform } from "@/platform";
import { t } from "@/lib/i18n";
import {
  channelDetailKey,
  channelsKey,
  membersKey,
  workspacesKey,
} from "@/features/workspaces/query-keys";

export const workspaceInvitesKey = (workspaceId: string, conversationId?: string | null) =>
  conversationId
    ? (["channels", conversationId, "invites"] as const)
    : (["workspaces", workspaceId, "invites"] as const);

export function describeInviteErrorCode(code: string | null | undefined, status?: number): string {
  switch (code) {
    case INVITE_ERROR_CODES.notFound:
      return t("invites.errorNotFound");
    case INVITE_ERROR_CODES.revoked:
      return t("invites.errorRevoked");
    case INVITE_ERROR_CODES.expired:
      return t("invites.errorExpired");
    case INVITE_ERROR_CODES.exhausted:
      return t("invites.errorExhausted");
    case INVITE_ERROR_CODES.targetUnavailable:
      return t("invites.errorTargetUnavailable");
    case INVITE_ERROR_CODES.rateLimited:
      return t("invites.errorRateLimited");
    default:
      if (status === 404) return t("invites.errorNotFound");
      if (status === 429) return t("invites.errorRateLimited");
      return t("invites.errorGeneric");
  }
}

export function describeInviteApiError(err: unknown): string {
  if (err instanceof ApiError) {
    const parsed = parseApiErrorBody(err.body);
    return describeInviteErrorCode(parsed?.code, err.status);
  }
  return t("invites.errorGeneric");
}

export type InvitePreviewOutcome =
  | { ok: true; preview: InvitePreviewDto }
  | { ok: false; code: string | null; status: number; message: string };

export async function fetchInvitePreview(input: {
  code: string;
  serverUrl?: string;
}): Promise<InvitePreviewOutcome> {
  const client = getPlatform().client;
  if (client.previewInvite) {
    const result = await client.previewInvite(input);
    if (result.status === 200) {
      try {
        const parsed = InvitePreviewDtoSchema.safeParse(JSON.parse(result.bodyText));
        if (parsed.success) {
          return { ok: true, preview: parsed.data };
        }
      } catch {
        // fall through to generic error
      }
      return { ok: false, code: null, status: 500, message: t("invites.errorGeneric") };
    }
    const parsedErr = parseApiErrorBody(result.bodyText);
    return {
      ok: false,
      code: parsedErr?.code ?? null,
      status: result.status,
      message:
        result.status === 0
          ? t("common.unreachable")
          : describeInviteErrorCode(parsedErr?.code, result.status),
    };
  }

  // Fallback for test harnesses without previewInvite on ClientAdapter
  try {
    const preview = await api<InvitePreviewDto>(apiPaths.invitePreview(input.code));
    return { ok: true, preview };
  } catch (err) {
    if (err instanceof ApiError) {
      const parsed = parseApiErrorBody(err.body);
      return {
        ok: false,
        code: parsed?.code ?? null,
        status: err.status,
        message: describeInviteErrorCode(parsed?.code, err.status),
      };
    }
    return { ok: false, code: null, status: 0, message: t("invites.errorGeneric") };
  }
}

function requireSegment(raw: string): string {
  const seg = toPathSegment(raw);
  if (!seg) throw new Error("Invalid path segment");
  return seg;
}

export function useInviteLinks(
  workspaceId: string,
  conversationId?: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: workspaceInvitesKey(workspaceId, conversationId),
    enabled: enabled && workspaceId.length > 0,
    queryFn: async () => {
      const base = apiPaths.workspaceInvites(requireSegment(workspaceId));
      const qs = conversationId ? `?conversation_id=${encodeURIComponent(conversationId)}` : "";
      const res = await api<InviteLinksResponse>(`${base}${qs}`);
      return res.invites;
    },
  });
}

export function useCreateInviteLink(workspaceId: string, conversationId?: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input?: Omit<CreateInviteLinkInput, "conversation_id">) =>
      api<InviteLinkDto>(apiPaths.workspaceInvites(requireSegment(workspaceId)), {
        method: "POST",
        body: JSON.stringify({
          conversation_id: conversationId ?? null,
          expires_at: input?.expires_at ?? null,
          max_uses: input?.max_uses ?? null,
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: workspaceInvitesKey(workspaceId, conversationId) });
    },
  });
}

export function useUpdateInviteLink(workspaceId: string, conversationId?: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ inviteId, patch }: { inviteId: string; patch: UpdateInviteLinkInput }) =>
      api<InviteLinkDto>(
        apiPaths.workspaceInvite(requireSegment(workspaceId), requireSegment(inviteId)),
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: workspaceInvitesKey(workspaceId, conversationId) });
    },
  });
}

export function useRevokeInviteLink(workspaceId: string, conversationId?: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) =>
      api<InviteLinkDto>(
        apiPaths.workspaceInvite(requireSegment(workspaceId), requireSegment(inviteId)),
        { method: "DELETE" },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: workspaceInvitesKey(workspaceId, conversationId) });
    },
  });
}

export function useAcceptInviteLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) =>
      api<InviteAcceptResponse>(apiPaths.inviteAccept(code), {
        method: "POST",
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: workspacesKey });
      void qc.invalidateQueries({ queryKey: channelsKey(res.workspace_id) });
      void qc.invalidateQueries({ queryKey: membersKey(res.workspace_id) });
      if (res.conversation_id) {
        void qc.invalidateQueries({ queryKey: channelDetailKey(res.conversation_id) });
      }
    },
  });
}
