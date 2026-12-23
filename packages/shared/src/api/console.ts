import { z } from 'zod';

export const ConsoleTotalsDtoSchema = z.object({
  users: z.number(),
  agents: z.number(),
  regular_workspaces: z.number(),
  active_channels: z.number(),
  archived_channels: z.number(),
  messages: z.number(),
  active_computers: z.number(),
});
export type ConsoleTotalsDto = z.infer<typeof ConsoleTotalsDtoSchema>;

export const ConsoleActivityWindowDtoSchema = z.object({
  days: z.number(),
  authenticated_users: z.number(),
  speaking_users: z.number(),
  human_messages: z.number(),
  agent_messages: z.number(),
});
export type ConsoleActivityWindowDto = z.infer<typeof ConsoleActivityWindowDtoSchema>;

export const ConsoleDailyActivityDtoSchema = z.object({
  date: z.string(),
  speaking_users: z.number(),
  human_messages: z.number(),
  agent_messages: z.number(),
});
export type ConsoleDailyActivityDto = z.infer<typeof ConsoleDailyActivityDtoSchema>;

export const ConsoleRuntimeCountDtoSchema = z.object({
  runtime: z.string(),
  count: z.number(),
});
export type ConsoleRuntimeCountDto = z.infer<typeof ConsoleRuntimeCountDtoSchema>;

export const ConsoleClientVersionCountDtoSchema = z.object({
  client_surface: z.string(),
  platform: z.string(),
  app_version: z.string(),
  users_7d: z.number(),
  users_30d: z.number(),
  users_total: z.number(),
});
export type ConsoleClientVersionCountDto = z.infer<typeof ConsoleClientVersionCountDtoSchema>;

export const ConsoleDaemonVersionCountDtoSchema = z.object({
  daemon_version: z.string(),
  computers_7d: z.number(),
  computers_30d: z.number(),
  computers_total: z.number(),
  owners_total: z.number(),
});
export type ConsoleDaemonVersionCountDto = z.infer<typeof ConsoleDaemonVersionCountDtoSchema>;

export const ConsoleServerContractDtoSchema = z.object({
  current_desktop_api_epoch: z.number(),
  minimum_client_api_epoch: z.number(),
  outbound_protocol_version: z.number(),
});
export type ConsoleServerContractDto = z.infer<typeof ConsoleServerContractDtoSchema>;

export const ConsoleOverviewDtoSchema = z.object({
  generated_at: z.number(),
  time_zone: z.string(),
  cache_ttl_seconds: z.number(),
  totals: ConsoleTotalsDtoSchema,
  activity_windows: z.array(ConsoleActivityWindowDtoSchema),
  daily_activity: z.array(ConsoleDailyActivityDtoSchema),
  agent_runtimes: z.array(ConsoleRuntimeCountDtoSchema),
  client_versions: z.array(ConsoleClientVersionCountDtoSchema),
  daemon_versions: z.array(ConsoleDaemonVersionCountDtoSchema),
  server_contract: ConsoleServerContractDtoSchema,
});
export type ConsoleOverviewDto = z.infer<typeof ConsoleOverviewDtoSchema>;

export const ConsoleUserActivityDtoSchema = z.object({
  user_id: z.string(),
  name: z.string(),
  display_name: z.string(),
  message_count: z.number(),
  active_days: z.number(),
  conversation_count: z.number(),
  last_message_at: z.number().nullable(),
  last_authenticated_at: z.number().nullable(),
});
export type ConsoleUserActivityDto = z.infer<typeof ConsoleUserActivityDtoSchema>;

export const ConsoleUsersDtoSchema = z.object({
  generated_at: z.number(),
  time_zone: z.string(),
  days: z.number(),
  page: z.number(),
  page_size: z.number(),
  total_matching: z.number(),
  users: z.array(ConsoleUserActivityDtoSchema),
  top_users: z.array(ConsoleUserActivityDtoSchema),
});
export type ConsoleUsersDto = z.infer<typeof ConsoleUsersDtoSchema>;

export const ConsoleUserDayDtoSchema = z.object({
  date: z.string(),
  message_count: z.number(),
});
export type ConsoleUserDayDto = z.infer<typeof ConsoleUserDayDtoSchema>;

