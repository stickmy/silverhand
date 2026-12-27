import { paneChrome } from "@/components/layout/pane-chrome";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { CollectionItemCard } from "@/components/layout/collection-item-card";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { EmptyState } from "@/components/ui/empty-state";
import { CheckIcon, ClockIcon, LayersIcon } from "@/icons";
import { useConversationArtifacts } from "@/features/artifacts/hooks/use-artifacts";
import { absoluteTime, RelativeTime } from "@/features/messages/components/relative-time";
import { t } from "@/lib/i18n";

/**
 * Right-pane index of every artifact in one conversation, mirroring
 * `ChannelThreadsPanel` and `ChannelAttachmentsPanel`.
 */
export function ChannelArtifactsPanel({
  channelId,
  parentTitle,
  onClose,
  onOpenArtifact,
}: {
  channelId: string;
  parentTitle?: string | null;
  onClose: () => void;
  onOpenArtifact: (artifact: { id: string; title: string }) => void;
}): JSX.Element {
  return (
    <aside
      data-panel="side"
      data-pane="artifacts-list"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={paneChrome}
    >
      <SidePanelHeader
        onClose={onClose}
        nativeIdentity={{ kind: "glyph", icon: iconMarkup(LayersIcon) }}
        nativeFloating={false}
        nativeBar={{
          title: t("conversationShell.artifacts"),
          subtitle: parentTitle ? `#${parentTitle}` : undefined,
          titleAction: null,
          actions: [],
          tabs: null,
          addTabs: null,
        }}
      >
        <SidePanelHeaderTitle
          icon={<LayersIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />}
          title={t("conversationShell.artifacts")}
        />
      </SidePanelHeader>
      <div className="flex min-h-0 flex-1 flex-col px-2.5">
        <ChannelArtifactsContent channelId={channelId} onOpenArtifact={onOpenArtifact} />
      </div>
    </aside>
  );
}

export function ChannelArtifactsContent({
  channelId,
  onOpenArtifact,
}: {
  channelId: string;
  onOpenArtifact?: (artifact: { id: string; title: string }) => void;
}): JSX.Element {
  const { data, isLoading, isError } = useConversationArtifacts(channelId);
  const items = data?.artifacts ?? [];

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-text-muted">
        {t("conversationShell.artifactLoading")}
      </div>
    );
  }

  if (isError) {
    return <EmptyState fill title={t("conversationShell.couldntLoadArtifacts")} />;
  }

  if (items.length === 0) {
    return <EmptyState fill title={t("conversationShell.noArtifactsYet")} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-(--space-group)">
      <div className="flex flex-col gap-(--space-item)">
        {items.map((item) => (
          <CollectionItemCard
            key={item.id}
            as="button"
            type="button"
            onClick={() => onOpenArtifact?.({ id: item.id, title: item.title })}
            className="group flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left focus-outline"
          >
            <span
              data-collection-card-icon
              className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) bg-bg-inset text-text-secondary"
            >
              <LayersIcon className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 truncate text-(length:--text-strong) font-medium text-text-primary">
                  {item.title}
                </span>
                {item.status === "settled" ? (
                  <span
                    data-panel-pill
                    className="inline-flex shrink-0 items-center gap-0.5 bg-success-soft px-1.5 py-0.5 text-(length:--text-badge) font-medium text-success"
                  >
                    <CheckIcon className="size-2.5" aria-hidden />
                    {t("conversationShell.artifactSettled")}
                  </span>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-(length:--text-meta) text-text-muted">
                <span className="truncate text-text-secondary">{item.creator.name}</span>
                <span
                  className="inline-flex shrink-0 items-center gap-1"
                  title={absoluteTime(item.updated_at)}
                >
                  <ClockIcon className="size-3 shrink-0" aria-hidden />
                  <RelativeTime epochMs={item.updated_at} />
                </span>
              </div>
            </div>
          </CollectionItemCard>
        ))}
      </div>
    </div>
  );
}
