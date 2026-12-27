// Bounded context: artifact (M1, #task:3383). Re-exported via api/index.ts → @silverhand/shared.
import { z } from 'zod';

export const ArtifactStatusSchema = z.enum(['working', 'settled']);
export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>;

export const ArtifactKindSchema = z.enum(['markdown', 'html', 'pdf', 'bundle']);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const ArtifactActorKindSchema = z.enum(['user', 'agent']);
export type ArtifactActorKind = z.infer<typeof ArtifactActorKindSchema>;

export const ArtifactActorSchema = z.object({
  kind: ArtifactActorKindSchema,
  id: z.string(),
  name: z.string(),
});
export type ArtifactActor = z.infer<typeof ArtifactActorSchema>;

export const ArtifactFileDtoSchema = z.object({
  rel_path: z.string(),
  content_type: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string(),
});
export type ArtifactFileDto = z.infer<typeof ArtifactFileDtoSchema>;

export const ArtifactVersionDtoSchema = z.object({
  version: z.number().int().positive(),
  entry_path: z.string(),
  kind: ArtifactKindSchema,
  note: z.string(),
  file_count: z.number().int().positive(),
  total_bytes: z.number().int().nonnegative(),
  created_by: ArtifactActorSchema,
  created_at: z.number(),
});
export type ArtifactVersionDto = z.infer<typeof ArtifactVersionDtoSchema>;

export const ArtifactSummaryDtoSchema = z.object({
  id: z.string(),
  workspace_id: z.string().nullable(),
  artifact_number: z.number().int().positive(),
  home_conversation_id: z.string(),
  thread_root_id: z.string().nullable(),
  title: z.string(),
  status: ArtifactStatusSchema,
  current_version: z.number().int().positive(),
  entry_path: z.string(),
  kind: ArtifactKindSchema,
  file_count: z.number().int().positive(),
  total_bytes: z.number().int().nonnegative(),
  creator: ArtifactActorSchema,
  settled_at: z.number().nullable(),
  settled_version: z.number().int().positive().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type ArtifactSummaryDto = z.infer<typeof ArtifactSummaryDtoSchema>;

export const ArtifactDetailDtoSchema = ArtifactSummaryDtoSchema.extend({
  versions: z.array(ArtifactVersionDtoSchema),
  files_version: z.number().int().positive(),
  files: z.array(ArtifactFileDtoSchema),
});
export type ArtifactDetailDto = z.infer<typeof ArtifactDetailDtoSchema>;

export const ArtifactListResponseSchema = z.object({
  artifacts: z.array(ArtifactSummaryDtoSchema),
});
export type ArtifactListResponse = z.infer<typeof ArtifactListResponseSchema>;

export const ArtifactPreviewTicketDtoSchema = z.object({
  ticket: z.string(),
  entry_url: z.string(),
  expires_at: z.number(),
});
export type ArtifactPreviewTicketDto = z.infer<typeof ArtifactPreviewTicketDtoSchema>;

export const SettleArtifactInputSchema = z.object({
  status: ArtifactStatusSchema,
});
export type SettleArtifactInput = z.infer<typeof SettleArtifactInputSchema>;

export const ArtifactChangedReasonSchema = z.enum([
  'created',
  'version_pushed',
  'settled',
  'reopened',
]);
export type ArtifactChangedReason = z.infer<typeof ArtifactChangedReasonSchema>;

/** Emitted on `conversation-side:{home_conversation_id}` after an artifact commit. */
export const ArtifactChangedEventSchema = z.object({
  artifact_id: z.string(),
  artifact_number: z.number().int().positive(),
  home_conversation_id: z.string(),
  current_version: z.number().int().positive(),
  status: ArtifactStatusSchema,
  reason: ArtifactChangedReasonSchema,
});
export type ArtifactChangedEvent = z.infer<typeof ArtifactChangedEventSchema>;

export const ARTIFACT_CHANGED_EVENT = 'artifact_changed';
