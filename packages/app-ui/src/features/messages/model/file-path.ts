/**
 * Whether inline code is a bare file path (`src/app.tsx`, `/etc/hosts`,
 * `~/notes.md`). Needs a slash and a final segment with an extension, or an
 * absolute/home root; whitespace or a URL scheme rules it out.
 */
export function looksLikeFilePath(text: string): boolean {
  if (text.length < 3 || text.length > 260 || /\s/.test(text)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return false;
  if (!text.includes("/")) return false;
  if (!/^[\w.~@/+-]+(?::\d+(?::\d+)?)?$/.test(text)) return false;
  const rooted = text.startsWith("/") || text.startsWith("~/") || text.startsWith("./");
  const last =
    text
      .replace(/:\d+(?::\d+)?$/, "")
      .split("/")
      .pop() ?? "";
  return rooted || /\.[a-z0-9]{1,8}$/i.test(last);
}

const SHOWN_MAX = 36;

/**
 * How a path reads in prose, on one unbroken line: whole when short, else
 * `…/` and its last segment (cut from the left when long), with the
 * `:line[:col]` suffix apart. The title and the copy keep the full path.
 */
export function filePathLabel(text: string): { shown: string; line: string } {
  const line = /:\d+(?::\d+)?$/.exec(text)?.[0] ?? "";
  const path = line ? text.slice(0, -line.length) : text;
  if (path.length <= SHOWN_MAX) return { shown: path, line };
  const last = path.split("/").pop() ?? path;
  return { shown: `…${last.length > SHOWN_MAX ? last.slice(-SHOWN_MAX) : `/${last}`}`, line };
}
