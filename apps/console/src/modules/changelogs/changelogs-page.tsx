import { useEffect, useMemo, useState, type FormEvent } from 'react';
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
import { CloseIcon, EditIcon, PlusIcon, TrashIcon } from '@/components/icons';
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<DraftForm>(EMPTY_FORM);
  const [editorMode, setEditorMode] = useState<EditorMode>('write');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const listQuery = useQuery({
    queryKey: ['console', 'changelogs'],
    queryFn: ({ signal }) => api.getChangelogs(signal),
  });

  const filtered = useMemo(() => {
    const items = listQuery.data?.changelogs ?? [];
    if (filter === 'any') return items;
    return items.filter((item) => item.platform === filter);
  }, [listQuery.data?.changelogs, filter]);

  const selectedEntry = useMemo(() => {
    if (filtered.length === 0) return null;
    if (selectedId) {
      const match = filtered.find((item) => item.id === selectedId);
      if (match) return match;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  const saveMutation = useMutation({
    mutationFn: (payload: {
      version: string;
      platform: ChangelogPlatform;
      title: string;
      body_markdown: string;
      status: ChangelogStatus;
    }) => api.upsertChangelog(payload),
    onSuccess: (res) => {
      if (filter !== 'any' && filter !== res.changelog.platform) {
        setFilter('any');
      }
      setSelectedId(res.changelog.id);
      setDrawerOpen(false);
      setFormError(null);
      setNotice({
        tone: 'ok',
        text: res.created
          ? `已创建 ${platformLabel(res.changelog.platform)} v${res.changelog.version}`
          : `已更新 ${platformLabel(res.changelog.platform)} v${res.changelog.version}`,
      });
      void queryClient.invalidateQueries({ queryKey: ['console', 'changelogs'] });
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : '保存失败。');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteChangelog(id),
    onSuccess: (_res, deletedId) => {
      setConfirmDeleteId(null);
      if (selectedId === deletedId) {
        setSelectedId(null);
      }
      setNotice({ tone: 'ok', text: '已删除该更新日志。' });
      void queryClient.invalidateQueries({ queryKey: ['console', 'changelogs'] });
    },
    onError: (err) => {
      setConfirmDeleteId(null);
      setNotice({
        tone: 'danger',
        text: err instanceof Error ? err.message : '删除失败。',
      });
    },
  });

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !saveMutation.isPending) {
        setDrawerOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, saveMutation.isPending]);

  function openCreateDrawer(): void {
    setForm({
      ...EMPTY_FORM,
      platform: filter === 'any' ? 'desktop' : filter,
    });
    setEditorMode('write');
    setFormError(null);
    setNotice(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(entry: ChangelogEntryDto): void {
    setForm(toForm(entry));
    setEditorMode('write');
    setFormError(null);
    setNotice(null);
    setConfirmDeleteId(null);
    setDrawerOpen(true);
  }

  function closeDrawer(): void {
    if (saveMutation.isPending) return;
    setDrawerOpen(false);
  }

  function handleSelect(entry: ChangelogEntryDto): void {
    setSelectedId(entry.id);
    setConfirmDeleteId(null);
    setNotice(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setFormError(null);
    if (!form.version.trim() || !form.title.trim() || !form.body_markdown.trim()) {
      setFormError('版本号、标题与 Markdown 正文不能为空。');
      return;
    }
    saveMutation.mutate({
      version: form.version.trim(),
      platform: form.platform,
      title: form.title.trim(),
      body_markdown: form.body_markdown,
      status: form.status,
    });
  }

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={filter}
          options={FILTER_OPTIONS}
          onChange={(next) => {
            setFilter(next);
            setConfirmDeleteId(null);
          }}
        />
        <button
          type="button"
          onClick={openCreateDrawer}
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

      {notice ? (
        <div
          role="status"
          className={
            notice.tone === 'ok'
              ? 'flex items-center justify-between gap-3 rounded-xl border border-(--c-ok)/20 bg-(--c-ok-soft) px-4 py-2.5 text-xs text-(--c-ok)'
              : 'flex items-center justify-between gap-3 rounded-xl border border-(--c-danger)/20 bg-(--c-danger-soft) px-4 py-2.5 text-xs text-(--c-danger)'
          }
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <CloseIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {/* Master-Detail Split: Narrow List + Read-only Detail */}
      <div className="grid items-start gap-5 lg:grid-cols-[280px_1fr]">
        {/* Left: Narrow Version List */}
        <Card className="overflow-hidden">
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
            <div className="max-h-[calc(100vh-220px)] divide-y divide-(--c-border) overflow-y-auto">
              {filtered.map((entry) => {
                const selected = selectedEntry?.id === entry.id;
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

        {/* Right: Detail Reader */}
        <Card className="min-h-[360px] overflow-hidden">
          {listQuery.isPending ? (
            <div className="space-y-4 p-6">
              <div className="flex items-center gap-2">
                <SkeletonBlock className="h-5 w-16" />
                <SkeletonBlock className="h-5 w-14" />
                <SkeletonBlock className="h-5 w-12" />
              </div>
              <SkeletonBlock className="h-6 w-2/5" />
              <div className="space-y-2.5 pt-2">
                <SkeletonBlock className="h-3.5 w-full" />
                <SkeletonBlock className="h-3.5 w-11/12" />
                <SkeletonBlock className="h-3.5 w-3/4" />
              </div>
            </div>
          ) : selectedEntry ? (
            <>
              <CardHeader
                title={
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent" mono>
                      v{selectedEntry.version}
                    </Badge>
                    <Badge mono>{platformLabel(selectedEntry.platform)}</Badge>
                    {selectedEntry.status === 'published' ? (
                      <Badge tone="ok">已发布</Badge>
                    ) : (
                      <Badge tone="warn">草稿</Badge>
                    )}
                  </div>
                }
                action={
                  confirmDeleteId === selectedEntry.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(selectedEntry.id)}
                        className="rounded-lg bg-(--c-danger) px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {deleteMutation.isPending ? '删除中...' : '确认删除'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-(--c-border) px-2.5 py-1 text-xs text-(--c-text-secondary) hover:bg-(--c-hover)"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditDrawer(selectedEntry)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-(--c-border) bg-(--c-surface) px-2.5 py-1 text-xs font-medium text-(--c-text-secondary) transition-colors hover:bg-(--c-hover) hover:text-(--c-text)"
                      >
                        <EditIcon className="size-3.5" />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(selectedEntry.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-(--c-text-muted) transition-colors hover:bg-(--c-danger-soft) hover:text-(--c-danger)"
                      >
                        <TrashIcon className="size-3.5" />
                        <span>删除</span>
                      </button>
                    </>
                  )
                }
              />

              <article className="p-6">
                <h1 className="text-base font-semibold tracking-[-0.015em] text-(--c-text)">
                  {selectedEntry.title}
                </h1>
                <div className="tabular font-mono-code mt-1.5 text-[11px] text-(--c-text-muted)">
                  {selectedEntry.status === 'published' && selectedEntry.published_at
                    ? `发布于 ${formatTimestamp(selectedEntry.published_at)}`
                    : `更新于 ${formatTimestamp(selectedEntry.updated_at)}`}
                </div>
                <div className="console-markdown mt-5">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {selectedEntry.body_markdown}
                  </ReactMarkdown>
                </div>
              </article>
            </>
          ) : (
            <div className="flex min-h-[360px] flex-col items-center justify-center p-8 text-center">
              <div className="text-sm font-medium text-(--c-text-secondary)">暂无更新日志</div>
              <p className="mt-1 text-xs text-(--c-text-muted)">
                发布后将在此展示版本详情与客户端渲染效果。
              </p>
              <button
                type="button"
                onClick={openCreateDrawer}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-(--c-border-strong) bg-(--c-surface) px-3 py-1.5 text-xs font-medium text-(--c-text) transition-colors hover:bg-(--c-hover)"
              >
                <PlusIcon className="size-3.5" />
                <span>新建更新日志</span>
              </button>
            </div>
          )}
        </Card>
      </div>

      {/* Create / Edit Slide-over Drawer */}
      {drawerOpen ? (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={form.id ? `编辑 v${form.version}` : '新建更新日志'}
        >
          <div className="fixed inset-0 bg-black/30 backdrop-blur-[1px]" onClick={closeDrawer} />
          <form
            onSubmit={handleSubmit}
            className="relative z-10 flex h-full w-full max-w-[600px] flex-col border-l border-(--c-border) bg-(--c-surface) shadow-2xl"
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between gap-3 border-b border-(--c-border) px-5 py-3.5">
              <h2 className="text-sm font-semibold tracking-[-0.01em] text-(--c-text)">
                {form.id ? `编辑 v${form.version}` : '新建更新日志'}
              </h2>
              <div className="flex items-center gap-2">
                <SegmentedControl
                  value={editorMode}
                  options={EDITOR_MODE_OPTIONS}
                  onChange={setEditorMode}
                />
                <button
                  type="button"
                  onClick={closeDrawer}
                  disabled={saveMutation.isPending}
                  aria-label="关闭"
                  className="rounded-lg p-1.5 text-(--c-text-muted) transition-colors hover:bg-(--c-hover) hover:text-(--c-text) disabled:opacity-40"
                >
                  <CloseIcon className="size-4" />
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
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
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, body_markdown: e.target.value }))
                    }
                    rows={16}
                    placeholder={'### 新增\n- 支持消息引用回复\n\n### 修复\n- 优化宽屏气泡排版'}
                    className="font-mono-code mt-1.5 w-full resize-y rounded-lg border border-(--c-border-strong) bg-(--c-bg) p-3 text-xs leading-relaxed text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
                  />
                ) : (
                  <div className="mt-1.5 min-h-[300px] rounded-lg border border-(--c-border) bg-(--c-bg)/60 p-4">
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

              {formError ? (
                <div
                  role="alert"
                  className="rounded-lg bg-(--c-danger-soft) px-3 py-2 text-xs text-(--c-danger)"
                >
                  {formError}
                </div>
              ) : null}
            </div>

            {/* Drawer Footer */}
            <div className="flex items-center justify-end gap-2.5 border-t border-(--c-border) px-5 py-3.5">
              <button
                type="button"
                onClick={closeDrawer}
                disabled={saveMutation.isPending}
                className="rounded-lg border border-(--c-border) px-3.5 py-1.5 text-xs font-medium text-(--c-text-secondary) transition-colors hover:bg-(--c-hover) disabled:opacity-40"
              >
                取消
              </button>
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
        </div>
      ) : null}
    </div>
  );
}
