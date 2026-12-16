import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChangelogEntryDto, ChangelogPlatform, ChangelogStatus } from '@silverhand/shared';
import type { ConsoleApiClient } from '@/lib/api-client';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SegmentedControl,
  SkeletonBlock,
} from '@/components/ui';
import { PlusIcon, TrashIcon } from '@/components/icons';
import { formatNumber, formatTimestamp } from '@/lib/format';

type PlatformFilter = 'any' | ChangelogPlatform;
type EditorMode = 'write' | 'preview';

const FILTER_OPTIONS: readonly { value: PlatformFilter; label: string }[] = [
  { value: 'any', label: '全部' },
  { value: 'desktop', label: 'Desktop' },
  { value: 'ios', label: 'iOS' },
  { value: 'all', label: 'All' },
];

const PLATFORM_OPTIONS: readonly { value: ChangelogPlatform; label: string }[] = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'ios', label: 'iOS' },
  { value: 'all', label: 'All' },
];

const STATUS_OPTIONS: readonly { value: ChangelogStatus; label: string }[] = [
  { value: 'published', label: '已发布' },
  { value: 'draft', label: '草稿' },
];

const EDITOR_MODE_OPTIONS: readonly { value: EditorMode; label: string }[] = [
  { value: 'write', label: '编辑' },
  { value: 'preview', label: '预览' },
];

function platformLabel(platform: ChangelogPlatform): string {
  if (platform === 'desktop') return 'Desktop';
  if (platform === 'ios') return 'iOS';
  return 'All';
}

interface DraftForm {
  id: string | null;
  version: string;
  platform: ChangelogPlatform;
  title: string;
  body_markdown: string;
  status: ChangelogStatus;
}

const EMPTY_FORM: DraftForm = {
  id: null,
  version: '',
  platform: 'desktop',
  title: '',
  body_markdown: '',
  status: 'published',
};

function toForm(entry: ChangelogEntryDto): DraftForm {
  return {
    id: entry.id,
    version: entry.version,
    platform: entry.platform,
    title: entry.title,
    body_markdown: entry.body_markdown,
    status: entry.status,
  };
}

