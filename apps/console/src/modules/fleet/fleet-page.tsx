import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient, ConsoleWindowDays } from '@/lib/api-client';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SearchInput,
  SegmentedControl,
  SkeletonBlock,
  StatCard,
} from '@/components/ui';
import { formatNumber, formatRelativeTime, formatTimestamp } from '@/lib/format';

type FleetTab = 'agents' | 'computers';

const TAB_OPTIONS = [
  { value: 'agents' as const, label: 'Agents' },
  { value: 'computers' as const, label: 'Computers' },
];

const WINDOW_OPTIONS = [
  { value: 7 as const, label: '近 7 天' },
  { value: 30 as const, label: '近 30 天' },
];

export function FleetPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const [tab, setTab] = useState<FleetTab>('agents');
  const [days, setDays] = useState<ConsoleWindowDays>(7);
  const [filter, setFilter] = useState('');

  const query = useQuery({
    queryKey: ['console', 'fleet', { days }],
    queryFn: ({ signal }) => api.getFleet(days, signal),
  });

  const needle = filter.trim().toLowerCase();

  const filteredAgents = useMemo(() => {
    const list = query.data?.agents ?? [];
    if (!needle) return list;
    return list.filter(
      (a) =>
        a.name.toLowerCase().includes(needle) ||
        a.display_name.toLowerCase().includes(needle) ||
        a.runtime.toLowerCase().includes(needle) ||
        (a.model ?? '').toLowerCase().includes(needle) ||
        a.host_name.toLowerCase().includes(needle) ||
        a.owner_name.toLowerCase().includes(needle),
    );
  }, [query.data?.agents, needle]);

  const filteredComputers = useMemo(() => {
    const list = query.data?.computers ?? [];
    if (!needle) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(needle) ||
        (c.display_label ?? '').toLowerCase().includes(needle) ||
        (c.owner_name ?? '').toLowerCase().includes(needle) ||
        (c.daemon_version ?? '').toLowerCase().includes(needle) ||
        c.host_id.toLowerCase().includes(needle),
    );
  }, [query.data?.computers, needle]);

  if (query.isPending) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-3 gap-3">
          <SkeletonBlock className="h-24" />
          <SkeletonBlock className="h-24" />
          <SkeletonBlock className="h-24" />
        </div>
        <SkeletonBlock className="h-72" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <ErrorBanner
        message={
          query.error instanceof Error ? query.error.message : '加载 Agent 与 Computer 列表失败。'
        }
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Agent 总数" value={data.total_agents} />
        <StatCard label="活跃 Computer" value={data.active_computers} tone="ok" />
        <StatCard label="Computer 总数" value={data.total_computers} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            value={tab}
            options={TAB_OPTIONS}
            onChange={(next) => {
              setTab(next);
              setFilter('');
            }}
          />
          <SearchInput
            value={filter}
            onChange={setFilter}
            placeholder={tab === 'agents' ? '筛选 Agent...' : '筛选 Computer...'}
            className="sm:w-64"
          />
        </div>
        {tab === 'agents' ? (
          <SegmentedControl value={days} options={WINDOW_OPTIONS} onChange={setDays} />
        ) : null}
      </div>

      {tab === 'agents' ? (
        <Card className="overflow-hidden">
          <CardHeader
            title="Agents"
            action={<Badge mono>{formatNumber(filteredAgents.length)}</Badge>}
          />
          {filteredAgents.length === 0 ? (
            <EmptyState title="没有匹配的 Agent" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Agent</th>
                    <th className="px-4 py-2.5">Runtime / Model</th>
                    <th className="px-4 py-2.5">会话范围</th>
                    <th className="px-4 py-2.5">所属 Computer</th>
                    <th className="px-4 py-2.5">状态</th>
                    <th className="px-4 py-2.5 text-right">消息（近 {days} 天）</th>
                    <th className="px-5 py-2.5 text-right">最近活跃</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--c-border)">
                  {filteredAgents.map((agent) => (
                    <tr key={agent.agent_id} className="transition-colors hover:bg-(--c-hover)">
                      <td className="px-5 py-3">
                        <div className="font-medium text-(--c-text)">
                          {agent.display_name || agent.name}
                        </div>
                        <div className="font-mono-code text-[11px] text-(--c-text-muted)">
                          @{agent.name} · 归属 @{agent.owner_name}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="accent" mono>
                            {agent.runtime}
                          </Badge>
                          {agent.model ? (
                            <span className="font-mono-code text-[11px] text-(--c-text-muted)">
                              {agent.model}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge mono>{agent.session_scope}</Badge>
                      </td>
                      <td className="px-4 py-3 text-(--c-text-secondary)">{agent.host_name}</td>
                      <td className="px-4 py-3">
                        {agent.materialization_status === 'active' ? (
                          <Badge tone="ok">正常</Badge>
                        ) : agent.materialization_status === 'failed' ? (
                          <Badge tone="danger">异常</Badge>
                        ) : (
                          <Badge tone="warn">{agent.materialization_status}</Badge>
                        )}
                      </td>
                      <td className="tabular px-4 py-3 text-right font-medium text-(--c-text)">
                        {formatNumber(agent.message_count)}
                      </td>
                      <td
                        className="tabular px-5 py-3 text-right text-(--c-text-muted)"
                        title={formatTimestamp(agent.last_activity_at, data.time_zone)}
                      >
                        {formatRelativeTime(agent.last_activity_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <CardHeader
            title="Computers"
            action={<Badge mono>{formatNumber(filteredComputers.length)}</Badge>}
          />
          {filteredComputers.length === 0 ? (
            <EmptyState title="没有匹配的 Computer" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Computer</th>
                    <th className="px-4 py-2.5">归属</th>
                    <th className="px-4 py-2.5">注册来源</th>
                    <th className="px-4 py-2.5">Daemon 版本</th>
                    <th className="px-4 py-2.5">状态</th>
                    <th className="px-4 py-2.5 text-right">Agent 数</th>
                    <th className="px-5 py-2.5 text-right">最近在线</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--c-border)">
                  {filteredComputers.map((host) => (
                    <tr key={host.host_id} className="transition-colors hover:bg-(--c-hover)">
                      <td className="px-5 py-3">
                        <div className="font-medium text-(--c-text)">
                          {host.display_label || host.name}
                        </div>
                        <div className="font-mono-code text-[11px] text-(--c-text-muted)">
                          {host.host_id}
                        </div>
                      </td>
                      <td className="font-mono-code px-4 py-3 text-(--c-text-secondary)">
                        {host.owner_name ? `@${host.owner_name}` : '系统'}
                      </td>
                      <td className="px-4 py-3">
                        <Badge mono>{host.provisioning_source}</Badge>
                      </td>
                      <td className="px-4 py-3">
                        {host.daemon_version ? (
                          <Badge mono>v{host.daemon_version}</Badge>
                        ) : (
                          <span className="text-(--c-text-muted)">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {host.revoked_at !== null ? (
                          <Badge tone="danger">已吊销</Badge>
                        ) : host.activated_at !== null ? (
                          <Badge tone="ok">正常</Badge>
                        ) : (
                          <Badge tone="warn">待激活</Badge>
                        )}
                      </td>
                      <td className="tabular px-4 py-3 text-right font-medium text-(--c-text)">
                        {formatNumber(host.agent_count)}
                      </td>
                      <td
                        className="tabular px-5 py-3 text-right text-(--c-text-muted)"
                        title={formatTimestamp(host.last_seen_at, data.time_zone)}
                      >
                        {formatRelativeTime(host.last_seen_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
