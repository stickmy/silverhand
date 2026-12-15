import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentDto } from "@silverhand/shared";

vi.mock("../../lib/api", () => ({
  apiUploadParts: vi.fn(),
  deleteAttachmentBestEffort: vi.fn().mockResolvedValue(true),
}));

vi.mock("../attachments/attachment-blob-cache", () => ({
  releaseAttachmentPreview: vi.fn(),
  setAttachmentBlobUrl: vi.fn(),
}));

import { apiUploadParts, deleteAttachmentBestEffort } from "../../lib/api";
import {
  releaseAttachmentPreview,
  setAttachmentBlobUrl,
} from "../attachments/attachment-blob-cache";
import {
  __resetComposerDraftCacheForTests,
  assignAttachmentLabel,
  cleanupAllComposerDrafts,
  clearComposerDraft,
  directDraftKey,
  dropSentAttachmentsFromDraft,
  hasComposerDraftInFlightUpload,
  MAX_DRAFTS,
  patchComposerDraftAttachmentPreview,
  pendingAttachmentsBlockSend,
  pendingAttachmentToUploadFile,
  readComposerDraft,
  startComposerDraftAttachmentUpload,
  writeComposerDraft,
} from "./composer-draft-cache";

const revokeObjectURL = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(),
    revokeObjectURL,
  });
});

afterEach(() => {
  __resetComposerDraftCacheForTests();
  vi.unstubAllGlobals();
});

