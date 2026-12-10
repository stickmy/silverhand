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

/** A path split for display: the path, and its `:line[:col]` suffix if any. */
export function splitFilePathLine(text: string): { path: string; line: string } {
  const line = /:\d+(?::\d+)?$/.exec(text)?.[0] ?? "";
  return { path: line ? text.slice(0, -line.length) : text, line };
}
