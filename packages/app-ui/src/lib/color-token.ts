/** Reads a colour token as a string native code can parse (`#rrggbb`,
 *  `rgb()`, `rgba()`), whatever formula the token is written with.
 *
 *  `getPropertyValue("--border")` returns a token's declared text, so a derived
 *  token (`color-mix(…)`, styles/tokens.css) would reach iOS unparsed. A probe
 *  resolves it the way the page paints it, and the `color(srgb …)` form that
 *  colour mixing computes to is rewritten as `rgba()`. */
export function readColorToken(name: string, fallback: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return fallback;
  }
  const declared = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!declared) return fallback;
  const probe = colorProbe();
  probe.style.color = "";
  probe.style.color = `var(${name})`;
  const resolved = probe.style.color ? getComputedStyle(probe).color.trim() : "";
  if (resolved && !resolved.startsWith("var(")) {
    return toLegacyColor(resolved);
  }
  // Environments without full CSS variable resolution on computed color (jsdom)
  // still expose literal values when set directly on `:root`.
  if (!declared.includes("var(") && !declared.includes("color-mix(")) {
    return toLegacyColor(declared);
  }
  return fallback;
}

/** `color(srgb r g b / a)` (0–1 channels) → `rgba(r, g, b, a)` (0–255);
 *  anything else is returned as is. */
export function toLegacyColor(value: string): string {
  const match =
    /^color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.e+-]+))?\)$/.exec(value);
  if (!match) return value;
  const channel = (v: string | undefined) => Math.round(Math.min(1, Math.max(0, Number(v))) * 255);
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  return `rgba(${channel(match[1])}, ${channel(match[2])}, ${channel(match[3])}, ${alpha})`;
}

let probe: HTMLElement | null = null;

function colorProbe(): HTMLElement {
  if (probe?.isConnected && probe.parentNode === document.documentElement) return probe;
  probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.display = "none";
  // A child of <html>, not <body>, so it inherits only the root's tokens.
  document.documentElement.appendChild(probe);
  return probe;
}
