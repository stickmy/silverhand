import type {
  MessageStreamPalette,
  StreamAttachmentItem,
  StreamLinkedTask,
  StreamLocatorRef,
  StreamMessageData,
  StreamMessageOptions,
  StreamMessageRefs,
  StreamReactionItem,
  StreamRowSnapshot,
  StreamSystemRowData,
  StreamTaskEventLine,
  StreamThreadReplyPreviewLine,
  StreamThreadSummary,
} from "@silverhand/client";
import {
  apiPaths,
  attachmentMediaKind,
  isTaskAssignmentEvent,
  parseLocator,
  parseReference,
  readConversationMemberChangeMetadata,
  readMessageAnswerMetadata,
  readMessageAnswerWithdrawnMetadata,
  readRenameMetadata,
  readSessionClearedMetadata,
  readTaskSystemMetadata,
  readTaskSystemMetadataPartial,
  resolveSubtype,
  type AgentDto,
  type DirectPairListItem,
  type Locator,
  type MessageDto,
  type ReplyBadgeSummary,
  type StreamUnreadDto,
  type TaskStatus,
  type ThreadReplyPreviewRow,
  type UserDto,
} from "@silverhand/shared";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import type { CachedMessage } from "@/features/channels/pending-message";
import { isPendingMessage } from "@/features/channels/pending-message";
import { formatQuotedPreviewText } from "@/features/messages/quote-reply-to-composer";
import {
  resolveLocatorTarget,
  resolveLocatorWorkspaceId,
  type LocatorChannelRow,
  type LocatorTarget,
  type LocatorWorkspaceRow,
} from "@/features/conversations/locator-target";
import { classifyRowAuthor, presentAuthor } from "@/features/messages/model/author-presentation";
import { foldTaskRuns } from "@/features/messages/model/fold-task-runs";
import type { StreamItem } from "@/features/messages/model/group-messages";
import type { ChannelReference } from "@/features/messages/components/channel-ref";
import type { WorkspaceChannelReference } from "@/features/messages/components/conversation-ref";
import type { StaticTaskRefSummary } from "@/features/messages/components/task-ref";
import { visibleThreadReplyRows } from "@/features/messages/components/thread-reply-preview";
import {
  formatUserDisplayName,
  isCurrentUserId,
  type UserNameResolver,
} from "@/features/session/current-user";
import { t } from "@/lib/i18n";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import { readColorToken } from "@/lib/color-token";

dayjs.extend(relativeTime);

export type ResolvedTaskRef = StaticTaskRefSummary & { id?: string };

export interface ResolvedArtifactRef {
  id: string;
  artifact_number: number;
  title: string;
  status: string;
}

export interface ResolvedStreamLocator {
  readonly target: LocatorTarget;
  readonly ref: StreamLocatorRef;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const BLOCKQUOTE_PREFIX_RE = /^(?: {0,3}> ?)+/;
const LIST_MARKER_RE = /^( {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+)/;
// Matches `#task:N` (any positive int) or bare `#11+` (matching `remark-refs.ts`
// and `SilverhandRefScanner.swift`), rejecting trailing word chars like `#123abc`.
const PROSE_TASK_REF_RE = /(?:#task:([1-9]\d*)(?!\w)|#((?:1[1-9]|[2-9]\d|[1-9]\d{2,}))(?!\w))/g;
const PROSE_ARTIFACT_REF_RE = /#artifact:([1-9]\d*)(?!\w)/g;

function countLeadingSpaces(text: string): number {
  let count = 0;
  while (count < text.length && text[count] === " ") {
    count += 1;
  }
  return count;
}

/** Strips fenced code blocks and CommonMark inline code spans so ref scanners
 *  and query collectors ignore tokens inside code (e.g. CSS `#333` / `#123456`). */
export function stripMarkdownCode(markdown: string): string {
  if (!markdown.includes("`") && !markdown.includes("~")) {
    return markdown;
  }

  const lines = markdown.split("\n");
  const proseLines: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let fenceInQuote = false;
  let fenceBaseIndent = 0;
  let activeListIndent = 0;

  for (const line of lines) {
    const hasQuote = /^ {0,3}>/.test(line);
    const afterQuote = hasQuote ? line.replace(BLOCKQUOTE_PREFIX_RE, "") : line;

    if (fenceChar !== null) {
      if (fenceInQuote && !hasQuote) {
        fenceChar = null;
        fenceLen = 0;
        fenceInQuote = false;
        fenceBaseIndent = 0;
      } else {
        const leading = countLeadingSpaces(afterQuote);
        if (leading <= fenceBaseIndent + 3) {
          const trimmed = afterQuote.slice(leading);
          let count = 0;
          while (count < trimmed.length && trimmed[count] === fenceChar) {
            count += 1;
          }
          if (count >= fenceLen && trimmed.slice(count).trim().length === 0) {
            fenceChar = null;
            fenceLen = 0;
            fenceInQuote = false;
            fenceBaseIndent = 0;
          }
        }
        proseLines.push("");
        continue;
      }
    }

    let candidate = afterQuote;
    const listMatch = LIST_MARKER_RE.exec(afterQuote);
    if (listMatch) {
      activeListIndent = listMatch[1]!.length;
      candidate = afterQuote.slice(activeListIndent);
    } else if (afterQuote.trim().length === 0) {
      candidate = "";
    } else if (activeListIndent > 0 && countLeadingSpaces(afterQuote) >= activeListIndent) {
      candidate = afterQuote.slice(activeListIndent);
    } else {
      activeListIndent = 0;
    }

    const open = FENCE_OPEN_RE.exec(candidate);
    if (open) {
      const marker = open[1]!;
      const ch = marker[0] as "`" | "~";
      const rest = candidate.slice(open[0].length);
      // Backtick info strings cannot contain backticks (CommonMark §4.5).
      if (ch === "~" || !rest.includes("`")) {
        fenceChar = ch;
        fenceLen = marker.length;
        fenceInQuote = hasQuote;
        fenceBaseIndent = activeListIndent;
        proseLines.push("");
        continue;
      }
    }

    proseLines.push(stripInlineCodeSpans(line));
  }

  return proseLines.join("\n");
}

function stripInlineCodeSpans(text: string): string {
  if (!text.includes("`")) {
    return text;
  }

  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      out += text[i];
      i += 1;
      continue;
    }

    let ticks = 0;
    while (i + ticks < text.length && text[i + ticks] === "`") {
      ticks += 1;
    }

    // Find matching closing backtick run of exact length `ticks`.
    let j = i + ticks;
    let closedAt = -1;
    while (j < text.length) {
      if (text[j] !== "`") {
        j += 1;
        continue;
      }
      let run = 0;
      while (j + run < text.length && text[j + run] === "`") {
        run += 1;
      }
      if (run === ticks) {
        closedAt = j + run;
        break;
      }
      j += run;
    }

    if (closedAt !== -1) {
      out += " ";
      i = closedAt;
    } else {
      out += text.slice(i, i + ticks);
      i += ticks;
    }
  }

  return out;
}

function extractTaskNumbersFromProse(prose: string): number[] {
  if (!prose.includes("#")) {
    return [];
  }

  const out: number[] = [];
  let lastRefEnd = -1;
  PROSE_TASK_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PROSE_TASK_REF_RE.exec(prose)) !== null) {
    const idx = m.index;
    if (idx > 0) {
      const prev = prose[idx - 1]!;
      if (prev === "/") {
        if (lastRefEnd !== idx - 1) {
          continue;
        }
      } else if (/\w/.test(prev)) {
        continue;
      }
    }
    const raw = m[1] ?? m[2];
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) {
      out.push(n);
    }
    lastRefEnd = idx + m[0].length;
  }
  return out;
}

