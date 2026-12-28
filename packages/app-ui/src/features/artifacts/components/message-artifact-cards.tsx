import { useMemo } from "react";
import type { AgentDto, UserDto } from "@silverhand/shared";
import { CheckIcon, ClockIcon, LayersIcon } from "@/icons";
import { AVATAR_PX } from "@/components/avatar-scale";
import { useArtifactByNumber } from "@/features/artifacts/hooks/use-artifacts";
import { useArtifactRefContext } from "@/features/artifacts/components/artifact-ref-context";
import { extractArtifactNumbers } from "@/features/artifacts/model/extract-artifact-refs";
import { AuthorAvatarView } from "@/features/messages/components/author-avatar-view";
import type { AuthorAvatar } from "@/features/messages/model/author-presentation";
import { absoluteTime, RelativeTime } from "@/features/messages/components/relative-time";
import { t } from "@/lib/i18n";

const CARD_BASE_CLASS =
  "group flex min-w-0 max-w-[min(300px,100%)] items-center gap-2.5 rounded-(--control-radius) border-[length:var(--control-border-width)] border-border bg-bg-floating px-2.5 py-2 text-left transition-colors focus-outline";

export interface MessageArtifactCardsProps {
  content: string;
  agentsById?: ReadonlyMap<string, AgentDto>;
  humansById?: ReadonlyMap<string, UserDto>;
  agentAvatarUrls?: ReadonlyMap<string, string | null>;
  humanAvatarUrls?: ReadonlyMap<string, string | null>;
  viewer?: UserDto;
  viewerAvatarObjectUrl?: string | null;
}

/**
 * Renders compact clickable Artifact cards beneath a message whenever the
 * message body references one or more `#artifact:<n>` deliverables. Reads the
 * same `ArtifactRefContext` and `useArtifactByNumber` cache as inline chips,
 * so there are zero extra requests and unresolved numbers render nothing.
 */
export function MessageArtifactCards({
  content,
  agentsById,
  humansById,
  agentAvatarUrls,
  humanAvatarUrls,
  viewer,
  viewerAvatarObjectUrl,
}: MessageArtifactCardsProps): JSX.Element | null {
  const ctx = useArtifactRefContext();
  const numbers = useMemo(() => extractArtifactNumbers(content), [content]);

  if (!ctx || numbers.length === 0) {
    return null;
  }

  return (
    <div data-artifact-card-list className="mt-2 flex flex-wrap items-stretch gap-2 empty:hidden">
      {numbers.map((num) => (
        <MessageArtifactCard
          key={num}
          conversationId={ctx.conversationId}
          artifactNumber={num}
          onOpenArtifact={ctx.onOpenArtifact}
          agentsById={agentsById}
          humansById={humansById}
          agentAvatarUrls={agentAvatarUrls}
          humanAvatarUrls={humanAvatarUrls}
          viewer={viewer}
          viewerAvatarObjectUrl={viewerAvatarObjectUrl}
        />
      ))}
    </div>
  );
}

function MessageArtifactCard({
  conversationId,
  artifactNumber,
  onOpenArtifact,
  agentsById,
  humansById,
  agentAvatarUrls,
  humanAvatarUrls,
  viewer,
  viewerAvatarObjectUrl,
}: {
  conversationId: string;
  artifactNumber: number;
  onOpenArtifact?: (artifact: { id: string; title: string }) => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  humansById?: ReadonlyMap<string, UserDto>;
  agentAvatarUrls?: ReadonlyMap<string, string | null>;
  humanAvatarUrls?: ReadonlyMap<string, string | null>;
  viewer?: UserDto;
  viewerAvatarObjectUrl?: string | null;
}): JSX.Element | null {
  const { data } = useArtifactByNumber(conversationId, artifactNumber);
  if (!data) {
    return null;
  }

  const hasUnread = Boolean(data.has_unread);
  const mentionCount = data.unread_mention_count ?? 0;
  const agent = data.creator.kind === "agent" ? agentsById?.get(data.creator.id) : undefined;
  const human = data.creator.kind === "user" ? humansById?.get(data.creator.id) : undefined;
  const creatorName =
    data.creator.kind === "agent"
      ? agent?.display_name || agent?.name || data.creator.name
      : human?.display_name || human?.name || data.creator.name;
  const creatorAvatar: AuthorAvatar =
    data.creator.kind === "agent"
      ? agent
        ? { variant: "agent", id: data.creator.id, runtime: agent.runtime }
        : { variant: "neutral-agent" }
      : { variant: "user", id: data.creator.id };
  const creatorAvatarOverride =
    data.creator.kind === "user" && viewer?.id === data.creator.id
      ? viewerAvatarObjectUrl
      : undefined;

  const body = (
    <>
      <span className="relative flex size-8 shrink-0 items-center justify-center rounded-(--chip-radius) bg-bg-elevated text-text-primary">
        <LayersIcon className="size-4" aria-hidden />
        {hasUnread ? (
          <span
            aria-hidden
            className="pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-(--unread) ring-2 ring-bg-floating"
          />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-xs font-medium text-text-primary">
            {data.title}
          </span>
          {hasUnread && mentionCount > 0 ? (
            <span
              data-attention-badge="mention"
              className="inline-flex shrink-0 items-center rounded-(--control-radius) px-1.5 py-0.5 text-(length:--text-badge) font-semibold leading-none tabular-nums"
            >
              @{mentionCount > 99 ? "99+" : mentionCount}
            </span>
          ) : null}
          {hasUnread && data.has_new_version ? (
            <span
              data-attention-badge="version"
              className="inline-flex shrink-0 items-center rounded-(--control-radius) px-1.5 py-0.5 font-mono text-(length:--text-badge) font-semibold leading-none tabular-nums"
            >
              v{data.current_version}
            </span>
          ) : null}
          {data.status === "settled" ? (
            <span
              className="inline-flex shrink-0 items-center text-success"
              title={t("conversationShell.artifactSettled")}
            >
              <CheckIcon className="size-3" aria-hidden />
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-(length:--text-meta) text-text-muted">
          <span className="flex min-w-0 items-center gap-1 text-text-secondary">
            <AuthorAvatarView
              avatar={creatorAvatar}
              size={AVATAR_PX.chip}
              label={creatorName}
              agentAvatarUrls={agentAvatarUrls}
              humanAvatarUrls={humanAvatarUrls}
              objectUrlOverride={creatorAvatarOverride}
            />
            <span className="truncate">{creatorName}</span>
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-1"
            title={absoluteTime(data.updated_at)}
          >
            <ClockIcon className="size-3 shrink-0" aria-hidden />
            <RelativeTime epochMs={data.updated_at} />
          </span>
        </span>
      </span>
    </>
  );

  if (!onOpenArtifact) {
    return (
      <div className={CARD_BASE_CLASS} title={data.title}>
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onOpenArtifact({ id: data.id, title: data.title });
      }}
      title={data.title}
      className={`${CARD_BASE_CLASS} cursor-pointer hover:border-text-primary`}
    >
      {body}
    </button>
  );
}
