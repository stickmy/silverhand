const ARTIFACT_REF_RE = /(?<![A-Za-z0-9_])#artifact:([1-9]\d*)(?![A-Za-z0-9_])/g;

/**
 * Extracts unique `#artifact:<n>` numbers referenced in prose outside fenced
 * code blocks, inline code spans, and markdown link destinations. Preserves
 * first-appearance order.
 */
export function extractArtifactNumbers(markdown: string, limit = 6): number[] {
  if (!markdown || !markdown.includes("#artifact:")) {
    return [];
  }

  // Strip fenced code blocks (``` or ~~~) first so literal examples don't spawn cards.
  const withoutFences = markdown.replace(
    /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g,
    "$1",
  );
  // Strip inline code spans (`...`, ``...``).
  const withoutInlineCode = withoutFences.replace(/(`+)[^`]*?\1/g, " ");
  // Strip link URLs `](...)` so a URL containing `#artifact:1` doesn't double-trigger.
  const prose = withoutInlineCode.replace(/\]\([^)\n]*\)/g, "]");

  const out: number[] = [];
  const seen = new Set<number>();
  for (const match of prose.matchAll(ARTIFACT_REF_RE)) {
    const num = Number(match[1]);
    if (!Number.isSafeInteger(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    out.push(num);
    if (out.length >= limit) break;
  }
  return out;
}