function extractArtifactNumbersFromProse(prose: string): number[] {
  if (!prose.includes("#artifact:")) {
    return [];
  }

  const out: number[] = [];
  let lastRefEnd = -1;
  PROSE_ARTIFACT_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PROSE_ARTIFACT_REF_RE.exec(prose)) !== null) {
    const idx = m.index;
    if (idx > 0) {
      const prev = prose[idx - 1]!;
      if (prev === "/") {
        if (lastRefEnd !== idx - 1) {
          continue;
        }
      } else if (/\w/.test(prev)) {
        continue;
      }
    }
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0) {
      out.push(n);
    }
    lastRefEnd = idx + m[0].length;
  }
  return out;
}

/** Human-readable chip label for a parsed container locator, aligned with
 *  `LocatorRef` segments on Web. */
export function formatLocatorLabel(locator: Locator): string {
  if (locator.kind === "workspace") {
    return locator.workspace.name;
  }
  const threadSuffix = locator.threadRootId !== null ? ` / ${t("messages.thread")}` : "";
  if (locator.kind === "channel") {
    return `${locator.workspace.name} / #${locator.channel.title}${threadSuffix}`;
  }
  return `@${locator.endpoints[0]} & ${locator.endpoints[1]}${threadSuffix}`;
}

function collapsibleSystemMarkdown(
  message: Pick<CachedMessage, "from_kind" | "metadata" | "content">,
): string | null {
  if (message.from_kind !== "system") {
    return null;
  }
  const meta = (message.metadata ?? null) as Record<string, unknown> | null;
  const rawSubtype = meta && typeof meta.subtype === "string" ? meta.subtype : null;
  const resolution = resolveSubtype(rawSubtype);
  if (resolution.kind !== "current") {
    return null;
  }
  const sub = resolution.subtype;
  if (sub === "onboarding" || sub === "channel_context") {
    return message.content;
  }
  if (sub === "child_context") {
    if (meta && typeof meta.summary === "string" && meta.summary.trim().length > 0) {
      return meta.summary;
    }
    return message.content;
  }
  if (sub === "thread_anchor") {
    if (meta && typeof meta.quoted_content === "string" && meta.quoted_content.trim().length > 0) {
      return meta.quoted_content;
    }
    return message.content;
  }
  if (sub === "mention_cc") {
    if (
      meta &&
      typeof meta.source_message_content === "string" &&
      meta.source_message_content.trim().length > 0
    ) {
      return meta.source_message_content;
    }
    return message.content;
  }
  return null;
}

const locatorCache = new WeakMap<CachedMessage, Map<string, Locator>>();

function messageLocators(msg: CachedMessage) {
  const cached = locatorCache.get(msg);
  if (cached) {
    return cached;
  }
  const locators = new Map<string, Locator>();
  locatorCache.set(msg, locators);
  const source = msg.from_kind === "system" ? collapsibleSystemMarkdown(msg) : msg.content;
  if (!source || !source.includes("silverhand://")) {
    return locators;
  }
  const prose = stripMarkdownCode(source);
  for (const m of prose.matchAll(/<silverhand:\/\/([^<>\s]+)>/g)) {
    const href = `silverhand://${m[1]!}`;
    if (locators.has(href) || parseReference(href)) {
      continue;
    }
    const parsed = parseLocator(href);
    if (parsed) {
      locators.set(href, parsed);
    }
  }
  return locators;
}

/** Collects distinct valid `<silverhand://...>` container locators from message prose. */
export function collectReferencedLocators(
  leadingMessage: CachedMessage | null | undefined,
  items: readonly StreamItem[],
): Map<string, Locator> {
  const locators = new Map<string, Locator>();

  const scanMessage = (msg: CachedMessage) => {
    for (const [href, locator] of messageLocators(msg)) {
      locators.set(href, locator);
    }
  };

  if (leadingMessage) {
    scanMessage(leadingMessage);
  }
  for (const item of items) {
    if (item.kind === "message") {
      scanMessage(item.message);
    }
  }

  return locators;
}

/** Resolves container locators against viewer caches using Web's canonical
 *  fail-closed rules (`resolveLocatorTarget`). Unresolvable locators are omitted
 *  so native renders them as inert plain text. */
