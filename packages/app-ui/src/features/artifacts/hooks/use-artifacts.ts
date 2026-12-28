import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  type ArtifactAnchor,
  type ArtifactCommentDto,
  type ArtifactCommentsPageDto,
  type ArtifactCommentStatus,
  type ArtifactDetailDto,
  type ArtifactFollowResponse,
  type ArtifactListResponse,
  type ArtifactPreviewTicketDto,
  type ArtifactStatus,
  type SubmitArtifactReviewResponse,
} from "@silverhand/shared";
import { api, fetchBackendBytes, getBackendInfo } from "@/lib/api";
import { isNotFound } from "@/lib/by-id-selection";

export const artifactListQueryKey = (conversationId: string) =>
  ["conversation-artifacts", conversationId] as const;

export const artifactDetailQueryKey = (artifactId: string, version?: number | null) =>
  ["artifact-detail", artifactId, version ?? "latest"] as const;

export const artifactByNumberQueryKey = (conversationId: string, artifactNumber: number) =>
  ["artifact-by-number", conversationId, artifactNumber] as const;

export const artifactFileTextQueryKey = (artifactId: string, version: number, relPath: string) =>
  ["artifact-file-text", artifactId, version, relPath] as const;

export const artifactPreviewTicketQueryKey = (artifactId: string, version: number) =>
  ["artifact-preview-ticket", artifactId, version] as const;

export const artifactCommentsQueryKey = (artifactId: string) =>
  ["artifact-comments", artifactId] as const;

export function invalidateArtifactsForConversation(
  qc: QueryClient,
  conversationId: string,
  artifactId?: string,
  artifactNumber?: number,
): void {
  void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
  if (artifactId) {
    void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
    void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
  } else {
    void qc.invalidateQueries({ queryKey: ["artifact-detail"] });
    void qc.invalidateQueries({ queryKey: ["artifact-comments"] });
  }
  if (artifactNumber !== undefined) {
    void qc.invalidateQueries({
      queryKey: artifactByNumberQueryKey(conversationId, artifactNumber),
    });
  } else {
    void qc.invalidateQueries({ queryKey: ["artifact-by-number", conversationId] });
  }
}

export function useConversationArtifacts(conversationId: string, enabled = true) {
  return useQuery({
    queryKey: artifactListQueryKey(conversationId),
    queryFn: () => api<ArtifactListResponse>(apiPaths.conversationArtifacts(conversationId)),
    enabled: enabled && conversationId.length > 0,
    staleTime: 15_000,
  });
}

export function useArtifactDetail(artifactId: string | null | undefined, version?: number | null) {
  return useQuery({
    queryKey: artifactDetailQueryKey(artifactId ?? "", version),
    queryFn: () => {
      const qs = version ? `?version=${encodeURIComponent(String(version))}` : "";
      return api<ArtifactDetailDto>(`${apiPaths.artifact(artifactId!)}${qs}`);
    },
    enabled: Boolean(artifactId),
    staleTime: 15_000,
    retry: (count, error) => !isNotFound(error) && count < 2,
    // Keep the current artifact mounted while switching versions so header,
    // version dropdown, and toolbar never flash into a full-pane skeleton.
    // Switching to a different artifactId still resets cleanly.
    placeholderData: (previousData) =>
      previousData && previousData.id === artifactId ? previousData : undefined,
  });
}

export function useArtifactByNumber(
  conversationId: string | null | undefined,
  artifactNumber: number,
) {
  return useQuery({
    queryKey: artifactByNumberQueryKey(conversationId ?? "", artifactNumber),
    queryFn: () =>
      api<ArtifactDetailDto>(
        `${apiPaths.artifactByNumber}?conversation_id=${encodeURIComponent(conversationId!)}&artifact_number=${encodeURIComponent(String(artifactNumber))}`,
      ),
    enabled: Boolean(conversationId) && Number.isInteger(artifactNumber) && artifactNumber >= 1,
    staleTime: 30_000,
    retry: false,
  });
}

export function useArtifactFileText(
  artifactId: string | null | undefined,
  version: number | null | undefined,
  relPath: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: artifactFileTextQueryKey(artifactId ?? "", version ?? 0, relPath ?? ""),
    queryFn: async () => {
      const { bytes } = await fetchBackendBytes(
        apiPaths.artifactVersionFile(artifactId!, version!, relPath!),
      );
      return new TextDecoder("utf-8").decode(bytes);
    },
    enabled: Boolean(enabled && artifactId && version && relPath),
    staleTime: Infinity,
  });
}

export function useArtifactPreviewTicket(
  artifactId: string | null | undefined,
  version: number | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: artifactPreviewTicketQueryKey(artifactId ?? "", version ?? 0),
    queryFn: async () => {
      const ticket = await api<ArtifactPreviewTicketDto>(
        apiPaths.artifactPreviewTicket(artifactId!, version!),
        { method: "POST" },
      );
      let resolvedUrl = ticket.entry_url;
      if (resolvedUrl.startsWith("/")) {
        const info = await getBackendInfo();
        resolvedUrl = new URL(resolvedUrl, info.url).toString();
      }
      return { ...ticket, resolvedUrl };
    },
    enabled: Boolean(enabled && artifactId && version),
    // Refresh before the 15-minute ticket TTL expires.
    staleTime: 10 * 60 * 1000,
    gcTime: 12 * 60 * 1000,
  });
}

