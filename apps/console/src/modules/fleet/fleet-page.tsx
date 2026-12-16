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
  { value: 7 as const, label: '7 days' },
  { value: 30 as const, label: '30 days' },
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
        message={query.error instanceof Error ? query.error.message : 'Failed to load fleet.'}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const revokedComputers = Math.max(0, data.total_computers - data.active_computers);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Registered Agents" value={data.total_agents} />
        <StatCard
          label="Active Computers"
          value={data.active_computers}
          sublabel={
            revokedComputers > 0 ? `${formatNumber(revokedComputers)} revoked` : 'None revoked'
          }
          tone="ok"
        />
        <StatCard label="Total Computers" value={data.total_computers} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl value={tab} options={TAB_OPTIONS} onChange={setTab} />
          <SearchInput
            value={filter}
            onChange={setFilter}
            placeholder={
              tab === 'agents'
                ? 'Filter by agent, runtime, model, host...'
                : 'Filter by computer name, owner, host ID...'
            }
          />
        </div>
        <SegmentedControl value={days} options={WINDOW_OPTIONS} onChange={setDays} />
      </div>

      {tab === 'agents' ? (
        <Card className="overflow-hidden">
          <CardHeader
            title="Agents"
            subtitle={`Showing ${formatNumber(filteredAgents.length)} of ${formatNumber(data.total_agents)} agents (cap ${data.limit})`}
          />
          {filteredAgents.length === 0 ? (
            <EmptyState title="No matching agents" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Agent</th>
                    <th className="px-4 py-2.5">Runtime / Model</th>
                    <th className="px-4 py-2.5">Scope</th>
                    <th className="px-4 py-2.5">Host</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Messages ({days}d)</th>
                    <th className="px-5 py-2.5 text-right">Last Active</th>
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
                          @{agent.name} · by @{agent.owner_name}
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
                          <Badge tone="ok">active</Badge>
                        ) : agent.materialization_status === 'failed' ? (
                          <Badge tone="danger">failed</Badge>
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
            title="Computers (Hosts)"
            subtitle={`Showing ${formatNumber(filteredComputers.length)} of ${formatNumber(data.total_computers)} hosts (cap ${data.limit})`}
          />
          {filteredComputers.length === 0 ? (
            <EmptyState title="No matching computers" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Computer</th>
                    <th className="px-4 py-2.5">Owner</th>
                    <th className="px-4 py-2.5">Provisioning</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Agents</th>
                    <th className="px-5 py-2.5 text-right">Last Seen</th>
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
                        {host.owner_name ? `@${host.owner_name}` : 'system'}
                      </td>
                      <td className="px-4 py-3">
                        <Badge mono>{host.provisioning_source}</Badge>
                      </td>
                      <td className="px-4 py-3">
                        {host.revoked_at !== null ? (
                          <Badge tone="danger">revoked</Badge>
                        ) : host.activated_at !== null ? (
                          <Badge tone="ok">active</Badge>
                        ) : (
                          <Badge tone="warn">pending</Badge>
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