export function resolveStreamLocators(
  locators: ReadonlyMap<string, Locator>,
  facts: {
    readonly workspaces: readonly LocatorWorkspaceRow[];
    readonly channelsByWorkspaceId: ReadonlyMap<string, readonly LocatorChannelRow[]>;
    readonly viewerHandle: string | null;
    readonly pairs: readonly DirectPairListItem[];
  },
): Map<string, ResolvedStreamLocator> {
  const resolved = new Map<string, ResolvedStreamLocator>();
  for (const [href, locator] of locators) {
    const workspaceId = resolveLocatorWorkspaceId(locator, facts.workspaces);
    const channels = workspaceId ? (facts.channelsByWorkspaceId.get(workspaceId) ?? []) : [];
    const target = resolveLocatorTarget(locator, {
      workspaceId,
      channels,
      viewerHandle: facts.viewerHandle,
      pairs: facts.pairs,
    });
    if (!target) {
      continue;
    }
    const dimmed = target.kind === "channel" && target.closed;
    resolved.set(href, {
      target,
      ref: {
        kind: locator.kind,
        label: formatLocatorLabel(locator),
        clickable: true,
        ...(dimmed ? { dimmed: true } : {}),
      },
    });
  }
  return resolved;
}

const STATUS_COLORS: Record<TaskStatus, string> = {
  todo: "#a1a1aa",
  in_progress: "#2563eb",
  in_review: "#d97706",
  done: "#16a34a",
  closed: "#71717a",
};

