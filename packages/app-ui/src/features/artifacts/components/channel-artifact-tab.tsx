import { useCallback, useMemo, useState } from "react";
import * as Select from "@radix-ui/react-select";
import type { ArtifactDetailDto } from "@silverhand/shared";
import { getPlatform } from "@/platform";
import { DocumentSkeleton } from "@/components/layout/document-skeleton";
import { RangeInput } from "@/components/ui/range-input";
import {
  FILTER_SELECT_CONTENT_CLASS,
  FILTER_SELECT_ITEM_CLASS,
} from "@/components/ui/filter-select";
import {
  AppDropdownMenu,
  AppDropdownMenuItem,
  AppDropdownMenuSeparator,
} from "@/components/menus/app-context-menu";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CollapseIcon,
  FolderIcon,
  LayersIcon,
  LockIcon,
  MoreIcon,
  UnlockIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@/icons";
import {
  useArtifactDetail,
  useArtifactFileText,
  useArtifactPreviewTicket,
  useSettleArtifact,
} from "@/features/artifacts/hooks/use-artifacts";
import { Markdown } from "@/features/messages/components/markdown";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

export type ArtifactViewMode = "preview" | "files";

const HTML_ZOOM_MIN = 0.5;
const HTML_ZOOM_MAX = 2;
const HTML_ZOOM_STEP = 1.25;
const clampZoom = (v: number): number => Math.min(HTML_ZOOM_MAX, Math.max(HTML_ZOOM_MIN, v));

export const ARTIFACT_ACTION_BUTTON_CLASS =
  "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:opacity-40";

const VERSION_SELECT_TRIGGER_CLASS =
  "inline-flex h-7 max-w-[11rem] items-center justify-between gap-1.5 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-2 font-mono text-xs text-text-primary outline-none transition-colors hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-border-focus";

export function formatArtifactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isTextReadableFile(relPath: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.startsWith("text/") ||
    ct.includes("javascript") ||
    ct.includes("json") ||
    ct.includes("xml") ||
    ct.includes("svg")
  ) {
    return true;
  }
  return /\.(md|markdown|html|htm|css|js|mjs|ts|tsx|json|txt|csv|svg|yml|yaml|toml)$/i.test(
    relPath,
  );
}

export function useArtifactViewer(artifactId: string) {
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [mode, setMode] = useState<ArtifactViewMode>("preview");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  const detailQuery = useArtifactDetail(artifactId, selectedVersion);
  const detail = detailQuery.data ?? null;
  const settleMutation = useSettleArtifact();

  const activeVersion = selectedVersion ?? detail?.current_version ?? null;
  const activeVersionMeta = useMemo(
    () => detail?.versions.find((v) => v.version === activeVersion) ?? null,
    [detail, activeVersion],
  );
  const effectiveEntryPath = activeVersionMeta?.entry_path ?? detail?.entry_path ?? null;
  const effectiveKind = activeVersionMeta?.kind ?? detail?.kind ?? "markdown";

  const isMarkdownEntry =
    effectiveKind === "markdown" ||
    Boolean(effectiveEntryPath && /\.(md|markdown)$/i.test(effectiveEntryPath));
  const isHtmlSandbox =
    effectiveKind === "html" ||
    effectiveKind === "bundle" ||
    Boolean(effectiveEntryPath && /\.(html|htm)$/i.test(effectiveEntryPath));

  const entryTextQuery = useArtifactFileText(
    artifactId,
    activeVersion,
    effectiveEntryPath,
    Boolean(detail && mode === "preview" && isMarkdownEntry),
  );

  const inspectedFileMeta = useMemo(() => {
    if (!detail) return null;
    const target = selectedFile ?? effectiveEntryPath;
    return detail.files.find((f) => f.rel_path === target) ?? detail.files[0] ?? null;
  }, [detail, selectedFile, effectiveEntryPath]);

  const inspectedFileQuery = useArtifactFileText(
    artifactId,
    activeVersion,
    inspectedFileMeta?.rel_path,
    Boolean(
      detail &&
      mode === "files" &&
      inspectedFileMeta &&
      isTextReadableFile(inspectedFileMeta.rel_path, inspectedFileMeta.content_type),
    ),
  );

  const ticketQuery = useArtifactPreviewTicket(
    artifactId,
    activeVersion,
    Boolean(detail && mode === "preview" && isHtmlSandbox),
  );

  const nativePreviewUrl = getPlatform().files.previewArtifactUrl;

  const zoomTo = useCallback((raw: number) => {
    setZoom(clampZoom(raw));
  }, []);

  const selectVersion = useCallback(
    (next: number) => {
      if (!detail) return;
      setSelectedVersion(next === detail.current_version ? null : next);
    },
    [detail],
  );

  const toggleSettle = useCallback(() => {
    if (!detail || settleMutation.isPending) return;
    settleMutation.mutate({
      artifactId: detail.id,
      status: detail.status === "settled" ? "working" : "settled",
    });
  }, [detail, settleMutation]);

  const toggleFilesView = useCallback(() => {
    setMode((prev) => (prev === "files" ? "preview" : "files"));
  }, []);

  return {
    artifactId,
    detail,
    isLoading: detailQuery.isLoading,
    isError: detailQuery.isError,
    activeVersion,
    mode,
    setMode,
    inspectedFileMeta,
    setSelectedFile,
    zoom,
    zoomTo,
    atMinZoom: zoom <= HTML_ZOOM_MIN + 1e-3,
    atMaxZoom: zoom >= HTML_ZOOM_MAX - 1e-3,
    isMarkdownEntry,
    isHtmlSandbox,
    entryTextQuery,
    inspectedFileQuery,
    ticketQuery,
    nativePreviewUrl,
    settlePending: settleMutation.isPending,
    selectVersion,
    toggleSettle,
    toggleFilesView,
  };
}

