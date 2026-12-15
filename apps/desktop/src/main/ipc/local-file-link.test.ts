import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalFile, parseLocalFileHref } from "./local-file-link.js";
import { registerSurfaceIpcHandlers } from "./surface-ipc.js";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const openPath = vi.hoisted(() => vi.fn(async (_path: string) => ""));
vi.mock("electron", () => ({ shell: { openExternal, openPath } }));
vi.mock("../shell/menu-bar.js", () => ({ setMenuBarUnread: vi.fn() }));

describe("parseLocalFileHref", () => {
  it("accepts POSIX absolute paths and local file:/// URLs, preserving fragments", () => {
    expect(parseLocalFileHref("/tmp/screen.png")).toEqual({
      path: "/tmp/screen.png",
      hash: "",
    });
    expect(parseLocalFileHref("file:///tmp/my%20report.html#section")).toEqual({
      path: "/tmp/my report.html",
      hash: "#section",
    });
    expect(parseLocalFileHref("~/Downloads/test.png", "/Users/demo")).toEqual({
      path: "/Users/demo/Downloads/test.png",
      hash: "",
    });
    expect(parseLocalFileHref("~/Downloads/my%20report.html#top", "/Users/demo")).toEqual({
      path: "/Users/demo/Downloads/my report.html",
      hash: "#top",
    });
  });

  it("rejects remote hosts, UNC/protocol-relative, relative paths, queries, and bad encoding", () => {
    for (const bad of [
      "",
      "https://example.com",
      "file://server/share/doc.pdf",
      "//server/share/doc.pdf",
      "~other/Downloads/test.png",
      "~/",
      "./relative.png",
      "../escape.png",
      "relative.png",
      "/tmp/report.html?x=1",
      "/tmp/%zz.png",
      "/tmp/bad\0.png",
      null,
      123,
    ]) {
      expect(parseLocalFileHref(bad), String(bad)).toBeNull();
    }
  });
});

describe("openLocalFile and shell:openLocalFile IPC", () => {
  let root: string;
  const handlers = new Map<string, Parameters<IpcMain["handle"]>[1]>();

  function invoke(href: unknown, channel = "shell:openLocalFile") {
    return handlers.get(channel)?.({} as IpcMainInvokeEvent, href);
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "silverhand-local-file-")));
    handlers.clear();
    registerSurfaceIpcHandlers({
      handle: (name, handler) => handlers.set(name, handler),
      on: vi.fn(),
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    openExternal.mockClear();
    openPath.mockClear();
  });

  it("opens safe regular files anywhere on disk via openPath and preserves HTML fragments via openExternal", async () => {
    const image = join(root, "原 图.png");
    const report = join(root, "report.html");
    const note = join(root, "notes.md");
    writeFileSync(image, "png");
    writeFileSync(report, "<h2 id='section'>Report</h2>");
    writeFileSync(note, "# Notes");

    expect(await invoke(encodeURI(image))).toEqual({ ok: true });
    expect(await invoke(pathToFileURL(report).href + "#section")).toEqual({ ok: true });
    expect(await invoke(pathToFileURL(note).href + "#L10-L20")).toEqual({ ok: true });

    expect(openPath.mock.calls).toEqual([[image], [note]]);
    expect(openExternal.mock.calls).toEqual([[pathToFileURL(report).href + "#section"]]);
  });

  it("allows symlinks to safe files but blocks symlinks targeting unsafe extensions", async () => {
    const safeTarget = join(root, "real.png");
    const safeAlias = join(root, "alias.png");
    const unsafeTarget = join(root, "evil.command");
    const disguisedAlias = join(root, "disguised.png");
    writeFileSync(safeTarget, "png");
    writeFileSync(unsafeTarget, "#!/bin/sh");
    symlinkSync(safeTarget, safeAlias);
    symlinkSync(unsafeTarget, disguisedAlias);

    expect(await invoke(safeAlias)).toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledWith(safeTarget);

    expect(await invoke(disguisedAlias)).toEqual({ ok: false, reason: "unsafe_extension" });
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("returns structured refusal reasons for missing files, directories, unsafe extensions, and OS errors", async () => {
    const unsafeFile = join(root, "run.command");
    const svgFile = join(root, "vector.svg");
    const dirNamedPng = join(root, "folder.png");
    const validPng = join(root, "ok.png");
    writeFileSync(unsafeFile, "");
    writeFileSync(svgFile, "<svg/>");
    mkdirSync(dirNamedPng);
    writeFileSync(validPng, "png");

    expect(await invoke(join(root, "missing.png"))).toEqual({ ok: false, reason: "not_found" });
    expect(await invoke(dirNamedPng)).toEqual({ ok: false, reason: "not_a_file" });
    expect(await invoke(unsafeFile)).toEqual({ ok: false, reason: "unsafe_extension" });
    expect(await invoke(svgFile)).toEqual({ ok: false, reason: "unsafe_extension" });
    expect(await invoke("file://remote-host" + validPng)).toEqual({
      ok: false,
      reason: "invalid_path",
    });

    openPath.mockResolvedValueOnce("No associated application");
    expect(await invoke(validPng)).toEqual({ ok: false, reason: "open_failed" });

    expect(
      await openLocalFile("~/Downloads/test.png", {
        homedir: () => root,
        openPath: async (p) => {
          openPath(p);
          return "";
        },
        openExternalUrl: async () => {},
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    const downloads = join(root, "Downloads");
    mkdirSync(downloads, { recursive: true });
    const homePng = join(downloads, "test.png");
    writeFileSync(homePng, "png");
    expect(
      await openLocalFile("~/Downloads/test.png", {
        homedir: () => root,
        openPath: async (p) => {
          openPath(p);
          return "";
        },
        openExternalUrl: async () => {},
      }),
    ).toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledWith(homePng);

    expect(
      await openLocalFile(pathToFileURL(validPng).href, {
        openPath: async () => {
          throw new Error("boom");
        },
        openExternalUrl: async () => {},
      }),
    ).toEqual({ ok: false, reason: "open_failed" });
  });

  it("keeps shell:openExternal strictly HTTP(S)-only", async () => {
    await invoke("file:///tmp/test.png", "shell:openExternal");
    await invoke("/tmp/test.png", "shell:openExternal");
    await invoke("https://example.org", "shell:openExternal");
    expect(openExternal.mock.calls).toEqual([["https://example.org"]]);
  });
});
