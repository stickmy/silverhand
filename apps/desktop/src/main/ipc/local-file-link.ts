import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isSafeOpenExtension } from "@silverhand/shared";
import type { LocalFileOpenResult } from "@silverhand/client";

const HTML_EXT_RE = /\.html?$/i;

export interface ParsedLocalFileLink {
  path: string;
  hash: string;
}

/**
 * Parses a chat local-file link (`file:///...`, a single-slash POSIX absolute
 * path `/...`, or a home-relative `~/...` path) into a decoded filesystem path
 * and optional `#fragment`.
 *
 * Fail-closed gates:
 * - Rejects non-strings, NUL bytes, relative paths, `~otheruser/...`,
 *   protocol-relative (`//...`), remote `file://host/...` URLs (prevents
 *   SMB/UNC credential leaks), query strings, and malformed percent-encoding.
 */
export function parseLocalFileHref(
  href: unknown,
  homeDir: string = homedir(),
): ParsedLocalFileLink | null {
  if (typeof href !== "string" || href.length === 0 || href.includes("\0")) {
    return null;
  }
  if (href.startsWith("~/")) {
    if (!homeDir || homeDir.includes("\0")) {
      return null;
    }
    try {
      const url = new URL("/" + href.slice(2), "file:///");
      if (url.protocol !== "file:" || url.host !== "" || url.search !== "") {
        return null;
      }
      const subPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (!subPath || subPath.includes("\0")) {
        return null;
      }
      return { path: join(homeDir, subPath), hash: url.hash };
    } catch {
      return null;
    }
  }
  if (!/^(?:file:\/\/\/|\/(?!\/))/i.test(href)) {
    return null;
  }
  try {
    const url = new URL(href, "file:///");
    if (url.protocol !== "file:" || url.host !== "" || url.search !== "") {
      return null;
    }
    const decodedPath = fileURLToPath(url);
    if (!decodedPath || decodedPath.includes("\0")) {
      return null;
    }
    return { path: decodedPath, hash: url.hash };
  } catch {
    return null;
  }
}

export interface LocalFileOpenIo {
  homedir: () => string;
  realpath: (path: string) => Promise<string>;
  stat: (path: string) => Promise<{ isFile: () => boolean }>;
  /** Hand a regular file path to the OS default viewer; returns "" on success. */
  openPath: (path: string) => Promise<string>;
  /** Hand a fresh `file:///...#fragment` URL to the OS browser for HTML anchors. */
  openExternalUrl: (url: string) => Promise<void>;
}

const defaultIo: LocalFileOpenIo = {
  homedir: () => homedir(),
  realpath: (p) => realpath(p),
  stat: (p) => stat(p),
  openPath: () => Promise.resolve("not_wired"),
  openExternalUrl: () => Promise.reject(new Error("not_wired")),
};

/**
 * Safely opens a local file referenced from a chat message on this machine.
 *
 * Security invariants (independent of directory location):
 * 1. Strict local URL / POSIX absolute path parsing (no remote hosts, no UNC,
 *    no query strings).
 * 2. Canonical `realpath` + `stat.isFile()` rejects missing files, directories,
 *    macOS `.app` bundles, sockets, and FIFOs.
 * 3. `isSafeOpenExtension` is checked on the RESOLVED canonical path so a
 *    symlink (`safe.png -> evil.command`) cannot bypass the allowlist.
 * 4. Never reads or returns file bytes to the renderer.
 * 5. Preserves `#fragment` only for HTML/HTM documents via a freshly built
 *    `file://` URL; all other safe files open via `shell.openPath`.
 */
export async function openLocalFile(
  href: unknown,
  io: Partial<LocalFileOpenIo> = {},
): Promise<LocalFileOpenResult> {
  const deps: LocalFileOpenIo = { ...defaultIo, ...io };
  const parsed = parseLocalFileHref(href, deps.homedir());
  if (!parsed) {
    return { ok: false, reason: "invalid_path" };
  }

  let canonical: string;
  try {
    canonical = await deps.realpath(parsed.path);
  } catch {
    return { ok: false, reason: "not_found" };
  }

  let fileStat: { isFile: () => boolean };
  try {
    fileStat = await deps.stat(canonical);
  } catch {
    return { ok: false, reason: "not_found" };
  }
  if (!fileStat.isFile()) {
    return { ok: false, reason: "not_a_file" };
  }

  if (!isSafeOpenExtension(canonical)) {
    return { ok: false, reason: "unsafe_extension" };
  }

  try {
    if (parsed.hash && HTML_EXT_RE.test(canonical)) {
      const target = pathToFileURL(canonical);
      target.hash = parsed.hash;
      await deps.openExternalUrl(target.href);
      return { ok: true };
    }
    const openErr = await deps.openPath(canonical);
    if (openErr) {
      return { ok: false, reason: "open_failed" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "open_failed" };
  }
}
