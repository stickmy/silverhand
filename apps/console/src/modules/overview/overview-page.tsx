import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient } from '@/lib/api-client';
import {
  ActivityBarChart,
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SkeletonBlock,
  StatCard,
} from '@/components/ui';
import { formatNumber, formatPercent, formatTimestamp } from '@/lib/format';

export function OverviewPage({ api }: { api: ConsoleApiClient }): JSX.Element {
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
