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
  open_comment_count: z.number().int().nonnegative().default(0),
  /** Per-viewer unread state (present on human artifact reads; omitted on agent reads). */
  has_unread: z.boolean().optional(),
  unread_mention_count: z.number().int().nonnegative().optional(),
  has_new_version: z.boolean().optional(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type ArtifactSummaryDto = z.infer<typeof ArtifactSummaryDtoSchema>;

export const ArtifactDetailDtoSchema = ArtifactSummaryDtoSchema.extend({
  versions: z.array(ArtifactVersionDtoSchema),
  files_version: z.number().int().positive(),
  files: z.array(ArtifactFileDtoSchema),
  followers: z.array(ArtifactActorSchema).default([]),
  merged_files: z.array(z.string()).optional(),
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

export const RenameArtifactInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type RenameArtifactInput = z.infer<typeof RenameArtifactInputSchema>;

export const ArtifactChangedReasonSchema = z.enum([
  'created',
  'version_pushed',
  'renamed',
  'settled',
  'reopened',
  'comment_added',
  'comment_updated',
  'comment_deleted',
  'comment_resolved',
  'review_submitted',
  'followers_changed',
]);
export type ArtifactChangedReason = z.infer<typeof ArtifactChangedReasonSchema>;

/** M2 anchor payload stored as structured JSON on root comments (#task:3386). */
export const ArtifactTextQuoteAnchorSchema = z.object({
  kind: z.literal('text_quote'),
  file: z.string(),
  quote: z.string(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
});
export type ArtifactTextQuoteAnchor = z.infer<typeof ArtifactTextQuoteAnchorSchema>;

export const ArtifactElementAnchorSchema = z.object({
  kind: z.literal('element'),
  file: z.string(),
  selector: z.string(),
  label: z.string().optional(),
  text_excerpt: z.string().optional(),
  point: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
});
export type ArtifactElementAnchor = z.infer<typeof ArtifactElementAnchorSchema>;

export const ArtifactAnchorSchema = z.discriminatedUnion('kind', [
  ArtifactTextQuoteAnchorSchema,
  ArtifactElementAnchorSchema,
]);
export type ArtifactAnchor = z.infer<typeof ArtifactAnchorSchema>;

export const ArtifactCommentStateSchema = z.enum(['draft', 'published']);
export type ArtifactCommentState = z.infer<typeof ArtifactCommentStateSchema>;

export const ArtifactCommentStatusSchema = z.enum(['open', 'resolved']);
export type ArtifactCommentStatus = z.infer<typeof ArtifactCommentStatusSchema>;

export const ArtifactCommentDtoSchema = z.object({
  id: z.string(),
  artifact_id: z.string(),
  comment_seq: z.number().int().positive(),
  version: z.number().int().positive(),
  parent_comment_id: z.string().nullable(),
  review_id: z.string().nullable(),
  anchor: ArtifactAnchorSchema.nullable(),
  body: z.string(),
  attachment_ids: z.array(z.string()),
  state: ArtifactCommentStateSchema,
  status: ArtifactCommentStatusSchema,
  author: ArtifactActorSchema,
  resolved_at: z.number().nullable(),
  resolved_version: z.number().int().positive().nullable(),
  resolved_by: ArtifactActorSchema.nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type ArtifactCommentDto = z.infer<typeof ArtifactCommentDtoSchema>;

export const ArtifactResolveBatchResponseSchema = z.object({
  comments: z.array(ArtifactCommentDtoSchema),
});
export type ArtifactResolveBatchResponse = z.infer<typeof ArtifactResolveBatchResponseSchema>;

export const ArtifactCommentsPageDtoSchema = z.object({
  artifact_id: z.string(),
  artifact_number: z.number().int().positive(),
  current_version: z.number().int().positive(),
  comments: z.array(ArtifactCommentDtoSchema),
  drafts: z.array(ArtifactCommentDtoSchema),
  open_comment_count: z.number().int().nonnegative(),
  following: z.boolean(),
  has_more: z.boolean().optional(),
  next_after_seq: z.number().int().positive().nullable().optional(),
});
export type ArtifactCommentsPageDto = z.infer<typeof ArtifactCommentsPageDtoSchema>;

export const SubmitArtifactReviewResponseSchema = z.object({
  review_id: z.string(),
  comments: z.array(ArtifactCommentDtoSchema),
});
export type SubmitArtifactReviewResponse = z.infer<typeof SubmitArtifactReviewResponseSchema>;

export const ArtifactFollowResponseSchema = z.object({
  following: z.boolean(),
});
export type ArtifactFollowResponse = z.infer<typeof ArtifactFollowResponseSchema>;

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

/**
 * Closed vocabulary of backend artifact refusal codes adopted by the CLI as
 * `subkind` values. Keep in lockstep with `artifact.rs`.
 */
export const ARTIFACT_REFUSAL_CODES = [
  'artifact_base_required',
  'artifact_stale',
  'artifact_conflict',
  'artifact_settled',
  'artifact_too_many_files',
  'artifact_file_too_large',
  'artifact_too_large',
  'artifact_blob_missing',
] as const;
export type ArtifactRefusalCode = (typeof ARTIFACT_REFUSAL_CODES)[number];

/** Artifact upload limits matching `backend-core/.../artifact.rs`. */
export const ARTIFACT_MAX_FILES = 200;
export const ARTIFACT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const ARTIFACT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
