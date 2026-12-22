import { z } from 'zod';
import { ConversationVisibilitySchema } from '../db/schema.js';

export const InviteScopeKindSchema = z.enum(['workspace', 'conversation']);
export type InviteScopeKind = z.infer<typeof InviteScopeKindSchema>;

export const INVITE_ERROR_CODES = {
  notFound: 'invite_not_found',
  revoked: 'invite_revoked',
  expired: 'invite_expired',
  exhausted: 'invite_exhausted',
  targetUnavailable: 'invite_target_unavailable',
  rateLimited: 'rate_limited',
} as const;

export const InviteLinkDtoSchema = z.object({
  id: z.string(),
  code: z.string(),
  scope_kind: InviteScopeKindSchema,
  workspace_id: z.string(),
  conversation_id: z.string().nullable(),
  created_by_user_id: z.string().nullable(),
  created_by_display_name: z.string().nullable(),
  max_uses: z.number().int().positive().nullable(),
  use_count: z.number().int().nonnegative(),
  expires_at: z.number().int().nullable(),
  revoked_at: z.number().int().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});
export type InviteLinkDto = z.infer<typeof InviteLinkDtoSchema>;

export const InviteLinksResponseSchema = z.object({
  invites: z.array(InviteLinkDtoSchema),
});
export type InviteLinksResponse = z.infer<typeof InviteLinksResponseSchema>;

export const CreateInviteLinkInputSchema = z.object({
  conversation_id: z.string().min(1).nullable().optional(),
  expires_at: z.number().int().positive().nullable().optional(),
  max_uses: z.number().int().positive().nullable().optional(),
});
export type CreateInviteLinkInput = z.infer<typeof CreateInviteLinkInputSchema>;

export const UpdateInviteLinkInputSchema = z
  .object({
    expires_at: z.number().int().positive().nullable().optional(),
    max_uses: z.number().int().positive().nullable().optional(),
  })
  .refine((v) => v.expires_at !== undefined || v.max_uses !== undefined, {
    message: 'at least one of expires_at or max_uses must be provided',
  });
export type UpdateInviteLinkInput = z.infer<typeof UpdateInviteLinkInputSchema>;

export const InvitePreviewDtoSchema = z.object({
  code: z.string(),
  scope_kind: InviteScopeKindSchema,
  workspace: z.object({
    id: z.string(),
    name: z.string(),
  }),
  conversation: z
    .object({
      id: z.string(),
      title: z.string(),
      visibility: ConversationVisibilitySchema,
    })
    .nullable(),
  inviter: z
    .object({
      display_name: z.string(),
      avatar_url: z.string().nullable().optional(),
    })
    .nullable(),
  expires_at: z.number().int().nullable(),
  max_uses: z.number().int().positive().nullable(),
  use_count: z.number().int().nonnegative(),
  signup_enabled: z.boolean(),
});
export type InvitePreviewDto = z.infer<typeof InvitePreviewDtoSchema>;

export const InviteJoinedSummarySchema = z.object({
  scope_kind: InviteScopeKindSchema,
  workspace_id: z.string(),
  conversation_id: z.string().nullable(),
});
export type InviteJoinedSummary = z.infer<typeof InviteJoinedSummarySchema>;

export const InviteAcceptResponseSchema = z.object({
  scope_kind: InviteScopeKindSchema,
  workspace_id: z.string(),
  conversation_id: z.string().nullable(),
  already_member: z.boolean(),
  workspace_enrolled: z.boolean(),
  conversation_enrolled: z.boolean(),
});
export type InviteAcceptResponse = z.infer<typeof InviteAcceptResponseSchema>;
