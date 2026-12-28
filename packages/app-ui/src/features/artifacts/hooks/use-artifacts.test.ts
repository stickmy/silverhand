import { describe, expect, it, vi } from "vitest";
import type { ArtifactCommentsPageDto } from "@silverhand/shared";
import { ApiError } from "@/lib/api";
import { describeArtifactErrorDetail } from "../components/artifact-composer-primitives";
import { deriveAnchorPinnedVersion } from "../components/channel-artifact-tab";
import { fetchAllArtifactComments } from "./use-artifacts";

function makeComment(seq: number) {
  return {
    id: `cmt_${seq}`,
    artifact_id: "art_1",
    comment_seq: seq,
    version: 1,
    parent_comment_id: null,
    review_id: null,
    anchor: null,
    body: `comment ${seq}`,
    attachment_ids: [],
    state: "published" as const,
    status: "open" as const,
    author: { kind: "user" as const, id: "u1", name: "shiki" },
    resolved_by: null,
    resolved_at: null,
    resolved_version: null,
    created_at: 1000 + seq,
    updated_at: 1000 + seq,
  };
}

describe("fetchAllArtifactComments", () => {
  it("fetches every page until has_more is false and merges comments in order", async () => {
    const fetchPage = vi
      .fn<(url: string) => Promise<ArtifactCommentsPageDto>>()
      .mockResolvedValueOnce({
        artifact_id: "art_1",
        artifact_number: 1,
        current_version: 2,
        comments: [makeComment(1), makeComment(2)],
        drafts: [],
        open_comment_count: 3,
        following: true,
        has_more: true,
        next_after_seq: 2,
      })
      .mockResolvedValueOnce({
        artifact_id: "art_1",
        artifact_number: 1,
        current_version: 2,
        comments: [makeComment(3)],
        drafts: [],
        open_comment_count: 3,
        following: true,
        has_more: false,
        next_after_seq: null,
      });

    const page = await fetchAllArtifactComments("art_1", fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenNthCalledWith(1, "/api/artifacts/art_1/comments");
    expect(fetchPage).toHaveBeenNthCalledWith(2, "/api/artifacts/art_1/comments?after_seq=2");
    expect(page.comments.map((c) => c.comment_seq)).toEqual([1, 2, 3]);
    expect(page.has_more).toBe(false);
    expect(page.next_after_seq).toBeNull();
  });

  it("stops if next_after_seq fails to advance", async () => {
    const fetchPage = vi
      .fn<(url: string) => Promise<ArtifactCommentsPageDto>>()
      .mockResolvedValue({
        artifact_id: "art_1",
        artifact_number: 1,
        current_version: 1,
        comments: [makeComment(1)],
        drafts: [],
        open_comment_count: 1,
        following: false,
        has_more: true,
        next_after_seq: 1,
      });

    const page = await fetchAllArtifactComments("art_1", fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(page.has_more).toBe(false);
  });
});

describe("deriveAnchorPinnedVersion", () => {
  it("pins to latest during anchor session, holds across remote version updates, and releases when session ends", () => {
    // Idle on v1 -> no pin.
    const idle = deriveAnchorPinnedVersion({
      selectedVersion: null,
      currentPinnedVersion: null,
      hasActiveAnchorSession: false,
      latestVersion: 1,
    });
    expect(idle).toBeNull();

    // Anchor opens while on v1 -> captures v1 immediately.
    const pinnedOnOpen = deriveAnchorPinnedVersion({
      selectedVersion: null,
      currentPinnedVersion: idle,
      hasActiveAnchorSession: true,
      latestVersion: 1,
    });
    expect(pinnedOnOpen).toBe(1);

    // Remote push advances latestVersion to 2 while anchoring -> stays pinned at 1.
    const heldDuringPush = deriveAnchorPinnedVersion({
      selectedVersion: null,
      currentPinnedVersion: pinnedOnOpen,
      hasActiveAnchorSession: true,
      latestVersion: 2,
    });
    expect(heldDuringPush).toBe(1);

    // Popover & pending anchor both close -> releases pin back to null (follows latest v2).
    const released = deriveAnchorPinnedVersion({
      selectedVersion: null,
      currentPinnedVersion: heldDuringPush,
      hasActiveAnchorSession: false,
      latestVersion: 2,
    });
    expect(released).toBeNull();

    // Explicit historical version selection -> never pins separately.
    expect(
      deriveAnchorPinnedVersion({
        selectedVersion: 1,
        currentPinnedVersion: null,
        hasActiveAnchorSession: true,
        latestVersion: 2,
      }),
    ).toBeNull();
  });
});

describe("describeArtifactErrorDetail", () => {
  it("returns only the error detail without duplicating an action prefix", () => {
    const detail = describeArtifactErrorDetail(
      new ApiError(500, "Internal Server Error", JSON.stringify({ error: "database locked" })),
    );
    expect(detail).toBe("database locked");

    const statusFallback = describeArtifactErrorDetail(
      new ApiError(503, "Service Unavailable", ""),
    );
    expect(statusFallback).toBe("HTTP 503 Service Unavailable");
  });
});
