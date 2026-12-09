import {
  extractMessageReferences,
  rewriteShorthandReferences,
  type ShorthandResolver,
} from "@silverhand/shared/reference-markdown";

/** Handles the draft will address once sent, in order, after the same shorthand
 *  rewrite send applies. Empty when the draft addresses nobody. */
export function draftRecipients(draft: string, resolve: ShorthandResolver): string[] {
  if (!draft.includes("@") && !draft.includes("silverhand://")) return [];
  const content = rewriteShorthandReferences(draft, resolve);
  const seen = new Set<string>();
  for (const ref of extractMessageReferences(content)) seen.add(ref.handle);
  return [...seen];
}