export function ChangelogsPage({ api }: { api: ConsoleApiClient }): JSX.Element {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<PlatformFilter>('any');
  const [form, setForm] = useState<DraftForm>(EMPTY_FORM);
  const [editorMode, setEditorMode] = useState<EditorMode>('write');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const listQuery = useQuery({
    queryKey: ['console', 'changelogs'],
    queryFn: ({ signal }) => api.getChangelogs(signal),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api.upsertChangelog({
        version: form.version.trim(),
        platform: form.platform,
        title: form.title.trim(),
        body_markdown: form.body_markdown,
        status: form.status,
      }),
    onSuccess: (res) => {
      setForm(toForm(res.changelog));
      setFeedback({
        tone: 'ok',
        text: res.created
          ? `已创建 ${platformLabel(res.changelog.platform)} v${res.changelog.version}`
          : `已更新 ${platformLabel(res.changelog.platform)} v${res.changelog.version}`,
      });
      void queryClient.invalidateQueries({ queryKey: ['console', 'changelogs'] });
    },
    onError: (err) => {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : '保存失败。',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteChangelog(id),
    onSuccess: (_res, deletedId) => {
      setConfirmDeleteId(null);
      if (form.id === deletedId) {
        setForm(EMPTY_FORM);
      }
      setFeedback({ tone: 'ok', text: '已删除该更新日志。' });
      void queryClient.invalidateQueries({ queryKey: ['console', 'changelogs'] });
    },
    onError: (err) => {
      setConfirmDeleteId(null);
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : '删除失败。',
      });
    },
  });

  const filtered = useMemo(() => {
    const items = listQuery.data?.changelogs ?? [];
    if (filter === 'any') return items;
    return items.filter((item) => item.platform === filter);
  }, [listQuery.data?.changelogs, filter]);

  function handleSelect(entry: ChangelogEntryDto): void {
    setForm(toForm(entry));
    setConfirmDeleteId(null);
    setFeedback(null);
  }

  function handleCreateNew(): void {
    setForm(EMPTY_FORM);
    setEditorMode('write');
    setConfirmDeleteId(null);
    setFeedback(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setFeedback(null);
    if (!form.version.trim() || !form.title.trim() || !form.body_markdown.trim()) {
      setFeedback({ tone: 'danger', text: '版本号、标题与 Markdown 正文不能为空。' });
      return;
    }
    saveMutation.mutate();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl value={filter} options={FILTER_OPTIONS} onChange={setFilter} />
        <button
          type="button"
          onClick={handleCreateNew}
          className="inline-flex items-center gap-1.5 rounded-lg bg-(--c-accent) px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-(--c-accent-hover)"
        >
          <PlusIcon className="size-3.5" />
          <span>新建更新日志</span>
        </button>
      </div>

      {listQuery.isError ? (
        <ErrorBanner
          message={
            listQuery.error instanceof Error ? listQuery.error.message : '加载更新日志失败。'
          }
          onRetry={() => void listQuery.refetch()}
        />
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
        {/* List */}
        <Card className="h-fit overflow-hidden">
          <CardHeader
            title="版本列表"
            action={listQuery.data ? <Badge mono>{formatNumber(filtered.length)}</Badge> : null}
          />
          {listQuery.isPending ? (
            <div className="space-y-2.5 p-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <SkeletonBlock key={i} className="h-14" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState title="暂无更新日志" />
          ) : (
            <div className="divide-y divide-(--c-border)">
              {filtered.map((entry) => {
                const selected = form.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => handleSelect(entry)}
                    className={
                      selected
                        ? 'flex w-full flex-col gap-1.5 bg-(--c-accent-soft)/70 px-4 py-3 text-left transition-colors'
                        : 'flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors hover:bg-(--c-hover)'
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Badge tone="accent" mono>
                          v{entry.version}
                        </Badge>
                        <Badge mono>{platformLabel(entry.platform)}</Badge>
                      </div>
                      {entry.status === 'published' ? (
                        <Badge tone="ok">已发布</Badge>
                      ) : (
                        <Badge tone="warn">草稿</Badge>
                      )}
                    </div>
                    <div className="truncate text-xs font-medium text-(--c-text)">
                      {entry.title}
                    </div>
                    <div className="tabular font-mono-code text-[11px] text-(--c-text-muted)">
                      {formatTimestamp(entry.published_at ?? entry.updated_at)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {/* Editor / Preview */}
        <Card className="overflow-hidden">
          <CardHeader
            title={form.id ? `编辑 v${form.version}` : '新建更新日志'}
            action={
              <SegmentedControl
                value={editorMode}
                options={EDITOR_MODE_OPTIONS}
                onChange={setEditorMode}
              />
            }
          />
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="text-xs font-medium text-(--c-text-secondary)">版本号</span>
                <input
                  type="text"
                  value={form.version}
                  onChange={(e) => setForm((prev) => ({ ...prev, version: e.target.value }))}
                  placeholder="0.5.7"
                  className="font-mono-code mt-1.5 w-full rounded-lg border border-(--c-border-strong) bg-(--c-bg) px-3 py-1.5 text-xs text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
                />
              </label>

              <div>
                <span className="block text-xs font-medium text-(--c-text-secondary)">平台</span>
                <div className="mt-1.5">
                  <SegmentedControl
                    value={form.platform}
                    options={PLATFORM_OPTIONS}
                    onChange={(next) => setForm((prev) => ({ ...prev, platform: next }))}
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-(--c-text-secondary)">状态</span>
                <div className="mt-1.5">
                  <SegmentedControl
                    value={form.status}
                    options={STATUS_OPTIONS}
                    onChange={(next) => setForm((prev) => ({ ...prev, status: next }))}
                  />
                </div>
              </div>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-(--c-text-secondary)">标题</span>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="例如：消息引用回复与独立控制台"
                className="mt-1.5 w-full rounded-lg border border-(--c-border-strong) bg-(--c-bg) px-3 py-1.5 text-xs text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
              />
            </label>

            <div>
              <span className="block text-xs font-medium text-(--c-text-secondary)">
                Markdown 正文
              </span>
              {editorMode === 'write' ? (
                <textarea
                  value={form.body_markdown}
                  onChange={(e) => setForm((prev) => ({ ...prev, body_markdown: e.target.value }))}
                  rows={14}
                  placeholder={'### 新增\n- 支持消息引用回复\n\n### 修复\n- 优化宽屏气泡排版'}
                  className="font-mono-code mt-1.5 w-full resize-y rounded-lg border border-(--c-border-strong) bg-(--c-bg) p-3 text-xs leading-relaxed text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
                />
              ) : (
                <div className="mt-1.5 min-h-[260px] rounded-lg border border-(--c-border) bg-(--c-bg)/60 p-4">
                  {form.body_markdown.trim() ? (
                    <div className="console-markdown">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {form.body_markdown}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <span className="text-xs text-(--c-text-muted)">暂无内容</span>
                  )}
                </div>
              )}
            </div>

            {feedback ? (
              <div
                role="status"
                className={
                  feedback.tone === 'ok'
                    ? 'rounded-lg bg-(--c-ok-soft) px-3 py-2 text-xs text-(--c-ok)'
                    : 'rounded-lg bg-(--c-danger-soft) px-3 py-2 text-xs text-(--c-danger)'
                }
              >
                {feedback.text}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--c-border) pt-4">
              <div>
                {form.id ? (
                  confirmDeleteId === form.id ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(form.id!)}
                        className="rounded-lg bg-(--c-danger) px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {deleteMutation.isPending ? '删除中...' : '确认删除'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-(--c-border) px-2.5 py-1.5 text-xs text-(--c-text-secondary) hover:bg-(--c-hover)"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(form.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-(--c-text-muted) hover:bg-(--c-danger-soft) hover:text-(--c-danger)"
                    >
                      <TrashIcon className="size-3.5" />
                      <span>删除</span>
                    </button>
                  )
                ) : null}
              </div>

              <button
                type="submit"
                disabled={saveMutation.isPending}
                className="rounded-lg bg-(--c-accent) px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-(--c-accent-hover) disabled:opacity-50"
              >
                {saveMutation.isPending
                  ? '保存中...'
                  : form.status === 'published'
                    ? '保存并发布'
                    : '保存草稿'}
              </button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