describe("composer draft cache", () => {
  it("stores and restores text, caret, and pending attachments", () => {
    const file = testFile("x", "x.png", "image/png");
    writeComposerDraft({
      conversationId: "c1",
      text: "hello",
      caret: 3,
      pending: [
        {
          key: "a1",
          filename: "x.png",
          size: 1,
          contentType: "image/png",
          state: "uploading",
          file,
          previewUrl: "blob:x",
        },
      ],
      updatedAt: 1,
    });

    const restored = readComposerDraft("c1");

    expect(restored?.text).toBe("hello");
    expect(restored?.caret).toBe(3);
    expect(restored?.pending[0]?.file).toBe(file);
    expect(restored?.pending[0]?.previewUrl).toBe("blob:x");
  });

  it("does not store empty snapshots", () => {
    writeComposerDraft({
      conversationId: "empty",
      text: "   ",
      caret: 0,
      pending: [],
      updatedAt: 1,
    });

    expect(readComposerDraft("empty")).toBeNull();
  });

  it("evicts oldest entries over MAX_DRAFTS and cleans orphan attachments", () => {
    writeComposerDraft({
      conversationId: "oldest",
      text: "old",
      caret: 0,
      pending: [
        {
          key: "old-att",
          filename: "old.png",
          size: 1,
          contentType: "image/png",
          state: "done",
          previewUrl: "blob:old",
          attachment: attachment("old-att-id"),
        },
      ],
      updatedAt: 0,
    });
    for (let i = 0; i < MAX_DRAFTS; i += 1) {
      writeComposerDraft({
        conversationId: `c${i}`,
        text: `draft ${i}`,
        caret: 0,
        pending: [],
        updatedAt: i,
      });
    }

    expect(readComposerDraft("oldest")).toBeNull();
    expect(releaseAttachmentPreview).toHaveBeenCalledWith("old-att-id");
    expect(deleteAttachmentBestEffort).toHaveBeenCalledWith("old-att-id");
  });

  it("upload success patches cache and transfers preview ownership", async () => {
    vi.mocked(apiUploadParts).mockResolvedValueOnce(attachment("att-1"));
    const file = testFile("image", "image.png", "image/png");

    await startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "a1",
      file,
      previewUrl: "blob:image",
    });

    const item = readComposerDraft("c1")?.pending[0];
    expect(item?.state).toBe("done");
    expect(item?.attachment?.id).toBe("att-1");
    expect(setAttachmentBlobUrl).toHaveBeenCalledWith("att-1", "blob:image", 1);
  });

  it("upload error preserves file and preview for retry", async () => {
    vi.mocked(apiUploadParts).mockRejectedValueOnce(new Error("network down"));
    const file = testFile("image", "image.png", "image/png");

    await startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "a1",
      file,
      previewUrl: "blob:image",
    });

    const item = readComposerDraft("c1")?.pending[0];
    expect(item?.state).toBe("error");
    expect(item?.file).toBe(file);
    expect(item?.previewUrl).toBe("blob:image");
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it("clear destroys a FAILED attachment that no whitelist can protect (#task:1834)", () => {
    // Why `pendingAttachmentsBlockSend` has to run BEFORE the send path reaches
    // `clearComposerDraft`: the whitelist is keyed on uploaded attachment ids,
    // and a failed item never got one — so clearing revokes its preview blob
    // and drops the draft entry, losing the file the user picked. The guard is
    // the only thing standing between a failed upload and this cleanup.
    writeComposerDraft({
      conversationId: "c1",
      text: "send",
      caret: 0,
      pending: [
        donePending("sent-key", "sent-id"),
        {
          key: "failed-key",
          filename: "a.png",
          size: 1,
          contentType: "image/png",
          state: "error" as const,
          previewUrl: "blob:failed",
        },
      ],
      updatedAt: 1,
    });

    clearComposerDraft("c1", { sentAttachmentIds: ["sent-id"] });

    expect(readComposerDraft("c1")).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:failed");
  });

  it("clear skips sent attachment ids but cleans unsent ids", () => {
    writeComposerDraft({
      conversationId: "c1",
      text: "send",
      caret: 0,
      pending: [donePending("sent-key", "sent-id"), donePending("orphan-key", "orphan-id")],
      updatedAt: 1,
    });

    clearComposerDraft("c1", { sentAttachmentIds: ["sent-id"] });

    expect(readComposerDraft("c1")).toBeNull();
    expect(releaseAttachmentPreview).not.toHaveBeenCalledWith("sent-id");
    expect(deleteAttachmentBestEffort).not.toHaveBeenCalledWith("sent-id");
    expect(releaseAttachmentPreview).toHaveBeenCalledWith("orphan-id");
    expect(deleteAttachmentBestEffort).toHaveBeenCalledWith("orphan-id");
  });

  it("preserves sent attachment ids when a submit snapshot is flushed on unmount", () => {
    const pending = [donePending("sent-key", "sent-id")];
    writeComposerDraft({
      conversationId: "c1",
      text: "send",
      caret: 4,
      pending,
      updatedAt: 1,
    });

    writeComposerDraft({
      conversationId: "c1",
      text: "send",
      caret: 4,
      pending,
      updatedAt: 2,
    });

    expect(readComposerDraft("c1")?.pending[0]?.attachment?.id).toBe("sent-id");
    expect(releaseAttachmentPreview).not.toHaveBeenCalledWith("sent-id");
    expect(deleteAttachmentBestEffort).not.toHaveBeenCalledWith("sent-id");
  });

  it("drops submitted rows without cleaning later user attachments", async () => {
    let resolveUpload!: (value: AttachmentDto) => void;
    vi.mocked(apiUploadParts).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpload = resolve;
      }),
    );
    const file = testFile("new", "new.png", "image/png");
    writeComposerDraft({
      conversationId: "c1",
      text: "submitted",
      caret: 9,
      pending: [donePending("sent-key", "sent-id")],
      updatedAt: 1,
    });
    const upload = startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "new-key",
      file,
      previewUrl: "blob:new",
    });

    dropSentAttachmentsFromDraft("c1", ["sent-key"]);

    const pending = readComposerDraft("c1")?.pending;
    expect(pending).toHaveLength(1);
    expect(pending?.[0]?.key).toBe("new-key");
    expect(hasComposerDraftInFlightUpload("c1", "new-key")).toBe(true);
    expect(releaseAttachmentPreview).not.toHaveBeenCalledWith("sent-id");
    expect(deleteAttachmentBestEffort).not.toHaveBeenCalledWith("sent-id");
    expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:new");

    await vi.waitFor(() => expect(apiUploadParts).toHaveBeenCalledTimes(1));
    resolveUpload(attachment("new-id"));
    await upload;

    expect(readComposerDraft("c1")?.pending[0]?.attachment?.id).toBe("new-id");
    expect(deleteAttachmentBestEffort).not.toHaveBeenCalledWith("new-id");
  });

  it("abandoned upload deletes the late server attachment", async () => {
    let resolveUpload!: (value: AttachmentDto) => void;
    vi.mocked(apiUploadParts).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpload = resolve;
      }),
    );
    const file = testFile("image", "image.png", "image/png");
    const promise = startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "a1",
      file,
      previewUrl: "blob:image",
    });

    expect(hasComposerDraftInFlightUpload("c1", "a1")).toBe(true);
    await vi.waitFor(() => expect(apiUploadParts).toHaveBeenCalledTimes(1));
    cleanupAllComposerDrafts();
    resolveUpload(attachment("late-id"));
    await promise;

    expect(deleteAttachmentBestEffort).toHaveBeenCalledWith("late-id");
    expect(readComposerDraft("c1")).toBeNull();
  });

  it("pendingAttachmentToUploadFile converts both File and nativeRef forms", async () => {
    const native = await pendingAttachmentToUploadFile({
      filename: "clip.mp4",
      contentType: "video/mp4",
      nativeRef: "ref-123",
    });
    expect(native).toEqual({
      fieldName: "file",
      filename: "clip.mp4",
      contentType: "video/mp4",
      nativeRef: "ref-123",
    });

    const file = testFile("abc", "note.txt", "text/plain");
    const bytes = await pendingAttachmentToUploadFile({
      filename: "note.txt",
      contentType: "text/plain",
      file,
    });
    expect(bytes).toEqual({
      fieldName: "file",
      filename: "note.txt",
      contentType: "text/plain",
      bytes: new Uint8Array([97, 98, 99]),
    });

    expect(directDraftKey({ kind: "agent", id: "a-1" })).toBe("direct-draft:agent:a-1");
  });

  it("video poster blob URL stays composer-local and is revoked on send cleanup", async () => {
    vi.mocked(apiUploadParts).mockResolvedValueOnce({
      ...attachment("vid-1"),
      filename: "clip.mp4",
      content_type: "video/mp4",
    });
    const file = testFile("video", "clip.mp4", "video/mp4");

    await startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "v1",
      file,
      previewUrl: "blob:video-poster",
    });

    expect(setAttachmentBlobUrl).not.toHaveBeenCalled();

    clearComposerDraft("c1", { sentAttachmentIds: ["vid-1"] });

    expect(releaseAttachmentPreview).not.toHaveBeenCalledWith("vid-1");
    expect(deleteAttachmentBestEffort).not.toHaveBeenCalledWith("vid-1");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:video-poster");
  });

  it("patchComposerDraftAttachmentPreview attaches a late poster even after upload finishes, and rejects missing/error items", async () => {
    vi.mocked(apiUploadParts).mockResolvedValueOnce({
      ...attachment("vid-2"),
      filename: "clip.mp4",
      content_type: "video/mp4",
    });
    const file = testFile("video", "clip.mp4", "video/mp4");

    await startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "v2",
      file,
    });

    expect(patchComposerDraftAttachmentPreview("c1", "v2", "blob:late-poster")).toBe(true);
    expect(readComposerDraft("c1")?.pending[0]?.previewUrl).toBe("blob:late-poster");
    expect(readComposerDraft("c1")?.pending[0]?.state).toBe("done");

    expect(patchComposerDraftAttachmentPreview("c1", "missing", "blob:unused")).toBe(false);

    writeComposerDraft({
      conversationId: "c2",
      text: "",
      caret: 0,
      pending: [
        {
          key: "err-1",
          filename: "bad.mp4",
          size: 10,
          contentType: "video/mp4",
          state: "error",
          error: "failed",
        },
      ],
      updatedAt: 1,
    });
    expect(patchComposerDraftAttachmentPreview("c2", "err-1", "blob:unused-2")).toBe(false);
  });
});

