import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalFileOpenResult } from "@silverhand/client";
import { toast } from "@/lib/toast";
import { decodeLocalFilePath, isLocalFileLink, openLocalFileLink } from "./file-link";

const files = vi.hoisted(() => ({
  openLocalFile: vi.fn<(href: string) => Promise<LocalFileOpenResult>>() as
    | ReturnType<typeof vi.fn<(href: string) => Promise<LocalFileOpenResult>>>
    | undefined,
}));

vi.mock("@/platform", () => ({ getPlatform: () => ({ files }) }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  files.openLocalFile = vi.fn();
});

describe("isLocalFileLink & decodeLocalFilePath", () => {
  it("recognizes local POSIX paths and file:/// URLs while rejecting remote or relative targets", () => {
    expect(isLocalFileLink("/Users/demo/screen.png")).toBe(true);
    expect(isLocalFileLink("~/Downloads/test.png")).toBe(true);
    expect(isLocalFileLink("file:///Users/demo/report.html#section")).toBe(true);
    expect(isLocalFileLink("file:///C:/Users/demo/report.html")).toBe(true);

    expect(isLocalFileLink("https://example.com")).toBe(false);
    expect(isLocalFileLink("//server/share/a.png")).toBe(false);
    expect(isLocalFileLink("file://server/share/a.png")).toBe(false);
    expect(isLocalFileLink("~other/Downloads/test.png")).toBe(false);
    expect(isLocalFileLink("relative/path.png")).toBe(false);
  });

  it("decodes filesystem paths without anchors and strips leading slash before Windows drives", () => {
    expect(decodeLocalFilePath("~/Downloads/my%20test.png#top")).toBe("~/Downloads/my test.png");
    expect(decodeLocalFilePath("file:///Users/demo/my%20report.html#section")).toBe(
      "/Users/demo/my report.html",
    );
    expect(decodeLocalFilePath("/Users/demo/%E5%8E%9F%20%E5%9B%BE.png")).toBe(
      "/Users/demo/原 图.png",
    );
    expect(decodeLocalFilePath("file:///C:/Users/demo/report.html#top")).toBe(
      "C:/Users/demo/report.html",
    );
  });
});

describe("openLocalFileLink", () => {
  it("forwards the full link target and stays quiet on success", async () => {
    files.openLocalFile = vi.fn().mockResolvedValueOnce({ ok: true });
    await openLocalFileLink("file:///Users/demo/report.html#section");
    expect(files.openLocalFile).toHaveBeenCalledWith("file:///Users/demo/report.html#section");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("surfaces a reason-specific error with explicit Copy path action without touching clipboard eagerly", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    files.openLocalFile = vi.fn().mockResolvedValueOnce({ ok: false, reason: "not_found" });

    await openLocalFileLink("file:///Users/demo/my%20report.html#section");

    expect(writeText).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [message, options] = vi.mocked(toast.error).mock.calls[0]!;
    expect(message).toContain("not found");
    options?.action?.onClick({ preventDefault: vi.fn() });
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("/Users/demo/my report.html");
      expect(toast.success).toHaveBeenCalledTimes(1);
    });
  });

  it("handles platforms without openLocalFile (Web / iOS) and IPC rejections", async () => {
    files.openLocalFile = undefined;
    await openLocalFileLink("/Users/demo/screen.png");
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toContain("desktop app");

    files.openLocalFile = vi.fn().mockRejectedValueOnce(new Error("ipc down"));
    await openLocalFileLink("/Users/demo/screen.png");
    expect(toast.error).toHaveBeenCalledTimes(2);
  });
});
