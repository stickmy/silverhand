import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactDetailDto } from "@silverhand/shared";

const mockApi = vi.fn();
const mockFetchArtifactFileBytes = vi.fn();
const mockSaveAttachment = vi.fn();

vi.mock("@/lib/api", () => ({
  api: (...args: unknown[]) => mockApi(...args),
  fetchArtifactFileBytes: (...args: unknown[]) => mockFetchArtifactFileBytes(...args),
}));

vi.mock("@/platform", () => ({
  getPlatform: () => ({
    files: {
      saveAttachment: (...args: unknown[]) => mockSaveAttachment(...args),
    },
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { saveArtifactToDisk } from "./save-artifact";

describe("saveArtifactToDisk", () => {
  beforeEach(() => {
    mockApi.mockReset();
    mockFetchArtifactFileBytes.mockReset();
    mockSaveAttachment.mockReset().mockResolvedValue({ ok: true });
  });

  it("uses historical version entry_path and file_count when downloading a single-file older version of a bundle", async () => {
    mockFetchArtifactFileBytes.mockResolvedValue({
      bytes: new TextEncoder().encode("# Old spec"),
      contentType: "text/markdown",
    });

    const detail: Pick<
      ArtifactDetailDto,
      "id" | "title" | "current_version" | "entry_path" | "file_count" | "versions"
    > = {
      id: "art_1",
      title: "Report",
      current_version: 2,
      entry_path: "index.html",
      file_count: 3,
      versions: [
        {
          version: 2,
          entry_path: "index.html",
          kind: "bundle",
          note: "bundle",
          file_count: 3,
          total_bytes: 500,
          created_by: { kind: "agent", id: "a1", name: "Shannon" },
          created_at: 2000,
        },
        {
          version: 1,
          entry_path: "spec.md",
          kind: "markdown",
          note: "initial",
          file_count: 1,
          total_bytes: 10,
          created_by: { kind: "agent", id: "a1", name: "Shannon" },
          created_at: 1000,
        },
      ],
    };

    await saveArtifactToDisk(detail, 1);

    expect(mockApi).not.toHaveBeenCalled();
    expect(mockFetchArtifactFileBytes).toHaveBeenCalledWith("art_1", 1, "spec.md");
    expect(mockSaveAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "Report.md" }),
    );
  });

  it("packages a historical multi-file version into a zip even when latest is a single file", async () => {
    mockApi.mockResolvedValue({
      id: "art_2",
      artifact_number: 2,
      title: "Prototype",
      current_version: 2,
      entry_path: "summary.md",
      file_count: 1,
      versions: [
        { version: 1, entry_path: "index.html", file_count: 2 },
        { version: 2, entry_path: "summary.md", file_count: 1 },
      ],
      files_version: 1,
      files: [
        { rel_path: "index.html", content_type: "text/html", size: 5, sha256: "a" },
        { rel_path: "app.js", content_type: "application/javascript", size: 5, sha256: "b" },
      ],
    });
    mockFetchArtifactFileBytes.mockResolvedValue({
      bytes: new TextEncoder().encode("hello"),
      contentType: "text/plain",
    });

    await saveArtifactToDisk(
      {
        id: "art_2",
        title: "Prototype",
        current_version: 2,
        entry_path: "summary.md",
        file_count: 1,
      },
      1,
    );

    expect(mockApi).toHaveBeenCalledWith("/api/artifacts/art_2?version=1");
    expect(mockFetchArtifactFileBytes).toHaveBeenCalledTimes(2);
    expect(mockSaveAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "Prototype.zip" }),
    );
  });
});