export const ConsoleUserDetailDtoSchema = z.object({
  generated_at: z.number(),
  time_zone: z.string(),
  days: z.number(),
  user: ConsoleUserActivityDtoSchema,
  daily_activity: z.array(ConsoleUserDayDtoSchema),
});
export type ConsoleUserDetailDto = z.infer<typeof ConsoleUserDetailDtoSchema>;

export const ConsoleWorkspaceActivityDtoSchema = z.object({
  workspace_id: z.string(),
  name: z.string(),
  created_at: z.number(),
  archived_at: z.number().nullable(),
  member_count: z.number(),
  agent_count: z.number(),
  active_channels: z.number(),
  archived_channels: z.number(),
  message_count: z.number(),
  last_message_at: z.number().nullable(),
});
export type ConsoleWorkspaceActivityDto = z.infer<typeof ConsoleWorkspaceActivityDtoSchema>;

export const ConsoleWorkspacesDtoSchema = z.object({
  generated_at: z.number(),
  time_zone: z.string(),
  days: z.number(),
  page: z.number(),
  page_size: z.number(),
  total_matching: z.number(),
  workspaces: z.array(ConsoleWorkspaceActivityDtoSchema),
});
export type ConsoleWorkspacesDto = z.infer<typeof ConsoleWorkspacesDtoSchema>;

export const ConsoleComputerDtoSchema = z.object({
  host_id: z.string(),
  name: z.string(),
  display_label: z.string().nullable(),
  kind: z.string(),
  provisioning_source: z.string(),
  owner_name: z.string().nullable(),
  daemon_version: z.string().nullable(),
  agent_count: z.number(),
  created_at: z.number(),
  activated_at: z.number().nullable(),
  last_seen_at: z.number().nullable(),
  revoked_at: z.number().nullable(),
});
export type ConsoleComputerDto = z.infer<typeof ConsoleComputerDtoSchema>;

export const ConsoleAgentDtoSchema = z.object({
  agent_id: z.string(),
  name: z.string(),
  display_name: z.string(),
  runtime: z.string(),
  model: z.string().nullable(),
  session_scope: z.string(),
  materialization_status: z.string(),
  host_id: z.string(),
  host_name: z.string(),
  owner_name: z.string(),
  message_count: z.number(),
  last_activity_at: z.number().nullable(),
  created_at: z.number(),
});
export type ConsoleAgentDto = z.infer<typeof ConsoleAgentDtoSchema>;

export const ConsoleFleetDtoSchema = z.object({
  generated_at: z.number(),
  time_zone: z.string(),
  days: z.number(),
  limit: z.number(),
  total_computers: z.number(),
  active_computers: z.number(),
  total_agents: z.number(),
  computers: z.array(ConsoleComputerDtoSchema),
  agents: z.array(ConsoleAgentDtoSchema),
});
export type ConsoleFleetDto = z.infer<typeof ConsoleFleetDtoSchema>;

export const consolePaths = {
  overview: () => '/console/api/overview',
  users: (params?: { days?: 7 | 30; q?: string; page?: number }) => {
    const query = new URLSearchParams();
    if (params?.days !== undefined) query.set('days', String(params.days));
    if (params?.q) query.set('q', params.q);
    if (params?.page !== undefined) query.set('page', String(params.page));
    const qs = query.toString();
    return qs ? `/console/api/users?${qs}` : '/console/api/users';
  },
  userDetail: (userId: string, days: 7 | 30 = 7) =>
    `/console/api/users/${encodeURIComponent(userId)}?days=${days}`,
  workspaces: (params?: { days?: 7 | 30; q?: string; page?: number }) => {
    const query = new URLSearchParams();
    if (params?.days !== undefined) query.set('days', String(params.days));
    if (params?.q) query.set('q', params.q);
    if (params?.page !== undefined) query.set('page', String(params.page));
    const qs = query.toString();
    return qs ? `/console/api/workspaces?${qs}` : '/console/api/workspaces';
  },
  fleet: (days: 7 | 30 = 7) => `/console/api/fleet?days=${days}`,
  changelogs: () => '/console/api/changelogs',
  changelogById: (id: string) => `/console/api/changelogs/${encodeURIComponent(id)}`,
} as const;