export type ArtifactViewerState = ReturnType<typeof useArtifactViewer>;

/**
 * Overflow menu for secondary and upcoming artifact actions (Files inspection,
 * Settle/Reopen, and future Download / Rename / Delete).
 */
export function ArtifactMoreMenu({
  detail,
  mode,
  settlePending,
  onToggleFiles,
  onToggleSettle,
  flat = false,
}: {
  detail: ArtifactDetailDto;
  mode: ArtifactViewMode;
  settlePending: boolean;
  onToggleFiles: () => void;
  onToggleSettle: () => void;
  flat?: boolean;
}): JSX.Element {
  const isSettled = detail.status === "settled";
  return (
    <AppDropdownMenu
      align="end"
      trigger={
        <button
          type="button"
          data-sticker
          data-sticker-size="md"
          data-sticker-tone="neutral"
          data-sticker-flat={flat ? "" : undefined}
          className={ARTIFACT_ACTION_BUTTON_CLASS}
          aria-label={t("conversationShell.moreActions")}
          title={t("conversationShell.moreActions")}
        >
          <MoreIcon className="size-3.5" aria-hidden />
        </button>
      }
    >
      <AppDropdownMenuItem
        icon={<FolderIcon className="size-3.5" aria-hidden />}
        trailing={
          mode === "files" ? <CheckIcon className="size-3.5 text-text-primary" /> : undefined
        }
        onSelect={onToggleFiles}
      >
        {t("conversationShell.artifactFilesCount", { count: detail.files.length })}
      </AppDropdownMenuItem>
      <AppDropdownMenuSeparator />
      <AppDropdownMenuItem
        icon={
          isSettled ? (
            <UnlockIcon className="size-3.5" aria-hidden />
          ) : (
            <LockIcon className="size-3.5" aria-hidden />
          )
        }
        disabled={settlePending}
        onSelect={onToggleSettle}
      >
        {isSettled ? t("conversationShell.artifactReopen") : t("conversationShell.artifactSettle")}
      </AppDropdownMenuItem>
    </AppDropdownMenu>
  );
}

