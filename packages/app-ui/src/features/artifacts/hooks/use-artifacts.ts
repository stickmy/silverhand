import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  type ArtifactDetailDto,
  type ArtifactListResponse,
  type ArtifactPreviewTicketDto,
  type ArtifactStatus,
} from "@silverhand/shared";
import { api, fetchBackendBytes, getBackendInfo } from "@/lib/api";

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

export function invalidateArtifactsForConversation(
  qc: QueryClient,
  conversationId: string,
  artifactId?: string,
  artifactNumber?: number,
): void {
  void qc.invalidateQueries({ queryKey: artifactListQueryKey(conversationId) });
  if (artifactId) {
    void qc.invalidateQueries({ queryKey: ["artifact-detail", artifactId] });
  } else {
    void qc.invalidateQueries({ queryKey: ["artifact-detail"] });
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
