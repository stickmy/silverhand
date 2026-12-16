import { useDeferredValue, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient, ConsoleWindowDays } from '@/lib/api-client';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  Pagination,
  SearchInput,
  SegmentedControl,
  SkeletonBlock,
} from '@/components/ui';
import { formatNumber, formatRelativeTime, formatTimestamp } from '@/lib/format';

const WINDOW_OPTIONS = [
  { value: 7 as const, label: '7 days' },
  { value: 30 as const, label: '30 days' },
];

export function WorkspacesPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const [days, setDays] = useState<ConsoleWindowDays>(7);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.trim());

  const query = useQuery({
    queryKey: ['console', 'workspaces', { days, q: deferredSearch, page }],
    queryFn: ({ signal }) =>
      api.getWorkspaces({ days, q: deferredSearch || undefined, page }, signal),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput
          value={search}
          onChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          placeholder="Search workspace name or ID..."
        />
        <SegmentedControl
          value={days}
          options={WINDOW_OPTIONS}
          onChange={(next) => {
            setDays(next);
            setPage(1);
          }}
        />
      </div>

      {query.isError ? (
        <ErrorBanner
          message={
            query.error instanceof Error ? query.error.message : 'Failed to load workspaces.'
          }
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <Card className="overflow-hidden">
        <CardHeader
          title="Workspaces"
          subtitle={
            query.data
              ? `${formatNumber(query.data.total_matching)} regular workspaces (excluding agent home spaces)`
              : 'Loading workspaces...'
          }
        />
        {query.isPending ? (
          <div className="space-y-2.5 p-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-10" />
            ))}
          </div>
        ) : query.data && query.data.workspaces.length === 0 ? (
          <EmptyState
            title="No workspaces found"
            description={deferredSearch ? 'Try adjusting your search filter.' : undefined}
          />
        ) : query.data ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Workspace</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Members</th>
                    <th className="px-4 py-2.5 text-right">Agents</th>
                    <th className="px-4 py-2.5 text-right">Channels</th>
                    <th className="px-4 py-2.5 text-right">Messages ({days}d)</th>
                    <th className="px-5 py-2.5 text-right">Last Activity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--c-border)">
                  {query.data.workspaces.map((ws) => (
                    <tr key={ws.workspace_id} className="transition-colors hover:bg-(--c-hover)">
                      <td className="px-5 py-3">
                        <div className="font-medium text-(--c-text)">{ws.name}</div>
                        <div className="font-mono-code text-[11px] text-(--c-text-muted)">
                          {ws.workspace_id}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {ws.archived_at !== null ? (
                          <Badge tone="warn">Archived</Badge>
                        ) : (
                          <Badge tone="ok">Active</Badge>
                        )}
                      </td>
                      <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                        {formatNumber(ws.member_count)}
                      </td>
                      <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                        {formatNumber(ws.agent_count)}
                      </td>
                      <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                        <span>{formatNumber(ws.active_channels)}</span>
                        {ws.archived_channels > 0 ? (
                          <span className="ml-1 text-[11px] text-(--c-text-muted)">
                            (+{ws.archived_channels} arch)
                          </span>
                        ) : null}
                      </td>
                      <td className="tabular px-4 py-3 text-right font-medium text-(--c-text)">
                        {formatNumber(ws.message_count)}
                      </td>
                      <td
                        className="tabular px-5 py-3 text-right text-(--c-text-muted)"
                        title={formatTimestamp(ws.last_message_at, query.data.time_zone)}
                      >
                        {formatRelativeTime(ws.last_message_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={query.data.page}
              pageSize={query.data.page_size}
              total={query.data.total_matching}
              onPageChange={setPage}
            />
          </>
        ) : null}
      </Card>
    </div>
  );
}
