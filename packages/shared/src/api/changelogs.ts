import { z } from 'zod';

export const ChangelogPlatformSchema = z.enum(['all', 'desktop', 'ios']);
export type ChangelogPlatform = z.infer<typeof ChangelogPlatformSchema>;

export const ChangelogStatusSchema = z.enum(['draft', 'published']);
export type ChangelogStatus = z.infer<typeof ChangelogStatusSchema>;

export const ChangelogEntryDtoSchema = z.object({
  id: z.string(),
  version: z.string(),
  platform: ChangelogPlatformSchema,
  title: z.string(),
  body_markdown: z.string(),
  status: ChangelogStatusSchema,
  published_at: z.number().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type ChangelogEntryDto = z.infer<typeof ChangelogEntryDtoSchema>;

export const ChangelogListDtoSchema = z.object({
  changelogs: z.array(ChangelogEntryDtoSchema),
});
export type ChangelogListDto = z.infer<typeof ChangelogListDtoSchema>;

export const UpsertChangelogRequestDtoSchema = z.object({
  version: z.string().trim().min(1).max(64),
  platform: ChangelogPlatformSchema,
  title: z.string().trim().min(1).max(200),
  body_markdown: z.string().min(1).max(65536),
  status: ChangelogStatusSchema.optional(),
  published_at: z.number().int().nullable().optional(),
});
export type UpsertChangelogRequestDto = z.infer<typeof UpsertChangelogRequestDtoSchema>;

export const UpsertChangelogResponseDtoSchema = z.object({
  changelog: ChangelogEntryDtoSchema,
  created: z.boolean(),
});
export type UpsertChangelogResponseDto = z.infer<typeof UpsertChangelogResponseDtoSchema>;

export const DeleteChangelogResponseDtoSchema = z.object({
  deleted: z.literal(true),
});
export type DeleteChangelogResponseDto = z.infer<typeof DeleteChangelogResponseDtoSchema>;

export const changelogPaths = {
  list: (params?: { platform?: 'desktop' | 'ios'; limit?: number }) => {
    const query = new URLSearchParams();
    if (params?.platform) query.set('platform', params.platform);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    const qs = query.toString();
    return qs ? `/api/changelogs?${qs}` : '/api/changelogs';
  },
} as const;
