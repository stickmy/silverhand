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
        message={query.error instanceof Error ? query.error.message : 'Failed to load overview.'}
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
    meta: `${formatNumber(day.speaking_users)} active speakers`,
  }));

  return (
    <div className="space-y-6">
      {/* Primary Totals Bento */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Users" value={data.totals.users} />
        <StatCard label="Agents" value={data.totals.agents} />
        <StatCard label="Workspaces" value={data.totals.regular_workspaces} />
        <StatCard
          label="Active Channels"
          value={data.totals.active_channels}
          sublabel={
            data.totals.archived_channels > 0
              ? `${formatNumber(data.totals.archived_channels)} archived`
              : 'No archived channels'
          }
        />
        <StatCard label="Active Computers" value={data.totals.active_computers} />
        <StatCard label="Total Messages" value={data.totals.messages} />
      </div>

      {/* 7d / 30d Activity Windows */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.activity_windows.map((window) => {
          const totalMessages = window.human_messages + window.agent_messages;
          return (
            <Card key={window.days}>
              <CardHeader
                title={`Last ${window.days} Days`}
                subtitle={`Calendar window in ${data.time_zone}`}
                action={
                  <Badge tone="accent" mono>
                    {window.days}d
                  </Badge>
                }
              />
              <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">Signed-In Users</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.authenticated_users)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">Speaking Users</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.speaking_users)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">Human Messages</div>
                  <div className="tabular mt-1 text-lg font-semibold text-(--c-text)">
                    {formatNumber(window.human_messages)}
                  </div>
                  <div className="tabular text-[11px] text-(--c-text-muted)">
                    {formatPercent(window.human_messages, totalMessages)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-(--c-text-muted)">Agent Messages</div>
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
          title="30-Day Message Volume"
          subtitle={`Daily human & agent messages (${data.time_zone}), cached ${data.cache_ttl_seconds}s`}
          action={
            <span className="font-mono-code text-[11px] text-(--c-text-muted)">
              Updated {formatTimestamp(data.generated_at, data.time_zone)}
            </span>
          }
        />
        <div className="p-5">
          <ActivityBarChart
            data={series}
            primaryLabel="Human"
            secondaryLabel="Agent"
            height={210}
          />
        </div>
      </Card>

      {/* Bottom Split: Agent Runtimes + Server Contract */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Agent Runtimes"
            subtitle="Distribution of registered agents by runtime backend"
          />
          <div className="p-5">
            {data.agent_runtimes.length === 0 ? (
              <EmptyState title="No agents registered yet" />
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
          <CardHeader
            title="Server Protocol Contract"
            subtitle="Active wire compatibility boundaries enforced by this server"
          />
          <dl className="divide-y divide-(--c-border) px-5">
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Current Desktop API Epoch</dt>
              <dd>
                <Badge tone="accent" mono>
                  v{data.server_contract.current_desktop_api_epoch}
                </Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Minimum Client API Epoch</dt>
              <dd>
                <Badge mono>v{data.server_contract.minimum_client_api_epoch}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Outbound Daemon Protocol</dt>
              <dd>
                <Badge mono>v{data.server_contract.outbound_protocol_version}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3.5 text-xs">
              <dt className="text-(--c-text-muted)">Analytics Time Zone</dt>
              <dd className="font-mono-code text-(--c-text-secondary)">{data.time_zone}</dd>
            </div>
          </dl>
        </Card>
      </div>
    </div>
  );
}
