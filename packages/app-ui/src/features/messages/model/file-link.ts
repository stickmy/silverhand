import type { LocalFileOpenReason } from "@silverhand/client";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { getPlatform } from "@/platform";

/**
 * Matches local filesystem link targets authored in Markdown:
 * - POSIX absolute paths (`/Users/...`), excluding protocol-relative (`//...`).
 * - Home-relative paths (`~/...`).
 * - Local `file:///` URLs (empty host only; rejects `file://server/...`).
 */
export function isLocalFileLink(href: string): boolean {
  return /^(?:file:\/\/\/|\/(?!\/)|~\/)/i.test(href);
}

/**
 * Decodes a local file link into a displayable / copyable filesystem path
 * without any `#fragment` or `?query` suffix. Falls back to the raw input
 * if percent-decoding fails.
 */
export function decodeLocalFilePath(href: string): string {
  if (href.startsWith("~/")) {
    const withoutSuffix = href.replace(/[?#].*$/, "");
    try {
      return decodeURIComponent(withoutSuffix);
    } catch {
      return withoutSuffix;
    }
  }
  try {
    const url = new URL(href, "file:///");
    const decoded = decodeURIComponent(url.pathname);
    // Strip leading slash before a Windows drive letter (`file:///C:/foo` → `C:/foo`).
    return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
  } catch {
    return href.replace(/^file:\/\//i, "").replace(/[?#].*$/, "");
  }
}

export function describeLocalFileOpenFailure(reason: LocalFileOpenReason): string {
  switch (reason) {
    case "not_found":
      return t("messages.localFileNotFound");
    case "unsafe_extension":
      return t("messages.localFileUnsafeType");
    case "not_a_file":
      return t("messages.localFileNotAFile");
    case "unsupported_platform":
      return t("messages.localFileDesktopOnly");
    case "invalid_path":
    case "open_failed":
      return t("messages.localFileOpenFailed");
  }
}

/**
 * Attempts to open a local file link via the Desktop main-process safety seam.
 * On any refusal (missing file, remote-machine path, unsafe extension, or
 * non-desktop host), surfaces an honest localized error with an explicit
 * Copy path action — never silently swallows the click and never mutates the
 * clipboard without user action.
 */
export async function openLocalFileLink(href: string): Promise<void> {
  const { openLocalFile } = getPlatform().files;
  let reason: LocalFileOpenReason = "unsupported_platform";
  if (openLocalFile) {
    try {
      const result = await openLocalFile(href);
      if (result.ok) {
        return;
      }
      reason = result.reason;
    } catch {
      reason = "open_failed";
    }
  }
  const copyablePath = decodeLocalFilePath(href);
  toast.error(describeLocalFileOpenFailure(reason), {
    action: {
      label: t("messages.copyPath"),
      onClick: () => {
        void navigator.clipboard
          .writeText(copyablePath)
          .then(() => {
            toast.success(t("messages.copied"));
          })
          .catch(() => {
            toast.error(t("common.copyFailed"));
          });
      },
    },
  });
}
