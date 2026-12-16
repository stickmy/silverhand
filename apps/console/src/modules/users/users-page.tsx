import { useDeferredValue, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient, ConsoleWindowDays } from '@/lib/api-client';
import {
  ActivityBarChart,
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
import { CloseIcon } from '@/components/icons';
import { formatNumber, formatRelativeTime, formatTimestamp } from '@/lib/format';

const WINDOW_OPTIONS = [
  { value: 7 as const, label: '7 days' },
  { value: 30 as const, label: '30 days' },
];

export function UsersPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const [days, setDays] = useState<ConsoleWindowDays>(7);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const deferredSearch = useDeferredValue(search.trim());

  const listQuery = useQuery({
    queryKey: ['console', 'users', { days, q: deferredSearch, page }],
    queryFn: ({ signal }) => api.getUsers({ days, q: deferredSearch || undefined, page }, signal),
  });

  const detailQuery = useQuery({
    queryKey: ['console', 'user-detail', { userId: selectedUserId, days }],
    queryFn: ({ signal }) => api.getUserDetail(selectedUserId!, days, signal),
    enabled: selectedUserId !== null,
  });

  function handleWindowChange(next: ConsoleWindowDays): void {
    setDays(next);
    setPage(1);
  }

  function handleSearchChange(next: string): void {
    setSearch(next);
    setPage(1);
  }

  return (
    <div className="space-y-6">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchInput value={search} onChange={handleSearchChange} placeholder="Search users..." />
        <SegmentedControl value={days} options={WINDOW_OPTIONS} onChange={handleWindowChange} />
      </div>

      {listQuery.isError ? (
        <ErrorBanner
          message={
            listQuery.error instanceof Error ? listQuery.error.message : 'Failed to load users.'
          }
          onRetry={() => void listQuery.refetch()}
        />
      ) : null}

      {/* Top Contributors Strip */}
      {listQuery.data && listQuery.data.top_users.length > 0 ? (
        <Card>
          <CardHeader title={`Top Active Users (${days}d)`} />
          <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-3 lg:grid-cols-5">
            {listQuery.data.top_users.slice(0, 10).map((user, index) => {
              const selected = selectedUserId === user.user_id;
              return (
                <button
                  key={user.user_id}
                  type="button"
                  onClick={() => setSelectedUserId(user.user_id)}
                  className={
                    selected
                      ? 'flex flex-col items-start rounded-lg border border-(--c-accent) bg-(--c-accent-soft) p-3 text-left transition-colors'
                      : 'flex flex-col items-start rounded-lg border border-(--c-border) bg-(--c-bg)/60 p-3 text-left transition-colors hover:bg-(--c-hover)'
                  }
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="font-mono-code text-[10px] font-semibold text-(--c-text-muted)">
                      #{index + 1}
                    </span>
                    <Badge tone="accent" mono>
                      {formatNumber(user.message_count)}
                    </Badge>
                  </div>
                  <div className="mt-1.5 w-full truncate text-xs font-semibold text-(--c-text)">
                    {user.display_name || user.name}
                  </div>
                  <div className="font-mono-code w-full truncate text-[11px] text-(--c-text-muted)">
                    @{user.name}
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      ) : null}

      {/* Main Split: Users Table + Optional Drill-down Drawer */}
      <div className={selectedUserId ? 'grid gap-5 lg:grid-cols-[1fr_380px]' : ''}>
        <Card className="overflow-hidden">
          <CardHeader
            title="All Users"
            action={
              listQuery.data ? (
                <Badge mono>{formatNumber(listQuery.data.total_matching)}</Badge>
              ) : null
            }
          />
          {listQuery.isPending ? (
            <div className="space-y-2.5 p-5">
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonBlock key={i} className="h-10" />
              ))}
            </div>
          ) : listQuery.data && listQuery.data.users.length === 0 ? (
            <EmptyState
              title="No users found"
              description={
                deferredSearch ? 'Try clearing or shortening your search query.' : undefined
              }
            />
          ) : listQuery.data ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-(--c-border) bg-(--c-sunken)/60 text-[11px] font-medium text-(--c-text-muted)">
                      <th className="px-5 py-2.5">User</th>
                      <th className="px-4 py-2.5 text-right">Messages</th>
                      <th className="px-4 py-2.5 text-right">Active Days</th>
                      <th className="px-4 py-2.5 text-right">Channels</th>
                      <th className="px-4 py-2.5 text-right">Last Message</th>
                      <th className="px-5 py-2.5 text-right">Last Auth</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-(--c-border)">
                    {listQuery.data.users.map((user) => {
                      const active = selectedUserId === user.user_id;
                      return (
                        <tr
                          key={user.user_id}
                          onClick={() => setSelectedUserId(user.user_id)}
                          className={
                            active
                              ? 'cursor-pointer bg-(--c-accent-soft)/60 transition-colors'
                              : 'cursor-pointer transition-colors hover:bg-(--c-hover)'
                          }
                        >
                          <td className="px-5 py-3">
                            <div className="font-medium text-(--c-text)">
                              {user.display_name || user.name}
                            </div>
                            <div className="font-mono-code text-[11px] text-(--c-text-muted)">
                              @{user.name}
                            </div>
                          </td>
                          <td className="tabular px-4 py-3 text-right font-medium text-(--c-text)">
                            {formatNumber(user.message_count)}
                          </td>
                          <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                            {user.active_days} / {days}
                          </td>
                          <td className="tabular px-4 py-3 text-right text-(--c-text-secondary)">
                            {formatNumber(user.conversation_count)}
                          </td>
                          <td
                            className="tabular px-4 py-3 text-right text-(--c-text-muted)"
                            title={formatTimestamp(user.last_message_at, listQuery.data.time_zone)}
                          >
                            {formatRelativeTime(user.last_message_at)}
                          </td>
                          <td
                            className="tabular px-5 py-3 text-right text-(--c-text-muted)"
                            title={formatTimestamp(
                              user.last_authenticated_at,
                              listQuery.data.time_zone,
                            )}
                          >
                            {formatRelativeTime(user.last_authenticated_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={listQuery.data.page}
                pageSize={listQuery.data.page_size}
                total={listQuery.data.total_matching}
                onPageChange={setPage}
              />
            </>
          ) : null}
        </Card>

        {selectedUserId ? (
          <Card className="h-fit lg:sticky lg:top-20">
            <CardHeader
              title={
                detailQuery.data ? (
                  <span className="flex flex-wrap items-baseline gap-1.5">
                    <span>{detailQuery.data.user.display_name || detailQuery.data.user.name}</span>
                    <span className="font-mono-code text-[11px] font-normal text-(--c-text-muted)">
                      @{detailQuery.data.user.name}
                    </span>
                  </span>
                ) : (
                  'User Detail'
                )
              }
              action={
                <button
                  type="button"
                  onClick={() => setSelectedUserId(null)}
                  aria-label="Close user detail"
                  className="rounded-md p-1 text-(--c-text-muted) hover:bg-(--c-hover) hover:text-(--c-text)"
                >
                  <CloseIcon className="size-4" />
                </button>
              }
            />
            <div className="p-5">
              {detailQuery.isPending ? (
                <div className="space-y-3">
                  <SkeletonBlock className="h-16" />
                  <SkeletonBlock className="h-40" />
                </div>
              ) : detailQuery.isError ? (
                <ErrorBanner
                  message={
                    detailQuery.error instanceof Error
                      ? detailQuery.error.message
                      : 'Failed to load user detail.'
                  }
                  onRetry={() => void detailQuery.refetch()}
                />
              ) : detailQuery.data ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-lg bg-(--c-sunken) p-2.5">
                      <div className="text-[11px] text-(--c-text-muted)">Messages</div>
                      <div className="tabular mt-0.5 text-base font-semibold text-(--c-text)">
                        {formatNumber(detailQuery.data.user.message_count)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-(--c-sunken) p-2.5">
                      <div className="text-[11px] text-(--c-text-muted)">Active Days</div>
                      <div className="tabular mt-0.5 text-base font-semibold text-(--c-text)">
                        {detailQuery.data.user.active_days}
                      </div>
                    </div>
                    <div className="rounded-lg bg-(--c-sunken) p-2.5">
                      <div className="text-[11px] text-(--c-text-muted)">Streams</div>
                      <div className="tabular mt-0.5 text-base font-semibold text-(--c-text)">
                        {formatNumber(detailQuery.data.user.conversation_count)}
                      </div>
                    </div>
                  </div>

                  <ActivityBarChart
                    data={detailQuery.data.daily_activity.map((d) => ({
                      date: d.date,
                      primary: d.message_count,
                    }))}
                    primaryLabel="Messages"
                    height={150}
                  />

                  <dl className="divide-y divide-(--c-border) border-t border-(--c-border) text-xs">
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-(--c-text-muted)">User ID</dt>
                      <dd className="font-mono-code text-[11px] text-(--c-text-secondary)">
                        {detailQuery.data.user.user_id}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-(--c-text-muted)">Last Message</dt>
                      <dd className="tabular text-(--c-text-secondary)">
                        {formatTimestamp(
                          detailQuery.data.user.last_message_at,
                          detailQuery.data.time_zone,
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-(--c-text-muted)">Last Auth</dt>
                      <dd className="tabular text-(--c-text-secondary)">
                        {formatTimestamp(
                          detailQuery.data.user.last_authenticated_at,
                          detailQuery.data.time_zone,
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : null}
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