describe("composer draft attachment labels (#task:1324)", () => {
  it("assigns per-kind labels through the shared generator", () => {
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #1");
    expect(assignAttachmentLabel("c1", "image/jpeg")).toBe("Image #2");
    expect(assignAttachmentLabel("c1", "application/pdf")).toBe("File #1");
    expect(assignAttachmentLabel("c1", "text/plain")).toBe("File #2");
    // Independent counters per draft.
    expect(assignAttachmentLabel("c2", "image/png")).toBe("Image #1");
  });

  it("is monotonic — never reuses a number, even after the top is removed", () => {
    // Three images, then the composer removes the most recent (#3). Adding
    // another must yield #4, not the freed #3 — otherwise a body reference the
    // user already typed (`Image #3`) would silently rebind to the new file.
    assignAttachmentLabel("c1", "image/png"); // #1
    assignAttachmentLabel("c1", "image/png"); // #2
    assignAttachmentLabel("c1", "image/png"); // #3
    // Simulate the unmount write built from Composer state: it OMITS labelSeq
    // and carries only the surviving pending items (#1, #2). The counter must
    // still not regress.
    writeComposerDraft({
      conversationId: "c1",
      text: "see Image #3",
      caret: 0,
      pending: [
        {
          key: "a",
          filename: "a",
          size: 1,
          contentType: "image/png",
          state: "done",
          label: "Image #1",
        },
        {
          key: "b",
          filename: "b",
          size: 1,
          contentType: "image/png",
          state: "done",
          label: "Image #2",
        },
      ],
      updatedAt: 1,
    });
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #4");
  });

  it("floors the counter at the highest live label even without a persisted counter", () => {
    // A draft reconstructed straight from a snapshot (no prior assign call):
    // reconcileLabelSeq lifts the counter to the highest live ordinal so the
    // next assignment can't collide with a surviving label.
    writeComposerDraft({
      conversationId: "c1",
      text: "",
      caret: 0,
      pending: [
        {
          key: "a",
          filename: "a",
          size: 1,
          contentType: "image/png",
          state: "done",
          label: "Image #2",
        },
      ],
      updatedAt: 1,
    });
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #3");
  });

  it("resets to #1 after the draft is cleared (a fresh message starts over)", () => {
    assignAttachmentLabel("c1", "image/png"); // #1
    assignAttachmentLabel("c1", "image/png"); // #2
    clearComposerDraft("c1");
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #1");
  });

  it("resets the counter after a send is dropped, so the next message starts at #1", () => {
    // Send flow: message A held Image #1 + Image #2, then those rows are dropped
    // once the submit settles. A new message must number from #1, not continue
    // A's counter (#task:1324 — the "send-pending pollution" Cindy flagged).
    writeComposerDraft({
      conversationId: "c1",
      text: "A",
      caret: 0,
      pending: [donePending("a", "a-id"), donePending("b", "b-id")],
      labelSeq: { image: 2, file: 0 },
      updatedAt: 1,
    });
    dropSentAttachmentsFromDraft("c1", ["a", "b"]);
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #1");
  });

  it("floors the reset counter at a survivor added while the prior send was in flight", () => {
    // The user pasted a new image (Image #2, key `keep`) before message A's send
    // settled. Dropping A's sent row must NOT free #2 back to the survivor's peer
    // — the next new file gets #3 so the live `Image #2` reference stays unique.
    writeComposerDraft({
      conversationId: "c1",
      text: "A",
      caret: 0,
      pending: [
        {
          key: "sent",
          filename: "s",
          size: 1,
          contentType: "image/png",
          state: "done",
          label: "Image #1",
          attachment: attachment("sent-id"),
        },
        {
          key: "keep",
          filename: "k",
          size: 1,
          contentType: "image/png",
          state: "done",
          label: "Image #2",
        },
      ],
      labelSeq: { image: 2, file: 0 },
      updatedAt: 1,
    });
    dropSentAttachmentsFromDraft("c1", ["sent"]);
    expect(assignAttachmentLabel("c1", "image/png")).toBe("Image #3");
  });

  it("carries the label through an upload from start to done", async () => {
    let resolveUpload!: (dto: AttachmentDto) => void;
    vi.mocked(apiUploadParts).mockReturnValueOnce(
      new Promise<AttachmentDto>((res) => {
        resolveUpload = res;
      }),
    );
    const label = assignAttachmentLabel("c1", "image/png");
    const promise = startComposerDraftAttachmentUpload({
      conversationId: "c1",
      attachmentKey: "a1",
      file: testFile("x", "x.png", "image/png"),
      label,
    });
    expect(readComposerDraft("c1")?.pending[0]?.label).toBe("Image #1");
    await vi.waitFor(() => expect(apiUploadParts).toHaveBeenCalledTimes(1));
    resolveUpload(attachment("real-id"));
    await promise;
    const done = readComposerDraft("c1")?.pending[0];
    expect(done?.state).toBe("done");
    // Label survives the upload-completion patch (compose-time identity).
    expect(done?.label).toBe("Image #1");
  });
});

