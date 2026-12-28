import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetArtifactCommentDraftCacheForTests,
  artifactAnchorDraftKey,
  artifactDrawerComposerDraftKey,
  artifactReplyDraftKey,
  clearArtifactCommentDraft,
  getArtifactActiveReplyTarget,
  getArtifactCommentDraft,
  getArtifactViewerUiState,
  MAX_ARTIFACT_COMMENT_DRAFTS,
  patchArtifactCommentDraftAnchor,
  setArtifactActiveReplyTarget,
  setArtifactCommentDraft,
  setArtifactViewerUiState,
} from "./comment-draft-cache";

const deleteAttachmentMock = vi.fn();
const releasePreviewMock = vi.fn();

vi.mock("@/lib/api", () => ({
  deleteAttachmentBestEffort: (...args: unknown[]) => deleteAttachmentMock(...args),
}));

vi.mock("@/features/attachments/attachment-blob-cache", () => ({
  releaseAttachmentPreview: (...args: unknown[]) => releasePreviewMock(...args),
}));

afterEach(() => {
  __resetArtifactCommentDraftCacheForTests();
  deleteAttachmentMock.mockReset();
  releasePreviewMock.mockReset();
});

describe("artifact comment draft cache", () => {
  it("persists and clears anchor drafts by (artifactId, anchor) without deleting submitted attachments", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const key = artifactAnchorDraftKey("art_1", {
        kind: "text_quote",
        file: "spec.md",
        quote: "hello world",
        prefix: "say ",
      });
      expect(getArtifactCommentDraft(key)).toEqual({ body: "", attachments: [], anchor: null });

      setArtifactCommentDraft(key, {
        body: "needs tightening",
        attachments: [{ id: "att_1", filename: "shot.png", previewUrl: "blob:preview-1" }],
      });
      expect(getArtifactCommentDraft(key)).toEqual({
        body: "needs tightening",
        attachments: [{ id: "att_1", filename: "shot.png", previewUrl: "blob:preview-1" }],
        anchor: null,
      });

      clearArtifactCommentDraft(key, { sentAttachmentIds: ["att_1"] });
      expect(getArtifactCommentDraft(key)).toEqual({ body: "", attachments: [], anchor: null });
      expect(deleteAttachmentMock).not.toHaveBeenCalled();
      expect(revokeSpy).toHaveBeenCalledWith("blob:preview-1");
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("persists drawer anchor alongside composer body and cleans up removed attachments", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const compKey = artifactDrawerComposerDraftKey("art_2");
      const anchor = { kind: "text_quote" as const, file: "spec.md", quote: "Section 2" };

      patchArtifactCommentDraftAnchor(compKey, anchor);
      setArtifactCommentDraft(compKey, {
        body: "tighten wording",
        attachments: [{ id: "att_drop", filename: "a.png", previewUrl: "blob:drop" }],
        anchor,
      });

      expect(getArtifactCommentDraft(compKey)).toEqual({
        body: "tighten wording",
        attachments: [{ id: "att_drop", filename: "a.png", previewUrl: "blob:drop" }],
        anchor,
      });

      // Removing an attachment triggers best-effort server delete and blob revocation.
      setArtifactCommentDraft(compKey, {
        body: "tighten wording",
        attachments: [],
        anchor,
      });
      expect(deleteAttachmentMock).toHaveBeenCalledWith("att_drop");
      expect(releasePreviewMock).toHaveBeenCalledWith("att_drop");
      expect(revokeSpy).toHaveBeenCalledWith("blob:drop");

      // Reply drafts remain isolated per thread.
      const replyA = artifactReplyDraftKey("art_2", "cmt_a");
      setArtifactCommentDraft(replyA, { body: "reply to a", attachments: [] });
      setArtifactActiveReplyTarget("art_2", "cmt_a");
      expect(getArtifactCommentDraft(replyA).body).toBe("reply to a");
      expect(getArtifactActiveReplyTarget("art_2")).toBe("cmt_a");
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("evicts oldest drafts past MAX_ARTIFACT_COMMENT_DRAFTS and releases their attachments", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      for (let i = 0; i <= MAX_ARTIFACT_COMMENT_DRAFTS; i++) {
        const key = artifactDrawerComposerDraftKey(`art_${i}`);
        setArtifactCommentDraft(key, {
          body: `draft ${i}`,
          attachments: [{ id: `att_${i}`, filename: `f_${i}.png`, previewUrl: `blob:${i}` }],
        });
      }
      // Oldest draft (art_0) must have been evicted and its attachment cleaned up.
      expect(getArtifactCommentDraft(artifactDrawerComposerDraftKey("art_0")).body).toBe("");
      expect(deleteAttachmentMock).toHaveBeenCalledWith("att_0");
      expect(releasePreviewMock).toHaveBeenCalledWith("att_0");
      expect(revokeSpy).toHaveBeenCalledWith("blob:0");

      // Newest draft survives.
      expect(
        getArtifactCommentDraft(
          artifactDrawerComposerDraftKey(`art_${MAX_ARTIFACT_COMMENT_DRAFTS}`),
        ).body,
      ).toBe(`draft ${MAX_ARTIFACT_COMMENT_DRAFTS}`);
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("remembers per-artifact viewer UI state across tab unmount/remount", () => {
    expect(getArtifactViewerUiState("art_tab")).toEqual({
      commentsOpen: false,
      commentsTab: "open",
      mode: "preview",
      selectedFile: null,
      selectedVersion: null,
      zoom: 1,
    });

    setArtifactViewerUiState("art_tab", {
      commentsOpen: true,
      commentsTab: "resolved",
      mode: "files",
      selectedFile: "styles.css",
      selectedVersion: 2,
      zoom: 1.25,
    });

    expect(getArtifactViewerUiState("art_tab")).toEqual({
      commentsOpen: true,
      commentsTab: "resolved",
      mode: "files",
      selectedFile: "styles.css",
      selectedVersion: 2,
      zoom: 1.25,
    });
    expect(getArtifactViewerUiState("art_other").commentsOpen).toBe(false);
  });
});
