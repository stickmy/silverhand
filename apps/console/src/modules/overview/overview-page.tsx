import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient } from '@/lib/api-client';
import {
  ActivityBarChart,
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SegmentedControl,
  SkeletonBlock,
  StatCard,
} from '@/components/ui';
import { formatNumber, formatPercent, formatTimestamp } from '@/lib/format';

type VersionWindow = '7d' | '30d' | 'total';

const VERSION_WINDOW_OPTIONS: readonly { value: VersionWindow; label: string }[] = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'total', label: '全部' },
];

function formatClientPlatform(clientSurface: string, platform: string): string {
  if (clientSurface === 'ios' || platform === 'ios') return 'iOS';
  if (platform === 'darwin') return 'Desktop · macOS';
  if (platform === 'win32') return 'Desktop · Windows';
  if (platform === 'linux') return 'Desktop · Linux';
  return `${clientSurface} · ${platform}`;
}

export function OverviewPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const [versionWindow, setVersionWindow] = useState<VersionWindow>('7d');
  const query = useQuery({
    queryKey: ['console', 'overview'],
    queryFn: ({ signal }) => api.getOverview({ signal }),
    staleTime: 30_000,
  });

  if (query.isPending) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-24" />
          ))}
        </div>
        <SkeletonBlock className="h-72" />
        <div className="grid gap-4 lg:grid-cols-2">
          <SkeletonBlock className="h-56" />
          <SkeletonBlock className="h-56" />
        </div>
      </div>
    );
  }

  if (query.isError) {
    return (
      <ErrorBanner
        message={query.error instanceof Error ? query.error.message : '加载总览数据失败。'}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const totalAgents = data.agent_runtimes.reduce((sum, item) => sum + item.count, 0);
  const versionBuckets = data.client_versions
    .map((item) => ({
      ...item,
      users:
        versionWindow === '7d'
          ? item.users_7d
          : versionWindow === '30d'
            ? item.users_30d
            : item.users_total,
    }))
    .filter((item) => item.users > 0)
    .sort((a, b) => b.users - a.users || b.app_version.localeCompare(a.app_version));
  const totalVersionUsers = versionBuckets.reduce((sum, item) => sum + item.users, 0);
  const daemonBuckets = data.daemon_versions
    .map((item) => ({
      ...item,
      computers:
        versionWindow === '7d'
          ? item.computers_7d
          : versionWindow === '30d'
            ? item.computers_30d
            : item.computers_total,
    }))
    .filter((item) => item.computers > 0)
    .sort((a, b) => b.computers - a.computers || b.daemon_version.localeCompare(a.daemon_version));
  const totalDaemonComputers = daemonBuckets.reduce((sum, item) => sum + item.computers, 0);
  const series = data.daily_activity.map((day) => ({
    date: day.date,
    primary: day.human_messages,
    secondary: day.agent_messages,
    meta: `${formatNumber(day.speaking_users)} 位活跃用户`,
  }));

  return (
    <div className="space-y-6">
      {/* Primary Totals Bento */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="用户数" value={data.totals.users} />
        <StatCard label="Agent 数" value={data.totals.agents} />
        <StatCard label="Workspace 数" value={data.totals.regular_workspaces} />
        <StatCard label="活跃频道" value={data.totals.active_channels} />
        <StatCard label="活跃 Computer" value={data.totals.active_computers} />
        <StatCard label="消息总数" value={data.totals.messages} />
      </div>

      {/* 7d / 30d Activity Windows */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.activity_windows.map((window) => {
          const totalMessages = window.human_messages + window.agent_messages;
          return (
            <Card key={window.days}>
              <CardHeader title={`近 ${window.days} 天`} />
              <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">登录用户</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.authenticated_users)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">发言用户</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.speaking_users)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">人类消息</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.human_messages)}
                  </div>
                  <div className="tabular text-[11px] text-(--c-text-muted)">
                    {formatPercent(window.human_messages, totalMessages)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">Agent 消息</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.agent_messages)}
                  </div>
                  <div className="tabular text-[11px] text-(--c-text-muted)">
                    {formatPercent(window.agent_messages, totalMessages)}
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* 30-Day Activity Trend */}
      <Card>
        <CardHeader
          title="近 30 天消息趋势"
          action={
            <span className="font-mono-code text-[11px] text-(--c-text-muted)">
              {formatTimestamp(data.generated_at, data.time_zone)} · {data.time_zone}
            </span>
          }
        />
        <div className="p-5">
          <ActivityBarChart data={series} primaryLabel="人类" secondaryLabel="Agent" height={210} />
        </div>
      </Card>

      {/* Client & Daemon Version Distributions */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="客户端版本分布"
            action={
              <SegmentedControl
                value={versionWindow}
                options={VERSION_WINDOW_OPTIONS}
                onChange={setVersionWindow}
              />
            }
          />
          <div className="p-5">
            {versionBuckets.length === 0 ? (
              <EmptyState title="暂无客户端版本记录" />
            ) : (
              <div className="space-y-3">
                {versionBuckets.map((item) => {
                  const width =
                    totalVersionUsers > 0 ? Math.max(4, (item.users / totalVersionUsers) * 100) : 0;
                  const key = `${item.client_surface}:${item.platform}:${item.app_version}`;
                  return (
                    <div key={key} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-medium text-(--c-text)">
                            {formatClientPlatform(item.client_surface, item.platform)}
                          </span>
                          <Badge mono>v{item.app_version}</Badge>
                        </div>
                        <span className="tabular shrink-0 text-(--c-text-muted)">
                          {formatNumber(item.users)} ({formatPercent(item.users, totalVersionUsers)}
                          )
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-(--c-sunken)">
                        <div
                          className="h-full rounded-full bg-(--c-accent)"
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Daemon 版本分布"
            action={
              <SegmentedControl
                value={versionWindow}
                options={VERSION_WINDOW_OPTIONS}
                onChange={setVersionWindow}
              />
            }
          />
          <div className="p-5">
            {daemonBuckets.length === 0 ? (
              <EmptyState title="暂无 Daemon 版本记录" />
            ) : (
              <div className="space-y-3">
                {daemonBuckets.map((item) => {
                  const width =
                    totalDaemonComputers > 0
                      ? Math.max(4, (item.computers / totalDaemonComputers) * 100)
                      : 0;
                  return (
                    <div key={item.daemon_version} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge mono>v{item.daemon_version}</Badge>
                          {item.owners_total > 0 ? (
                            <span className="tabular truncate text-[11px] text-(--c-text-muted)">
                              {formatNumber(item.owners_total)} 位归属用户
                            </span>
                          ) : null}
                        </div>
                        <span className="tabular shrink-0 text-(--c-text-muted)">
                          {formatNumber(item.computers)} (
                          {formatPercent(item.computers, totalDaemonComputers)})
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-(--c-sunken)">
                        <div
                          className="h-full rounded-full bg-(--c-accent)"
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Bottom Split: Agent Runtimes + Protocol Versions */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Agent Runtime 分布" />
          <div className="p-5">
            {data.agent_runtimes.length === 0 ? (
              <EmptyState title="暂无已注册 Agent" />
            ) : (
              <div className="space-y-3">
                {data.agent_runtimes.map((item) => {
                  const width = totalAgents > 0 ? Math.max(4, (item.count / totalAgents) * 100) : 0;
                  return (
                    <div key={item.runtime} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono-code font-medium text-(--c-text)">
                          {item.runtime}
                        </span>
                        <span className="tabular text-(--c-text-muted)">
                          {formatNumber(item.count)} ({formatPercent(item.count, totalAgents)})
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-(--c-sunken)">
                        <div
                          className="h-full rounded-full bg-(--c-accent)"
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="协议版本" />
          <dl className="divide-y divide-(--c-border) px-5">
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Desktop API</dt>
              <dd>
                <Badge tone="accent" mono>
                  v{data.server_contract.current_desktop_api_epoch}
                </Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">最低客户端 API</dt>
              <dd>
                <Badge mono>v{data.server_contract.minimum_client_api_epoch}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Daemon 协议</dt>
              <dd>
                <Badge mono>v{data.server_contract.outbound_protocol_version}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">统计时区</dt>
              <dd className="font-mono-code text-(--c-text-secondary)">{data.time_zone}</dd>
            </div>
          </dl>
        </Card>
      </div>
    </div>
  );
}