export function taskStatusHex(status: string): string {
  return STATUS_COLORS[status as TaskStatus] ?? "#71717a";
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function classifyAttachmentKind(
  mimeType: string | null | undefined,
  filename: string,
): "image" | "audio" | "video" | "html" | "file" {
  const media = attachmentMediaKind(mimeType ?? "", filename);
  if (media) {
    return media;
  }
  const mime = (mimeType ?? "").toLowerCase();
  const lower = filename.toLowerCase();
  if (mime === "text/html" || lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "html";
  }
  return "file";
}

/** Extracts only the entities actually referenced inside `content` so per-message
 *  lookup maps stay tiny over the bridge. */
export function buildMessageRefs(
  content: string,
  deps: {
    agentsByName: Map<string, AgentDto>;
    humansByName: Map<string, UserDto>;
    channelsByName: Map<string, ChannelReference | null>;
    conversationRefsById?: Map<string, WorkspaceChannelReference>;
    taskRefsByNumber?: Map<number, ResolvedTaskRef>;
    artifactRefsByNumber?: Map<number, ResolvedArtifactRef>;
    locatorsByHref?: ReadonlyMap<string, StreamLocatorRef>;
  },
): StreamMessageRefs {
  const refs: StreamMessageRefs = {};

  if (!content.includes("@") && !content.includes("#") && !content.includes("silverhand://")) {
    return refs;
  }

  const prose = stripMarkdownCode(content);
  const mentions: NonNullable<StreamMessageRefs["mentions"]> = {};
  const channels: NonNullable<StreamMessageRefs["channels"]> = {};
  const conversations: NonNullable<StreamMessageRefs["conversations"]> = {};
  const tasks: NonNullable<StreamMessageRefs["tasks"]> = {};
  const artifacts: NonNullable<StreamMessageRefs["artifacts"]> = {};
  const locators: NonNullable<StreamMessageRefs["locators"]> = {};

  // Scan candidate `@handle`, `#channel`, `#conv:id`, `#task:N`, `#N`, and `<silverhand://...>`
  for (const m of prose.matchAll(/@([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
    const handle = m[1]!;
    if (mentions[handle]) {
      continue;
    }
    const agent = deps.agentsByName.get(handle);
    if (agent) {
      mentions[handle] = { kind: "agent", id: agent.id, label: agent.display_name || agent.name };
      continue;
    }
    const human = deps.humansByName.get(handle);
    if (human) {
      mentions[handle] = { kind: "human", id: human.id, label: human.display_name || human.name };
    }
  }

  for (const m of prose.matchAll(/<silverhand:\/\/([^<>\s]+)>/g)) {
    const href = `silverhand://${m[1]!}`;
    const canonical = parseReference(href);
    if (canonical) {
      if (!mentions[canonical.handle]) {
        const agent = deps.agentsByName.get(canonical.handle);
        if (agent) {
          mentions[canonical.handle] = {
            kind: "agent",
            id: agent.id,
            label: agent.display_name || agent.name,
          };
        } else {
          const human = deps.humansByName.get(canonical.handle);
          if (human) {
            mentions[canonical.handle] = {
              kind: "human",
              id: human.id,
              label: human.display_name || human.name,
            };
          }
        }
      }
      continue;
    }
    const resolvedLocator = deps.locatorsByHref?.get(href);
    if (resolvedLocator) {
      locators[href] = resolvedLocator;
    }
  }

  for (const m of prose.matchAll(/#conv:([A-Za-z0-9_-]{16})/g)) {
    const id = m[1]!;
    const conv = deps.conversationRefsById?.get(id);
    if (conv) {
      conversations[id] = { id: conv.id, title: conv.title };
    }
  }

  for (const m of prose.matchAll(/#(?!conv:|task:|artifact:)([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
    const name = m[1]!;
    const ch = deps.channelsByName.get(name);
    if (ch) {
      channels[name] = { id: ch.id, title: ch.title };
    }
  }

  if (deps.taskRefsByNumber) {
    for (const num of extractTaskNumbersFromProse(prose)) {
      const task = deps.taskRefsByNumber.get(num);
      if (task) {
        const status = task.status ?? "todo";
        tasks[String(num)] = {
          id: task.id ?? String(task.task_number),
          number: task.task_number,
          title: task.title,
          status,
          statusColor: taskStatusHex(status),
        };
      }
    }
  }

  if (deps.artifactRefsByNumber) {
    for (const num of extractArtifactNumbersFromProse(prose)) {
      const artifact = deps.artifactRefsByNumber.get(num);
      if (artifact) {
        artifacts[String(num)] = {
          id: artifact.id,
          number: artifact.artifact_number,
          title: artifact.title,
          status: artifact.status,
        };
      }
    }
  }

  if (Object.keys(mentions).length > 0) refs.mentions = mentions;
  if (Object.keys(channels).length > 0) refs.channels = channels;
  if (Object.keys(conversations).length > 0) refs.conversations = conversations;
  if (Object.keys(tasks).length > 0) refs.tasks = tasks;
  if (Object.keys(artifacts).length > 0) refs.artifacts = artifacts;
  if (Object.keys(locators).length > 0) refs.locators = locators;
  return refs;
}

/** Collects distinct positive task numbers referenced in prose (`#task:N` / `#N`)
 *  and in task system events so `NativeMessageStream` can resolve them through
 *  the shared board-scoped `useTaskByNumber` TanStack Query cache. */
const taskNumberCache = new WeakMap<CachedMessage, number[]>();

function messageTaskNumbers(msg: CachedMessage): number[] {
  if (msg.from_kind === "system") {
    const partial = readTaskSystemMetadataPartial(
      (msg.metadata ?? null) as Record<string, unknown> | null,
    );
    if (partial && Number.isInteger(partial.task_number) && partial.task_number > 0) {
      return [partial.task_number];
    }
    const collapsible = collapsibleSystemMarkdown(msg);
    if (collapsible && collapsible.includes("#")) {
      return Array.from(extractTaskNumbersFromProse(stripMarkdownCode(collapsible)));
    }
    return [];
  }
  if (!msg.content.includes("#")) {
    return [];
  }
  return Array.from(extractTaskNumbersFromProse(stripMarkdownCode(msg.content)));
}

export function collectReferencedTaskNumbers(
  leadingMessage: CachedMessage | null | undefined,
  items: readonly StreamItem[],
): number[] {
  const nums = new Set<number>();

  const scanMessage = (msg: CachedMessage) => {
    let referenced = taskNumberCache.get(msg);
    if (!referenced) {
      referenced = messageTaskNumbers(msg);
      taskNumberCache.set(msg, referenced);
    }
    for (const number of referenced) {
      nums.add(number);
    }
  };

  if (leadingMessage) {
    scanMessage(leadingMessage);
  }
  for (const item of items) {
    if (item.kind === "cluster") {
      for (const fold of foldTaskRuns(item.messages)) {
        const latest = fold.events[fold.events.length - 1];
        if (latest) {
          scanMessage(latest);
        }
      }
    } else {
      scanMessage(item.message);
    }
  }

  return Array.from(nums).sort((a, b) => a - b);
}

const artifactNumberCache = new WeakMap<CachedMessage, number[]>();

function messageArtifactNumbers(msg: CachedMessage): number[] {
  if (msg.from_kind === "system") {
    const collapsible = collapsibleSystemMarkdown(msg);
    if (collapsible && collapsible.includes("#artifact:")) {
      return Array.from(extractArtifactNumbersFromProse(stripMarkdownCode(collapsible)));
    }
    return [];
  }
  if (!msg.content.includes("#artifact:")) {
    return [];
  }
  return Array.from(extractArtifactNumbersFromProse(stripMarkdownCode(msg.content)));
}

export function collectReferencedArtifactNumbers(
  leadingMessage: CachedMessage | null | undefined,
  items: readonly StreamItem[],
): number[] {
  const nums = new Set<number>();

  const scanMessage = (msg: CachedMessage) => {
    let referenced = artifactNumberCache.get(msg);
    if (!referenced) {
      referenced = messageArtifactNumbers(msg);
      artifactNumberCache.set(msg, referenced);
    }
    for (const number of referenced) {
      nums.add(number);
    }
  };

  if (leadingMessage) {
    scanMessage(leadingMessage);
  }
  for (const item of items) {
    if (item.kind === "message") {
      scanMessage(item.message);
    }
  }

  return Array.from(nums).sort((a, b) => a - b);
}

function taskEventStatusLabel(status: TaskStatus): string {
  switch (status) {
    case "todo":
      return t("messages.taskStatus.todo");
    case "in_progress":
      return t("messages.taskStatus.inProgress");
    case "in_review":
      return t("messages.taskStatus.inReview");
    case "done":
      return t("messages.taskStatus.done");
    case "closed":
      return t("messages.taskStatus.closed");
  }
}

function taskEventVerbLabel(
  subtype: "task_create" | "task_claim" | "task_assign" | "task_unclaim" | "task_edit",
): string {
  switch (subtype) {
    case "task_create":
      return t("messages.taskVerb.created");
    case "task_claim":
      return t("messages.taskVerb.claimed");
    case "task_assign":
      return t("messages.taskVerb.assigned");
    case "task_edit":
      return t("messages.taskVerb.edited");
    case "task_unclaim":
      return t("messages.taskVerb.unclaimed");
  }
}

function firstPreviewLine(
  markdown: string,
  refs?: {
    agentsByName?: Map<string, AgentDto>;
    humansByName?: Map<string, UserDto>;
  },
): string {
  const firstRaw =
    markdown
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  // Resolve canonical `<silverhand://...>` references in the collapsed preview
  // so raw URI syntax does not leak into the 1-line summary.
  const readable = firstRaw.replace(/<silverhand:\/\/([^<>\s]+)>/g, (match, tail: string) => {
    const canonical = parseReference(`silverhand://${tail}`);
    if (canonical) {
      const resolved =
        refs?.agentsByName?.get(canonical.handle) ?? refs?.humansByName?.get(canonical.handle);
      return `@${resolved?.display_name || resolved?.name || canonical.handle}`;
    }
    const loc = parseLocator(`silverhand://${tail}`);
    if (loc) {
      return formatLocatorLabel(loc);
    }
    return match;
  });
  return plainTextFromMarkdown(readable) || readable;
}

export function projectSystemMessageRow(
  message: MessageDto,
  deps?: {
    agentsByName?: Map<string, AgentDto>;
    humansByName?: Map<string, UserDto>;
    channelsByName?: Map<string, ChannelReference | null>;
    conversationRefsById?: Map<string, WorkspaceChannelReference>;
    taskRefsByNumber?: Map<number, ResolvedTaskRef>;
    artifactRefsByNumber?: Map<number, ResolvedArtifactRef>;
    locatorsByHref?: ReadonlyMap<string, StreamLocatorRef>;
    userResolver?: UserNameResolver;
  },
): StreamSystemRowData {
  const meta = (message.metadata ?? null) as Record<string, unknown> | null;
  const rawSubtype = meta && typeof meta.subtype === "string" ? meta.subtype : null;
  const resolution = resolveSubtype(rawSubtype);
  const timeLabel = dayjs(message.created_at).format("HH:mm");

  if (resolution.kind === "current") {
    const sub = resolution.subtype;

    if (sub === "message_answer") {
      const parsed = readMessageAnswerMetadata(meta);
      if (parsed) {
        const picks = parsed.options.map((o) => o.label);
        if (parsed.other !== null) {
          picks.push(t("messages.optionOtherAnswer", { text: parsed.other }));
        }
        const prefix = parsed.changed
          ? t("messages.answerEvent.changed", { answerer: parsed.answerer.name })
          : t("messages.answerEvent.answered", {
              answerer: parsed.answerer.name,
              author: parsed.question_author.name,
            });
        const action = { kind: "message" as const, id: parsed.answer_to };
        return {
          layout: "inline",
          timeLabel,
          segments: [
            { text: prefix, tone: "muted", action },
            ...(picks.length > 0
              ? [{ text: picks.join(", "), tone: "primary" as const, action }]
              : []),
          ],
        };
      }
    }

    if (sub === "message_answer_withdrawn") {
      const parsed = readMessageAnswerWithdrawnMetadata(meta);
      if (parsed) {
        return {
          layout: "inline",
          timeLabel,
          segments: [
            {
              text: t("messages.answerEvent.withdrawn", {
                answerer: parsed.answerer.name,
                author: parsed.question_author.name,
              }),
              tone: "muted",
              action: { kind: "message", id: parsed.answer_to },
            },
          ],
        };
      }
    }

    if (
      sub === "task_create" ||
      sub === "task_claim" ||
      sub === "task_assign" ||
      sub === "task_unclaim" ||
      sub === "task_status" ||
      sub === "task_edit"
    ) {
      const enriched = readTaskSystemMetadata(meta);
      if (enriched) {
        const cubeKind = enriched.subtype === "task_unclaim" ? "unclaim" : enriched.task_status;
        const cubeColor = cubeKind === "unclaim" ? "#71717a" : taskStatusHex(enriched.task_status);
        const resolved = deps?.taskRefsByNumber?.get(enriched.task_number);
        const taskTitle = resolved?.title || enriched.task_title || undefined;
        const taskId =
          resolved?.id ?? (meta && typeof meta.task_id === "string" ? meta.task_id : undefined);
        const actorLabel =
          enriched.actor.kind === "user"
            ? formatUserDisplayName(enriched.actor.id, deps?.userResolver) ||
              enriched.actor.name ||
              "user"
            : enriched.actor.name;

        let metaText: string;
        if (enriched.subtype === "task_status") {
          metaText = t("messages.taskEvent.moved", {
            status: taskEventStatusLabel(enriched.task_status),
            actor: actorLabel,
          });
        } else if (isTaskAssignmentEvent(enriched)) {
          if (enriched.subtype !== "task_unclaim" && enriched.task_assignee) {
            metaText = t("messages.taskEvent.assigned", {
              assignee: enriched.task_assignee.name,
              actor: actorLabel,
            });
          } else {
            metaText = t(
              enriched.subtype === "task_unclaim"
                ? "messages.taskEvent.unassigned"
                : "messages.taskEvent.assignedNobody",
              { actor: actorLabel },
            );
          }
        } else {
          const key =
            enriched.subtype === "task_create"
              ? enriched.cross_conversation === true
                ? "messages.taskEvent.filed"
                : "messages.taskEvent.created"
              : enriched.subtype === "task_claim"
                ? "messages.taskEvent.claimed"
                : enriched.subtype === "task_edit"
                  ? "messages.taskEvent.edited"
                  : "messages.taskEvent.unclaimed";
          metaText = t(key, { actor: actorLabel });
        }

        const taskEvent: StreamTaskEventLine = {
          cubeKind,
          cubeColor,
          taskNumberLabel: taskTitle ? `#${enriched.task_number}` : `#task:${enriched.task_number}`,
          taskTitle,
          metaText,
          taskId,
        };
        return { layout: "inline", timeLabel, segments: [], taskEvent };
      }

      const partial = readTaskSystemMetadataPartial(meta);
      if (partial) {
        const cubeKind = partial.subtype === "task_unclaim" ? "unclaim" : partial.task_status;
        const cubeColor = cubeKind === "unclaim" ? "#71717a" : taskStatusHex(partial.task_status);
        const resolved = deps?.taskRefsByNumber?.get(partial.task_number);
        const taskTitle = resolved?.title;
        const taskId =
          resolved?.id ?? (meta && typeof meta.task_id === "string" ? meta.task_id : undefined);
        const degradedMetaText =
          partial.subtype === "task_status"
            ? taskEventStatusLabel(partial.task_status)
            : taskEventVerbLabel(partial.subtype);

        const taskEvent: StreamTaskEventLine = {
          cubeKind,
          cubeColor,
          taskNumberLabel: taskTitle ? `#${partial.task_number}` : `#task:${partial.task_number}`,
          taskTitle,
          metaText: degradedMetaText,
          degradedMetaText,
          taskId,
        };
        return { layout: "inline", timeLabel, segments: [], taskEvent };
      }
    }

    if (sub === "rename") {
      const parsed = readRenameMetadata(meta);
      if (parsed) {
        const prefix =
          parsed.scope === "conversation"
            ? t("messages.channelRenamed")
            : t("messages.projectRenamed");
        return {
          layout: "inline",
          timeLabel,
          segments: [
            { text: prefix, tone: "muted" },
            { text: `${parsed.old_name} →`, tone: "muted" },
            { text: parsed.new_name, tone: "primary" },
          ],
        };
      }
    }

    if (sub === "session_cleared") {
      const parsed = readSessionClearedMetadata(meta);
      if (parsed) {
        const actor = parsed.actor_user_id
          ? formatUserDisplayName(parsed.actor_user_id, deps?.userResolver)
          : t("messages.aUser");
        return {
          layout: "inline",
          timeLabel,
          segments: [
            {
              text: t("messages.sessionReset", { actor, agent: parsed.agent_name }),
              tone: "muted",
            },
          ],
        };
      }
    }

    if (sub === "conversation_member_added" || sub === "conversation_member_removed") {
      const parsed = readConversationMemberChangeMetadata(meta);
      if (parsed) {
        const actor =
          parsed.actor_kind === "system"
            ? "system"
            : parsed.actor_display_name?.trim() || parsed.actor_name;
        const member = parsed.member_display_name?.trim() || parsed.member_name;
        return {
          layout: "inline",
          timeLabel,
          segments: [
            {
              text: t(
                parsed.subtype === "conversation_member_removed"
                  ? "messages.memberRemoved"
                  : "messages.memberAdded",
                { actor, member },
              ),
              tone: "muted",
            },
          ],
        };
      }
    }

    if (
      sub === "channel_context" ||
      sub === "child_context" ||
      sub === "thread_anchor" ||
      sub === "mention_cc" ||
      sub === "onboarding"
    ) {
      const markdown = collapsibleSystemMarkdown(message) ?? message.content;
      let badgeLabel: string;
      let defaultExpanded = false;

      if (sub === "onboarding") {
        badgeLabel = t("messages.onboarding");
      } else if (sub === "child_context") {
        badgeLabel = t("messages.inherited");
      } else if (sub === "channel_context") {
        badgeLabel = t("messages.spawnedFrom");
      } else if (sub === "thread_anchor") {
        badgeLabel = t("messages.quoted");
        defaultExpanded = true;
      } else {
        badgeLabel = t("messages.mentioned", { author: "" }).trim();
      }

      const refs =
        deps?.agentsByName && deps.humansByName && deps.channelsByName
          ? buildMessageRefs(markdown, {
              agentsByName: deps.agentsByName,
              humansByName: deps.humansByName,
              channelsByName: deps.channelsByName,
              conversationRefsById: deps.conversationRefsById,
              taskRefsByNumber: deps.taskRefsByNumber,
              artifactRefsByNumber: deps.artifactRefsByNumber,
              locatorsByHref: deps.locatorsByHref,
            })
          : undefined;
      const previewLine = firstPreviewLine(markdown, {
        agentsByName: deps?.agentsByName,
        humansByName: deps?.humansByName,
      });

      return {
        layout: "info",
        timeLabel,
        segments: [{ text: previewLine, tone: "muted" }],
        collapsibleMarkdown: {
          badgeLabel,
          previewLine,
          markdown,
          refs,
          defaultExpanded: defaultExpanded || undefined,
        },
      };
    }
  }

  return {
    layout: "inline",
    timeLabel,
    segments: [{ text: message.content, tone: "muted" }],
  };
}

export interface ProjectStreamInput {
  leadingMessage?: CachedMessage | null;
  items: readonly StreamItem[];
  dayLabels: ReadonlyMap<string, string>;
  authorContinuations: ReadonlySet<string>;
  agentsById: Map<string, AgentDto>;
  agentsByName: Map<string, AgentDto>;
  humansByName: Map<string, UserDto>;
  channelsByName: Map<string, ChannelReference | null>;
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  taskRefsByNumber?: Map<number, ResolvedTaskRef>;
  artifactRefsByNumber?: Map<number, ResolvedArtifactRef>;
  locatorsByHref?: ReadonlyMap<string, StreamLocatorRef>;
  replyCountsByRoot?: Record<string, number>;
  replySummariesByRoot?: Record<string, ReplyBadgeSummary>;
  threadUnreadByRoot?: Record<string, StreamUnreadDto>;
  replyPreviewsByRoot?: Record<string, ThreadReplyPreviewRow[]>;
  viewer?: UserDto | null;
  userResolver?: UserNameResolver;
  alignOwnRight: boolean;
  canParticipate: boolean;
  canMutateLinkedTask: boolean;
}

function rowVersion(data: unknown): string {
  const json = JSON.stringify(data);
  let first = 2166136261;
  let second = 5381;
  for (let i = 0; i < json.length; i++) {
    const code = json.charCodeAt(i);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return (first >>> 0).toString(36) + "-" + (second >>> 0).toString(36);
}

function projectSingleMessage(
  msg: CachedMessage,
  input: ProjectStreamInput,
): StreamRowSnapshot | null {
  if (msg.from_kind === "system") {
    if (isPendingMessage(msg)) {
      return null;
    }
    const sys = projectSystemMessageRow(msg, {
      agentsByName: input.agentsByName,
      humansByName: input.humansByName,
      channelsByName: input.channelsByName,
      conversationRefsById: input.conversationRefsById,
      taskRefsByNumber: input.taskRefsByNumber,
      artifactRefsByNumber: input.artifactRefsByNumber,
      locatorsByHref: input.locatorsByHref,
      userResolver: input.userResolver,
    });
    const v = rowVersion(sys);
    return {
      kind: "system_row",
      id: msg.id,
      v,
      systemRow: sys,
    };
  }

  const classified = classifyRowAuthor(msg.from_kind, msg.author);
  if (classified.kind !== "actor") {
    return null;
  }

  const presentation = presentAuthor(classified.author);
  const isUser = msg.from_kind === "user";
  const isOwn = input.alignOwnRight && isUser && isCurrentUserId(msg.from_user_id);
  const grouped = input.authorContinuations.has(msg.id);
  const created = dayjs(msg.created_at);

  let avatarPath: string | undefined;
  if (classified.author.status === "active" && classified.author.avatar_url) {
    avatarPath = classified.author.avatar_url;
  }

  const authorHandle =
    classified.author.status === "active" ? classified.author.name : presentation.label;

  const attachments: StreamAttachmentItem[] | undefined =
    msg.attachments && msg.attachments.length > 0
      ? msg.attachments.map((att) => ({
          id: att.id,
          kind: classifyAttachmentKind(att.content_type, att.filename),
          filename: att.filename,
          sizeLabel: formatByteSize(att.size),
          mimeType: att.content_type ?? undefined,
          downloadPath: apiPaths.attachment(att.id),
        }))
      : undefined;

  const reactions: StreamReactionItem[] | undefined =
    msg.reactions && msg.reactions.length > 0
      ? msg.reactions.map((r) => ({
          emoji: r.emoji,
          count: r.count,
          reacted: r.viewer_reacted,
        }))
      : undefined;

  let linkedTask: StreamLinkedTask | undefined;
  if (msg.linked_task) {
    const lt = msg.linked_task;
    let assigneeName: string | undefined;
    if (lt.assignee) {
      if (lt.assignee.type === "agent") {
        const agent = input.agentsById.get(lt.assignee.id);
        assigneeName = agent?.display_name || agent?.name || lt.assignee.id;
      } else {
        assigneeName = input.userResolver?.(lt.assignee.id) ?? lt.assignee.id;
      }
    }
    linkedTask = {
      id: lt.task_id,
      number: lt.task_number,
      title: lt.title,
      status: lt.status,
      statusColor: taskStatusHex(lt.status),
      assigneeName,
      canMutate: input.canMutateLinkedTask,
    };
  }

  let options: StreamMessageOptions | undefined;
  if (msg.options && msg.options.items.length > 0) {
    const answer = msg.answer ?? null;
    const answeredIds = new Set(answer?.option_ids ?? []);
    const answererMine =
      answer !== null && answer.by.kind === "user" && isCurrentUserId(answer.by.id);
    const canAnswer = input.canParticipate && !(isUser && isCurrentUserId(msg.from_user_id));

    const answererLabel = answer ? answer.by.display_name || answer.by.name : undefined;

    options = {
      multi: msg.options.mode === "multi",
      disabled: !canAnswer,
      items: msg.options.items.map((opt) => ({
        id: opt.id,
        label: opt.label,
        selected: answeredIds.has(opt.id),
      })),
      otherLabel: t("messages.optionOtherEllipsis"),
      otherPlaceholder: t("messages.optionOtherPlaceholder"),
      answeredOther: answer?.other ?? undefined,
      answererLabel,
      submitLabel: t("messages.optionSubmit"),
      withdrawLabel: t("messages.optionWithdraw"),
      canWithdraw: answererMine && input.canParticipate,
    };
  }

  let threadSummary: StreamThreadSummary | undefined;
  const replyCount = input.replyCountsByRoot?.[msg.id] ?? 0;
  if (replyCount > 0) {
    const summary = input.replySummariesByRoot?.[msg.id];
    const unreadDto = input.threadUnreadByRoot?.[msg.id];
    const unreadCount = unreadDto?.unread_count ?? 0;
    const participantAvatarPaths: string[] = [];
    for (const replier of summary?.repliers ?? []) {
      if (replier.status === "active" && replier.avatar_url) {
        participantAvatarPaths.push(replier.avatar_url);
      }
    }
    const visiblePreviews = visibleThreadReplyRows(input.replyPreviewsByRoot?.[msg.id]);
    const previews: StreamThreadReplyPreviewLine[] | undefined =
      visiblePreviews.length > 0
        ? visiblePreviews.map((row) => {
            const p = presentAuthor(row.author);
            const authorAvatarPath =
              row.author.status === "active" && row.author.avatar_url
                ? row.author.avatar_url
                : undefined;
            const excerpt = row.preview ? plainTextFromMarkdown(row.preview) : undefined;
            let attachmentLabel: string | undefined;
            if (row.attachment_count > 0) {
              const base = row.first_attachment_label ?? t("messages.attachment");
              attachmentLabel =
                row.attachment_count > 1 ? `${base} +${row.attachment_count - 1}` : base;
            }
            return {
              messageId: row.message_id,
              authorName: p.label,
              authorAvatarPath,
              excerpt: excerpt || undefined,
              attachmentLabel,
            };
          })
        : undefined;

    threadSummary = {
      rootMessageId: msg.id,
      firstUnreadMessageId: unreadDto?.first_unread_message_id ?? undefined,
      countLabel: t("messages.replyCount", { count: replyCount }),
      unreadLabel:
        unreadCount > 0
          ? t("messages.newCount", { count: unreadCount > 99 ? "99+" : unreadCount })
          : undefined,
      lastReplyLabel:
        unreadCount === 0 && summary?.last_reply_at
          ? dayjs(summary.last_reply_at).fromNow()
          : undefined,
      unread: unreadCount > 0,
      participantAvatarPaths,
      previews,
    };
  }

  const replyPreview = msg.quoted_message
    ? (() => {
        const quoted = msg.quoted_message;
        const unavailable = quoted.unavailable === true;
        const quotedPresentation =
          !unavailable && quoted.author ? presentAuthor(quoted.author) : null;
        const authorName = quotedPresentation?.label ?? "";
        const authorAvatarPath =
          !unavailable && quoted.author && quoted.author.status === "active"
            ? (quoted.author.avatar_url ?? undefined)
            : undefined;
        return {
          authorName,
          authorAvatarPath,
          authorInitial: Array.from(authorName.trim())[0]?.toUpperCase() ?? "?",
          excerpt: formatQuotedPreviewText(quoted),
          targetMessageId: quoted.id,
          ...(unavailable ? { unavailable: true } : {}),
        };
      })()
    : undefined;

  const data: StreamMessageData = {
    messageId: msg.id,
    clientId: isPendingMessage(msg) ? msg.id : undefined,
    state: isPendingMessage(msg) ? "pending" : "committed",
    isOwn,
    grouped,
    author: {
      kind: presentation.kind === "agent" ? "agent" : "human",
      id: presentation.navigableId ?? "",
      handle: authorHandle,
      displayName: presentation.label,
      avatarPath,
      fallbackGlyph:
        presentation.avatar.variant === "agent"
          ? (presentation.avatar.runtime ?? "agent")
          : undefined,
    },
    timeLabel: grouped ? created.format("HH:mm") : created.format("MM/DD HH:mm"),
    content: msg.content,
    taskReferences: "resolve",
    refs: buildMessageRefs(msg.content, {
      agentsByName: input.agentsByName,
      humansByName: input.humansByName,
      channelsByName: input.channelsByName,
      conversationRefsById: input.conversationRefsById,
      taskRefsByNumber: input.taskRefsByNumber,
      artifactRefsByNumber: input.artifactRefsByNumber,
      locatorsByHref: input.locatorsByHref,
    }),
    attachments,
    reactions,
    linkedTask,
    options,
    threadSummary,
    replyPreview,
  };

  return {
    kind: "message",
    id: msg.id,
    v: rowVersion(data),
    message: data,
  };
}

type RowCache = WeakMap<object, { deps: unknown[]; row: StreamRowSnapshot | null }>;

function cachedRow(
  cache: RowCache | undefined,
  source: object,
  deps: unknown[],
  project: () => StreamRowSnapshot | null,
) {
  const entry = cache?.get(source);
  if (entry && deps.every((value, index) => value === entry.deps[index])) {
    return entry.row;
  }
  const row = project();
  cache?.set(source, { deps, row });
  return row;
}

export function projectStreamRows(
  input: ProjectStreamInput,
  cache?: RowCache,
  locale?: string,
): StreamRowSnapshot[] {
  const rows: StreamRowSnapshot[] = [];

  function messageRow(message: CachedMessage) {
    const id = message.id;
    return cachedRow(
      cache,
      message,
      [
        locale,
        input.viewer,
        input.agentsById,
        input.agentsByName,
        input.humansByName,
        input.channelsByName,
        input.conversationRefsById,
        input.userResolver,
        input.alignOwnRight,
        input.canMutateLinkedTask,
        input.canParticipate,
        input.authorContinuations.has(id),
        input.replyCountsByRoot?.[id],
        input.replySummariesByRoot?.[id],
        input.replySummariesByRoot?.[id]?.last_reply_at
          ? Math.floor(Date.now() / 60000)
          : undefined,
        input.threadUnreadByRoot?.[id],
        input.replyPreviewsByRoot?.[id],
        message.content.includes("#") || message.from_kind === "system"
          ? input.taskRefsByNumber
          : undefined,
        message.content.includes("#artifact:") || message.from_kind === "system"
          ? input.artifactRefsByNumber
          : undefined,
        ...Array.from(messageLocators(message).keys(), (href) => {
          const ref = input.locatorsByHref?.get(href);
          if (!ref) {
            return undefined;
          }
          return `${ref.label}:${ref.clickable}:${ref.dimmed === true}`;
        }),
      ],
      () => projectSingleMessage(message, input),
    );
  }

  if (input.leadingMessage) {
    const rootRow = messageRow(input.leadingMessage);
    if (rootRow) {
      rows.push(rootRow);
    }
  }

  for (const item of input.items) {
    const key = item.kind === "cluster" ? item.id : item.message.id;
    const day = input.dayLabels.get(key);
    if (day) {
      rows.push({
        kind: "day_divider",
        id: `day:${key}`,
        v: `day:${day}`,
        label: day,
      });
    }

    if (item.kind === "cluster") {
      const cluster = cachedRow(
        cache,
        item.messages,
        [locale, item.id, input.taskRefsByNumber, input.userResolver],
        () => {
          const foldedRows = foldTaskRuns(item.messages).map((fold) => {
            const latest = fold.events[fold.events.length - 1]!;
            return projectSystemMessageRow(latest, {
              taskRefsByNumber: input.taskRefsByNumber,
              userResolver: input.userResolver,
            });
          });
          const clusterData = { rows: foldedRows };
          return {
            kind: "activity_cluster",
            id: item.id,
            v: rowVersion(clusterData),
            cluster: clusterData,
          };
        },
      );
      if (cluster) rows.push(cluster);
      continue;
    }

    const row = messageRow(item.message);
    if (row) {
      rows.push(row);
    }
  }

  return rows;
}

export interface StreamRowDiff {
  order: string[];
  upserts: StreamRowSnapshot[];
  removes: string[];
  orderChanged: boolean;
  hasChanges: boolean;
}

/** Computes a minimal incremental patch against previously synced row hashes. */
export function diffStreamRows(
  prevOrder: readonly string[],
  prevHashes: Map<string, string>,
  nextRows: readonly StreamRowSnapshot[],
): StreamRowDiff {
  const order = nextRows.map((row) => row.id);
  const nextIds = new Set(order);
  const upserts: StreamRowSnapshot[] = [];
  const removes: string[] = [];

  for (const id of prevHashes.keys()) {
    if (!nextIds.has(id)) {
      removes.push(id);
    }
  }

  for (const row of nextRows) {
    const hash = row.v ?? `${row.kind}:${row.id}:${row.label ?? ""}`;
    if (prevHashes.get(row.id) !== hash) {
      upserts.push(row);
    }
  }

  let orderChanged = order.length !== prevOrder.length;
  if (!orderChanged) {
    for (let i = 0; i < order.length; i += 1) {
      if (order[i] !== prevOrder[i]) {
        orderChanged = true;
        break;
      }
    }
  }

  return {
    order,
    upserts,
    removes,
    orderChanged,
    hasChanges: orderChanged || upserts.length > 0 || removes.length > 0,
  };
}

/** Samples ~12 semantic colors from the active document theme so native wide panes
 *  align seamlessly with adjacent Web sidebars and headers. */
export function sampleStreamPalette(dark: boolean): MessageStreamPalette {
  const read = readColorToken;

  return {
    dark,
    background: read("--bg-base", dark ? "#18181b" : "#ffffff"),
    elevated: read("--bg-elevated", dark ? "#27272a" : "#f4f4f5"),
    border: read("--border-subtle", dark ? "#3f3f46" : "#e4e4e7"),
    textPrimary: read("--text-primary", dark ? "#fafafa" : "#09090b"),
    textSecondary: read("--text-secondary", dark ? "#d4d4d8" : "#52525b"),
    textMuted: read("--text-muted", dark ? "#a1a1aa" : "#71717a"),
    ownBubble: read("--bg-message-bubble", dark ? "#55575c" : "#09090b"),
    ownText: "#ffffff",
    otherSurface: read("--bg-elevated", dark ? "#27272a" : "#f4f4f5"),
    accent: read("--accent", dark ? "#fafafa" : "#09090b"),
    danger: read("--unread", read("--danger", "#d32f2f")),
    highlightFlash: dark ? "rgba(250, 204, 21, 0.22)" : "rgba(250, 204, 21, 0.35)",
  };
}