function attachment(id: string): AttachmentDto {
  return {
    id,
    filename: `${id}.png`,
    size: 1,
    content_type: "image/png",
    created_at: 1,
    channel_id: "c1",
    source_conversation_id: "c1",
    storage: "local",
    content_revision: 1,
    created_by_kind: "user",
    created_by_id: "local",
  };
}

function donePending(key: string, id: string) {
  return {
    key,
    filename: `${id}.png`,
    size: 1,
    contentType: "image/png",
    state: "done" as const,
    previewUrl: `blob:${id}`,
    attachment: attachment(id),
  };
}

function testFile(contents: string, name: string, type: string): File {
  const blob = new Blob([contents], { type }) as File;
  Object.defineProperty(blob, "name", { value: name });
  Object.defineProperty(blob, "lastModified", { value: 1 });
  return blob;
}

describe("pendingAttachmentsBlockSend (#task:1834)", () => {
  const item = (state: "uploading" | "done" | "error") => ({
    key: `k-${state}`,
    filename: "a.png",
    size: 1,
    contentType: "image/png",
    state,
  });

  it("does not block an empty set or an all-done set", () => {
    expect(pendingAttachmentsBlockSend([])).toBe(false);
    expect(pendingAttachmentsBlockSend([item("done"), item("done")])).toBe(false);
  });

  it("blocks while an upload is still in flight", () => {
    expect(pendingAttachmentsBlockSend([item("done"), item("uploading")])).toBe(true);
  });

  it("blocks a failed upload, which the send payload would drop silently", () => {
    expect(pendingAttachmentsBlockSend([item("error")])).toBe(true);
    expect(pendingAttachmentsBlockSend([item("done"), item("error")])).toBe(true);
  });
});
