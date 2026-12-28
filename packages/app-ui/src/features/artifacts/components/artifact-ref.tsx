import type { ArtifactSummaryDto } from "@silverhand/shared";
import { CheckIcon, ClockIcon, LayersIcon } from "@/icons";
import { useArtifactByNumber } from "@/features/artifacts/hooks/use-artifacts";
import { useArtifactRefContext } from "@/features/artifacts/components/artifact-ref-context";
import { HoverPopover } from "@/features/messages/components/hover-popover";
import { absoluteTime, RelativeTime } from "@/features/messages/components/relative-time";
import { t } from "@/lib/i18n";

export function ArtifactRefStaticChip({
  artifactNumber,
  title,
}: {
  artifactNumber: number;
  title?: string;
}): JSX.Element {
  if (!title) {
    return <>#artifact:{artifactNumber}</>;
  }
  return (
    <span
      title={title}
      data-artifact-ref={String(artifactNumber)}
      data-artifact-ref-state="resolved"
    >
      <LayersIcon data-artifact-ref-icon className="size-[0.9em] shrink-0" aria-hidden />
      <span data-artifact-ref-label>{title}</span>
    </span>
  );
}

/**
 * Inline `#artifact:<n>` reference chip inside messages, mirroring `TaskRef`.
 * Unresolved / loading references stay plain `#artifact:<n>` prose; resolved
 * references paint as quiet theme-derived chips with a metadata hover card.
 */
export function ArtifactRef({ artifactNumber }: { artifactNumber: number }): JSX.Element {
  const ctx = useArtifactRefContext();
  const { data } = useArtifactByNumber(ctx?.conversationId, artifactNumber);
  const inertLabel = `#artifact:${artifactNumber}`;

  if (!ctx || !data) {
    return <>{inertLabel}</>;
  }

  const onOpenArtifact = ctx.onOpenArtifact;

  const chipContent = (
    <>
      <LayersIcon data-artifact-ref-icon className="size-[0.9em] shrink-0" aria-hidden />
      <span data-artifact-ref-label>{data.title}</span>
    </>
  );

  const trigger = onOpenArtifact ? (
    <span
      role="button"
      tabIndex={0}
      className="cursor-pointer focus-outline"
      aria-label={data.title}
      data-artifact-ref={String(artifactNumber)}
      data-artifact-ref-state="resolved"
      data-artifact-ref-status={data.status}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenArtifact({ id: data.id, title: data.title });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        onOpenArtifact({ id: data.id, title: data.title });
      }}
    >
      {chipContent}
    </span>
  ) : (
    <span
      aria-label={data.title}
      data-artifact-ref={String(artifactNumber)}
      data-artifact-ref-state="resolved-no-handler"
      data-artifact-ref-status={data.status}
    >
      {chipContent}
    </span>
  );

  return (
    <HoverPopover
      trigger={trigger}
      content={<ArtifactPopoverBody artifact={data} />}
      isContentReady={true}
    />
  );
}

function ArtifactPopoverBody({ artifact }: { artifact: ArtifactSummaryDto }): JSX.Element {
  return (
    <div className="space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <p className="wrap-break-word text-xs font-medium text-text-primary">{artifact.title}</p>
        {artifact.status === "settled" ? (
          <span
            data-panel-pill
            className="inline-flex shrink-0 items-center gap-0.5 bg-success-soft px-1.5 py-0.5 text-(length:--text-badge) font-medium text-success"
          >
            <CheckIcon className="size-2.5" aria-hidden />
            {t("conversationShell.artifactSettled")}
          </span>
        ) : null}
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-(length:--text-meta) text-text-muted">
        <span className="shrink-0 text-text-secondary">{artifact.creator.name}</span>
        <span
          className="inline-flex shrink-0 items-center gap-1"
          title={absoluteTime(artifact.updated_at)}
        >
          <ClockIcon className="size-3 shrink-0" aria-hidden />
          <RelativeTime epochMs={artifact.updated_at} />
        </span>
      </p>
    </div>
  );
}
