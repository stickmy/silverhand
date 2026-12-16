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
  { value: 7 as const, label: '近 7 天' },
  { value: 30 as const, label: '近 30 天' },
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
          placeholder="搜索 Workspace..."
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
          message={query.error instanceof Error ? query.error.message : '加载 Workspace 列表失败。'}
          onRetry={() => void query.refetch()}
        />
      ) : null}

      <Card className="overflow-hidden">
        <CardHeader
          title="Workspaces"
          action={query.data ? <Badge mono>{formatNumber(query.data.total_matching)}</Badge> : null}
        />
        {query.isPending ? (
          <div className="space-y-2.5 p-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-10" />
            ))}
          </div>
        ) : query.data && query.data.workspaces.length === 0 ? (
          <EmptyState
            title="未找到 Workspace"
            description={deferredSearch ? '请尝试调整搜索词。' : undefined}
          />
        ) : query.data ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                    <th className="px-5 py-2.5">Workspace</th>
                    <th className="px-4 py-2.5">状态</th>
                    <th className="px-4 py-2.5 text-right">成员</th>
                    <th className="px-4 py-2.5 text-right">Agent</th>
                    <th className="px-4 py-2.5 text-right">频道</th>
                    <th className="px-4 py-2.5 text-right">消息（近 {days} 天）</th>
                    <th className="px-5 py-2.5 text-right">最近活跃</th>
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
                          <Badge tone="warn">已归档</Badge>
                        ) : (
                          <Badge tone="ok">正常</Badge>
                        )}
                      </td>
                      <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                        {formatNumber(ws.member_count)}
                      </td>
                      <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                        {formatNumber(ws.agent_count)}
                      </td>
                      <td
                        className="tabular px-4 py-3 text-right text-(--c-text-secondary)"
                        title={
                          ws.archived_channels > 0
                            ? `另有 ${formatNumber(ws.archived_channels)} 个已归档频道`
                            : undefined
                        }
                      >
                        {formatNumber(ws.active_channels)}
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
