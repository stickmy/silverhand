export const INLINE_REF_HOVER_CLASS = "transition-colors hover:text-accent-hover";

/** A mention takes the body ink, not accent, so accent stays with status and
 *  primary actions. Shared with the static copy (screenshots, export) so both
 *  read identically. */
export const MENTION_INK_CLASS =
  "rounded-(--chip-radius) px-1 -mx-0.5 font-semibold text-text-primary";

/** The live chip's hover cue is an underline, matching the always-underlined
 *  mention in the own bubble. */
export const MENTION_CHIP_CLASS =
  `${MENTION_INK_CLASS} decoration-current/40 underline-offset-2 hover:underline ` +
  "focus-visible:bg-bg-hover focus-visible:outline-none";

/** The `@` sits in muted ink so a mention stays distinct from bold body text
 *  without spending a hue. */
export const MENTION_AT_CLASS = "text-text-muted";