export function useSettleArtifact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ artifactId, status }: { artifactId: string; status: ArtifactStatus }) =>
      api<ArtifactDetailDto>(apiPaths.artifactSettle(artifactId), {
        method: "POST",
        body: JSON.stringify({ status }),
      }),
    onSuccess: (detail) => {
      invalidateArtifactsForConversation(
        qc,
        detail.home_conversation_id,
        detail.id,
        detail.artifact_number,
      );
    },
  });
}

export function useRenameArtifact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ artifactId, title }: { artifactId: string; title: string }) =>
      api<ArtifactDetailDto>(apiPaths.artifact(artifactId), {
        method: "PATCH",
        body: JSON.stringify({ title }),
      }),
    onSuccess: (detail) => {
      qc.setQueryData<ArtifactListResponse>(
        artifactListQueryKey(detail.home_conversation_id),
        (prev) =>
          prev
            ? {
                ...prev,
                artifacts: prev.artifacts.map((a) =>
                  a.id === detail.id ? { ...a, title: detail.title } : a,
                ),
              }
            : prev,
      );
      invalidateArtifactsForConversation(
        qc,
        detail.home_conversation_id,
        detail.id,
        detail.artifact_number,
      );
    },
  });
}

export async function fetchAllArtifactComments(
  artifactId: string,
  fetchPage: (url: string) => Promise<ArtifactCommentsPageDto> = (url) =>
    api<ArtifactCommentsPageDto>(url),
): Promise<ArtifactCommentsPageDto> {
  const allComments: ArtifactCommentDto[] = [];
  let afterSeq: number | undefined;
  let lastPage: ArtifactCommentsPageDto;
  while (true) {
    const qs = afterSeq !== undefined ? `?after_seq=${encodeURIComponent(String(afterSeq))}` : "";
    const page = await fetchPage(`${apiPaths.artifactComments(artifactId)}${qs}`);
    allComments.push(...page.comments);
    lastPage = page;
    if (
      !page.has_more ||
      page.next_after_seq == null ||
      (afterSeq !== undefined && page.next_after_seq <= afterSeq)
    ) {
      break;
    }
    afterSeq = page.next_after_seq;
  }
  return {
    ...lastPage,
    comments: allComments,
    has_more: false,
    next_after_seq: null,
  };
}

export function useArtifactComments(artifactId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: artifactCommentsQueryKey(artifactId ?? ""),
    queryFn: () => fetchAllArtifactComments(artifactId!),
    enabled: Boolean(enabled && artifactId),
    staleTime: 10_000,
  });
}

export function useCreateArtifactComment(artifactId: string, conversationId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      body: string;
      version?: number;
      parentCommentId?: string;
      anchor?: ArtifactAnchor | null;
      attachmentIds?: string[];
      draft?: boolean;
    }) =>
      api<ArtifactCommentDto>(apiPaths.artifactComments(artifactId), {
        method: "POST",
        body: JSON.stringify({
          body: input.body,
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.parentCommentId ? { parent_comment_id: input.parentCommentId } : {}),
          ...(input.anchor ? { anchor: input.anchor } : {}),
          ...(input.attachmentIds && input.attachmentIds.length > 0
            ? { attachment_ids: input.attachmentIds }
            : {}),
          draft: Boolean(input.draft),
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
      }
    },
  });
}

export function useUpdateArtifactComment(artifactId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) =>
      api<ArtifactCommentDto>(apiPaths.artifactComment(artifactId, commentId), {
        method: "PATCH",
        body: JSON.stringify({ body }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
    },
  });
}

export function useDeleteArtifactComment(artifactId: string, conversationId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api<{ deleted: boolean }>(apiPaths.artifactComment(artifactId, commentId), {
        method: "DELETE",
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
      }
    },
  });
}

export function useDiscardArtifactDrafts(artifactId: string, conversationId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draftIds: readonly string[]) => {
      await Promise.all(
        draftIds.map((commentId) =>
          api<{ deleted: boolean }>(apiPaths.artifactComment(artifactId, commentId), {
            method: "DELETE",
          }),
        ),
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
      }
    },
  });
}

export function useSubmitArtifactReview(artifactId: string, conversationId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<SubmitArtifactReviewResponse>(apiPaths.artifactReviews(artifactId), {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
      }
    },
  });
}

export function useResolveArtifactComment(artifactId: string, conversationId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, status }: { commentId: string; status: ArtifactCommentStatus }) =>
      api<ArtifactCommentDto>(apiPaths.artifactCommentResolve(artifactId, commentId), {
        method: "POST",
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
      }
    },
  });
}

export function useSetArtifactFollow(artifactId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (follow: boolean) =>
      api<ArtifactFollowResponse>(apiPaths.artifactFollow(artifactId), {
        method: "POST",
        body: JSON.stringify({ follow }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: artifactCommentsQueryKey(artifactId) });
      void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
    },
  });
}