function ArtifactVersionSelect({
  detail,
  activeVersion,
  onSelectVersion,
}: {
  detail: ArtifactDetailDto;
  activeVersion: number;
  onSelectVersion: (version: number) => void;
}): JSX.Element {
  return (
    <Select.Root
      value={String(activeVersion)}
      onValueChange={(val) => onSelectVersion(Number(val))}
    >
      <Select.Trigger
        aria-label={t("conversationShell.artifactVersion")}
        className={VERSION_SELECT_TRIGGER_CLASS}
      >
        <Select.Value>
          <span className="tabular-nums">v{activeVersion}</span>
        </Select.Value>
        <Select.Icon className="shrink-0 text-text-muted">
          <ChevronDownIcon className="size-3" aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          align="start"
          className={cn(FILTER_SELECT_CONTENT_CLASS, "min-w-[200px] max-w-[300px]")}
        >
          <Select.Viewport className="p-1">
            {detail.versions.map((v) => {
              const isLatest = v.version === detail.current_version;
              return (
                <Select.Item
                  key={v.version}
                  value={String(v.version)}
                  className={cn(FILTER_SELECT_ITEM_CLASS, "w-full min-w-0 overflow-hidden")}
                >
                  <Select.ItemText asChild>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                      <span className="shrink-0 font-mono tabular-nums">v{v.version}</span>
                      {v.note ? (
                        <span className="min-w-0 flex-1 truncate font-sans text-text-muted">
                          {v.note}
                        </span>
                      ) : null}
                    </span>
                  </Select.ItemText>
                  {isLatest ? (
                    <span className="shrink-0 text-(length:--text-badge) text-text-muted">
                      {t("conversationShell.artifactLatest")}
                    </span>
                  ) : null}
                  <Select.ItemIndicator className="absolute right-2 inline-flex items-center">
                    <CheckIcon className="size-3.5 text-text-primary" />
                  </Select.ItemIndicator>
                </Select.Item>
              );
            })}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

export function ArtifactControlsStrip({
  viewer,
  compact = false,
}: {
  viewer: ArtifactViewerState;
  compact?: boolean;
}): JSX.Element | null {
  const { detail, activeVersion, mode, setMode, isHtmlSandbox, nativePreviewUrl } = viewer;
  if (!detail || !activeVersion) return null;

  const showZoom = mode === "preview" && isHtmlSandbox && !nativePreviewUrl;

  return (
    <div
      data-artifact-controls
      className={cn(
        "flex shrink-0 items-center justify-between gap-(--space-item)",
        compact && "border-b border-border-subtle px-3 py-1.5",
      )}
    >
      <div className="flex min-w-0 items-center gap-(--space-item)">
        <ArtifactVersionSelect
          detail={detail}
          activeVersion={activeVersion}
          onSelectVersion={viewer.selectVersion}
        />
        {detail.status === "settled" ? (
          <span
            data-panel-pill
            className="inline-flex shrink-0 items-center gap-1 bg-success-soft px-1.5 py-0.5 text-(length:--text-meta) font-medium text-success"
          >
            <CheckIcon className="size-3" aria-hidden />
            {t("conversationShell.artifactSettled")}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-(--space-item)">
        {mode === "files" ? (
          <button
            type="button"
            onClick={() => setMode("preview")}
            className="inline-flex h-7 items-center gap-1 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-2 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
          >
            <ArrowLeftIcon className="size-3" aria-hidden />
            {t("conversationShell.artifactBackToPreview")}
          </button>
        ) : null}

        {showZoom ? (
          <div
            className="flex shrink-0 items-center gap-1"
            role="group"
            aria-label={t("conversationShell.zoom")}
          >
            <button
              type="button"
              data-sticker
              data-sticker-size="md"
              data-sticker-tone="neutral"
              data-sticker-flat
              className={ARTIFACT_ACTION_BUTTON_CLASS}
              onClick={() => viewer.zoomTo(viewer.zoom / HTML_ZOOM_STEP)}
              disabled={viewer.atMinZoom}
              aria-label={t("conversationShell.zoomOut")}
              title={t("conversationShell.zoomOut")}
            >
              <ZoomOutIcon className="size-3.5" aria-hidden />
            </button>
            {compact ? (
              <button
                type="button"
                onClick={() => viewer.zoomTo(1)}
                className="min-w-10 rounded-(--chip-radius) px-1 py-0.5 font-mono text-(length:--text-meta) tabular-nums text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
                title={t("conversationShell.zoomLevel")}
              >
                {Math.round(viewer.zoom * 100)}%
              </button>
            ) : (
              <>
                <RangeInput
                  className="w-20"
                  min={HTML_ZOOM_MIN * 100}
                  max={HTML_ZOOM_MAX * 100}
                  step="any"
                  value={viewer.zoom * 100}
                  aria-label={t("conversationShell.zoomLevel")}
                  onChange={(e) => viewer.zoomTo(Number(e.target.value) / 100)}
                />
                <button
                  type="button"
                  onClick={() => viewer.zoomTo(1)}
                  className="min-w-10 rounded-(--chip-radius) px-1 py-0.5 font-mono text-(length:--text-meta) tabular-nums text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline"
                  title={t("conversationShell.zoomLevel")}
                >
                  {Math.round(viewer.zoom * 100)}%
                </button>
              </>
            )}
            <button
              type="button"
              data-sticker
              data-sticker-size="md"
              data-sticker-tone="neutral"
              data-sticker-flat
              className={ARTIFACT_ACTION_BUTTON_CLASS}
              onClick={() => viewer.zoomTo(viewer.zoom * HTML_ZOOM_STEP)}
              disabled={viewer.atMaxZoom}
              aria-label={t("conversationShell.zoomIn")}
              title={t("conversationShell.zoomIn")}
            >
              <ZoomInIcon className="size-3.5" aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ArtifactViewerBody({
  viewer,
  compact = false,
}: {
  viewer: ArtifactViewerState;
  compact?: boolean;
}): JSX.Element {
  const {
    artifactId,
    detail,
    isLoading,
    isError,
    activeVersion,
    mode,
    isMarkdownEntry,
    isHtmlSandbox,
    entryTextQuery,
    ticketQuery,
    nativePreviewUrl,
    zoom,
    inspectedFileMeta,
    setSelectedFile,
    inspectedFileQuery,
  } = viewer;

  if (isLoading) {
    return <DocumentSkeleton label={t("conversationShell.artifactLoading")} />;
  }

  if (isError || !detail || !activeVersion) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-text-muted">
        {t("conversationShell.artifactNotFound")}
      </div>
    );
  }

  if (mode === "preview" && isMarkdownEntry) {
    return (
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          compact ? "px-4 py-3" : "px-(--space-section) py-(--space-surface)",
        )}
      >
        <div className={cn(!compact && "mx-auto max-w-3xl")}>
          {entryTextQuery.isLoading ? (
            <DocumentSkeleton label={t("conversationShell.artifactLoading")} />
          ) : entryTextQuery.isError ? (
            <div className="py-6 text-center text-xs text-text-muted">
              {t("conversationShell.artifactDocumentError")}
            </div>
          ) : (
            <Markdown content={entryTextQuery.data ?? ""} renderBudget="unbounded" />
          )}
        </div>
      </div>
    );
  }

  if (mode === "preview" && isHtmlSandbox) {
    if (ticketQuery.isLoading) {
      return <DocumentSkeleton label={t("conversationShell.artifactPreparingSandbox")} />;
    }
    if (ticketQuery.isError || !ticketQuery.data) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-text-muted">
          {t("conversationShell.artifactSandboxError")}
        </div>
      );
    }
    if (nativePreviewUrl) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-(--space-group) p-(--space-section) text-center">
          <div className="flex size-10 items-center justify-center rounded-(--control-radius) bg-bg-inset text-text-secondary">
            <LayersIcon className="size-5" aria-hidden />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-medium text-text-primary">{detail.title}</div>
            <div className="font-mono text-xs text-text-muted tabular-nums">
              v{activeVersion} ·{" "}
              {t("conversationShell.artifactFileCount", { count: detail.files.length })}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void nativePreviewUrl({
                url: ticketQuery.data.resolvedUrl,
                title: `${detail.title} (v${activeVersion})`,
                closeLabel: t("common.close"),
              });
            }}
            className="rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-3.5 py-1.5 text-xs font-medium text-text-primary transition-colors hover:bg-bg-hover focus-outline"
          >
            {t("conversationShell.artifactOpenInteractive")}
          </button>
        </div>
      );
    }
    return (
      <div className="min-h-0 flex-1 overflow-hidden bg-(--pane-bg)">
        <iframe
          key={`${artifactId}:${activeVersion}:${ticketQuery.data.ticket}`}
          title={`${detail.title} v${activeVersion}`}
          src={ticketQuery.data.resolvedUrl}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          className="border-0 bg-white"
          style={{
            width: `${100 / zoom}%`,
            height: `${100 / zoom}%`,
            transform: zoom === 1 ? undefined : `scale(${zoom})`,
            transformOrigin: "top left",
          }}
        />
      </div>
    );
  }

  /* Files view (entered via the More menu, or fallback for non-MD/non-HTML files) */
  return (
    <div className={cn("flex min-h-0 flex-1", compact ? "flex-col" : "flex-row")}>
      <div
        className={cn(
          "shrink-0 overflow-y-auto p-2",
          compact ? "max-h-44 border-b border-border-subtle" : "w-56 border-r border-border-subtle",
        )}
      >
        <div className="flex flex-col gap-0.5">
          {detail.files.map((file) => {
            const active = inspectedFileMeta?.rel_path === file.rel_path;
            return (
              <button
                key={file.rel_path}
                type="button"
                onClick={() => setSelectedFile(file.rel_path)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-(--chip-radius) px-2 py-1.5 text-left text-xs transition-colors focus-outline",
                  active
                    ? "bg-bg-selected font-medium text-text-selected"
                    : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                )}
              >
                <span className="truncate font-mono">{file.rel_path}</span>
                <span className="shrink-0 font-mono text-(length:--text-badge) tabular-nums text-text-muted">
                  {formatArtifactBytes(file.size)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-bg-island p-(--space-surface)">
        {!inspectedFileMeta ? null : isTextReadableFile(
            inspectedFileMeta.rel_path,
            inspectedFileMeta.content_type,
          ) ? (
          inspectedFileQuery.isLoading ? (
            <div className="text-xs text-text-muted">
              {t("conversationShell.artifactLoadingFile")}
            </div>
          ) : (
            <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs leading-relaxed text-text-island">
              {inspectedFileQuery.data ?? ""}
            </pre>
          )
        ) : (
          <div className="text-xs text-text-muted">
            {t("conversationShell.artifactBinaryFile", {
              type: inspectedFileMeta.content_type,
              size: formatArtifactBytes(inspectedFileMeta.size),
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChannelArtifactTab({
  artifactId,
  onCollapse,
}: {
  artifactId: string;
  /** Moves this artifact to the right side panel beside the conversation. */
  onCollapse?: () => void;
}): JSX.Element {
  const viewer = useArtifactViewer(artifactId);
  const { detail } = viewer;

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--pane-bg)">
      {detail ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-(--space-item) border-b border-border-subtle px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <LayersIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />
            <span className="shrink-0 font-mono text-xs tabular-nums text-text-muted">
              #{detail.artifact_number}
            </span>
            <h2 className="truncate text-sm font-medium text-text-primary" title={detail.title}>
              {detail.title}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-(--space-item)">
            <ArtifactControlsStrip viewer={viewer} />
            {onCollapse ? (
              <button
                type="button"
                onClick={onCollapse}
                data-sticker
                data-sticker-size="md"
                data-sticker-tone="neutral"
                data-sticker-flat
                className={ARTIFACT_ACTION_BUTTON_CLASS}
                aria-label={t("conversationShell.openInSidePanel")}
                title={t("conversationShell.openInSidePanel")}
              >
                <CollapseIcon className="size-3.5" aria-hidden />
              </button>
            ) : null}
            <ArtifactMoreMenu
              detail={detail}
              mode={viewer.mode}
              settlePending={viewer.settlePending}
              onToggleFiles={viewer.toggleFilesView}
              onToggleSettle={viewer.toggleSettle}
              flat
            />
          </div>
        </div>
      ) : null}

      <ArtifactViewerBody viewer={viewer} />
    </div>
  );
}
