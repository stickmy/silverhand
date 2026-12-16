import { useQuery } from '@tanstack/react-query';
import type { ConsoleApiClient } from '@/lib/api-client';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SkeletonBlock,
  StatCard,
} from '@/components/ui';
import { formatBytes, formatNumber, formatTimestamp } from '@/lib/format';

export function SystemPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const query = useQuery({
    queryKey: ['console', 'system'],
    queryFn: ({ signal }) => api.getSystem(signal),
  });

  if (query.isPending) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-24" />
          ))}
        </div>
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
        message={
          query.error instanceof Error ? query.error.message : 'Failed to load system diagnostics.'
        }
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const inbox = data.inbox_health;
  const schedules = data.schedule_health;
  const storage = data.storage_summary;

  return (
    <div className="space-y-6">
      {/* Top Health KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Inbox Pending"
          value={inbox.pending}
          sublabel={`${formatNumber(inbox.in_flight)} currently in flight`}
          tone={inbox.pending > 20 ? 'warn' : 'neutral'}
        />
        <StatCard
          label="Delivery Failures (24h)"
          value={inbox.failed_24h}
          sublabel={`${formatNumber(inbox.failed_total)} total recorded`}
          tone={inbox.failed_24h > 0 ? 'danger' : 'ok'}
        />
        <StatCard
          label="Overdue Schedules"
          value={schedules.overdue}
          sublabel={`${formatNumber(schedules.pending)} pending · ${formatNumber(schedules.firing)} firing`}
          tone={schedules.overdue > 0 ? 'warn' : 'ok'}
        />
        <StatCard
          label="Active Sessions (24h)"
          value={storage.active_sessions_24h}
          sublabel={`Snapshot ${formatTimestamp(data.generated_at, data.time_zone)}`}
        />
      </div>

      {/* Delivery Failure Reasons + Schedules Breakdown */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Delivery Failure Reasons"
            subtitle="Aggregated inbox failure codes (no message content)"
            action={
              <Badge tone={inbox.failed_total > 0 ? 'warn' : 'ok'} mono>
                {formatNumber(inbox.failed_total)} total
              </Badge>
            }
          />
          <div className="p-5">
            {inbox.recent_failure_reasons.length === 0 ? (
              <EmptyState
                title="Zero delivery failures"
                description="All recorded inbox deliveries settled without terminal errors."
              />
            ) : (
              <dl className="divide-y divide-(--c-border)">
                {inbox.recent_failure_reasons.map((item) => (
                  <div
                    key={item.reason}
                    className="flex items-center justify-between gap-3 py-2.5 text-xs"
                  >
                    <dt className="font-mono-code truncate text-(--c-text-secondary)">
                      {item.reason}
                    </dt>
                    <dd>
                      <Badge tone="danger" mono>
                        {formatNumber(item.count)}
                      </Badge>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Schedules Breakdown"
            subtitle="Current scheduler state across all agents"
          />
          <dl className="divide-y divide-(--c-border) px-5 text-xs">
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Pending</dt>
              <dd className="tabular font-medium text-(--c-text)">
                {formatNumber(schedules.pending)}
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Firing</dt>
              <dd className="tabular font-medium text-(--c-text)">
                {formatNumber(schedules.firing)}
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Overdue</dt>
              <dd>
                <Badge tone={schedules.overdue > 0 ? 'warn' : 'ok'} mono>
                  {formatNumber(schedules.overdue)}
                </Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Completed (Done)</dt>
              <dd className="tabular text-(--c-text-secondary)">{formatNumber(schedules.done)}</dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Cancelled</dt>
              <dd className="tabular text-(--c-text-secondary)">
                {formatNumber(schedules.cancelled)}
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Failed</dt>
              <dd>
                <Badge tone={schedules.failed > 0 ? 'danger' : 'neutral'} mono>
                  {formatNumber(schedules.failed)}
                </Badge>
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      {/* Storage & Tasks + Protocol Contract */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Storage & Tasks" subtitle="Database-level volume summary" />
          <dl className="divide-y divide-(--c-border) px-5 text-xs">
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Attachments Stored</dt>
              <dd className="tabular font-medium text-(--c-text)">
                {formatNumber(storage.attachments_count)} files ·{' '}
                <span className="font-mono-code text-(--c-text-secondary)">
                  {formatBytes(storage.attachments_bytes)}
                </span>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Open Tasks</dt>
              <dd className="tabular font-medium text-(--c-text)">
                {formatNumber(storage.tasks_open)}{' '}
                <span className="text-(--c-text-muted)">
                  / {formatNumber(storage.tasks_total)} total
                </span>
              </dd>
            </div>
          </dl>
        </Card>

        <Card>
          <CardHeader title="Server Protocol Contract" subtitle="Running wire versions" />
          <dl className="divide-y divide-(--c-border) px-5 text-xs">
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Desktop Server API Epoch</dt>
              <dd>
                <Badge tone="accent" mono>
                  v{data.server_contract.current_desktop_api_epoch}
                </Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Minimum Client API Epoch</dt>
              <dd>
                <Badge mono>v{data.server_contract.minimum_client_api_epoch}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt className="text-(--c-text-muted)">Outbound Daemon Protocol</dt>
              <dd>
                <Badge mono>v{data.server_contract.outbound_protocol_version}</Badge>
              </dd>
            </div>
          </dl>
        </Card>
      </div>
    </div>
  );
}
