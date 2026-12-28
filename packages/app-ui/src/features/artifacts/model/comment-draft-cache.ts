import type { ArtifactAnchor } from "@silverhand/shared";
import { releaseAttachmentPreview } from "@/features/attachments/attachment-blob-cache";
import { deleteAttachmentBestEffort } from "@/lib/api";

export const MAX_ARTIFACT_COMMENT_DRAFTS = 15;

export interface ArtifactPendingAttachment {
  id: string;
  filename: string;
  previewUrl: string | null;
}

export interface ArtifactCommentDraft {
  body: string;
  attachments: ArtifactPendingAttachment[];
  anchor?: ArtifactAnchor | null;
}

interface StoredArtifactCommentDraft extends ArtifactCommentDraft {
  updatedAt: number;
}

const EMPTY_DRAFT: ArtifactCommentDraft = { body: "", attachments: [], anchor: null };

const commentDrafts = new Map<string, StoredArtifactCommentDraft>();
const activeReplyTargets = new Map<string, string>();
let clockSeq = 0;

function nextTimestamp(): number {
  clockSeq += 1;
  return Date.now() * 1000 + (clockSeq % 1000);
}

function isEmptyDraft(draft: ArtifactCommentDraft): boolean {
  return draft.body.length === 0 && draft.attachments.length === 0 && !draft.anchor;
}

function cleanupPendingAttachment(
  att: ArtifactPendingAttachment,
  sentAttachmentIds: ReadonlySet<string>,
): void {
  if (!sentAttachmentIds.has(att.id)) {
    releaseAttachmentPreview(att.id);
    void deleteAttachmentBestEffort(att.id);
  }
  if (att.previewUrl?.startsWith("blob:")) {
    URL.revokeObjectURL(att.previewUrl);
  }
}

function evictIfNeeded(): void {
  while (commentDrafts.size > MAX_ARTIFACT_COMMENT_DRAFTS) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [key, entry] of commentDrafts) {
      if (entry.updatedAt < oldestTime) {
        oldestTime = entry.updatedAt;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    clearArtifactCommentDraft(oldestKey);
  }
}

export function artifactAnchorDraftKey(artifactId: string, anchor: ArtifactAnchor): string {
  if (anchor.kind === "text_quote") {
    return `${artifactId}::anchor::text_quote::${anchor.file}::${anchor.quote}::${anchor.prefix ?? ""}`;
  }
  return `${artifactId}::anchor::element::${anchor.file}::${anchor.selector}`;
}

export function artifactDrawerComposerDraftKey(artifactId: string): string {
  return `${artifactId}::drawer-composer`;
}

export function artifactReplyDraftKey(artifactId: string, rootCommentId: string): string {
  return `${artifactId}::reply::${rootCommentId}`;
}

export function getArtifactCommentDraft(key: string): ArtifactCommentDraft {
  const existing = commentDrafts.get(key);
  if (!existing) return EMPTY_DRAFT;
  return {
    body: existing.body,
    attachments: [...existing.attachments],
    anchor: existing.anchor ?? null,
  };
}

export function setArtifactCommentDraft(key: string, draft: ArtifactCommentDraft): void {
  const existing = commentDrafts.get(key);
  const incomingIds = new Set(draft.attachments.map((a) => a.id));
  if (existing) {
    const emptySent = new Set<string>();
    for (const prev of existing.attachments) {
      if (!incomingIds.has(prev.id)) {
        cleanupPendingAttachment(prev, emptySent);
      }
    }
  }
  if (isEmptyDraft(draft)) {
    commentDrafts.delete(key);
    return;
  }
  commentDrafts.set(key, {
    body: draft.body,
    attachments: [...draft.attachments],
    anchor: draft.anchor ?? null,
    updatedAt: nextTimestamp(),
  });
  evictIfNeeded();
}

export function patchArtifactCommentDraftAnchor(key: string, anchor: ArtifactAnchor | null): void {
  const current = getArtifactCommentDraft(key);
  setArtifactCommentDraft(key, { ...current, anchor });
}

export function clearArtifactCommentDraft(
  key: string,
  options: { sentAttachmentIds?: readonly string[] } = {},
): void {
  const existing = commentDrafts.get(key);
  if (!existing) return;
  const sent = new Set(options.sentAttachmentIds ?? []);
  for (const att of existing.attachments) {
    cleanupPendingAttachment(att, sent);
  }
  commentDrafts.delete(key);
}

export function getArtifactActiveReplyTarget(artifactId: string): string | null {
  return activeReplyTargets.get(artifactId) ?? null;
}

export function setArtifactActiveReplyTarget(artifactId: string, rootId: string | null): void {
  if (!rootId) {
    activeReplyTargets.delete(artifactId);
  } else {
    activeReplyTargets.set(artifactId, rootId);
  }
}

export function __resetArtifactCommentDraftCacheForTests(): void {
  for (const key of Array.from(commentDrafts.keys())) {
    clearArtifactCommentDraft(key);
  }
  activeReplyTargets.clear();
  clockSeq = 0;
}
