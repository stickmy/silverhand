import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tsx = readFileSync(new URL("./message-row-content.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./message-row-content.css", import.meta.url), "utf8");

describe("MessageRowContent end-alignment structural fence", () => {
  it('mirrors every flex row section inside [data-message-column][data-align="end"]', () => {
    const stripComments = (raw: string) =>
      raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const cleanTsx = stripComments(tsx);
    const cleanCss = stripComments(css);

    // Every direct flex row section under [data-message-column] (other than
    // [data-message-body], which delegates own-message alignment to its inner
    // ml-auto [data-own-bubble] and [data-attachment-list]) must be covered by
    // an explicit [data-message-column][data-align="end"] rule in CSS.
    const rowAttrs = [...cleanTsx.matchAll(/<(?:header|div)\s+(data-[a-z-]+)\b/g)]
      .map((m) => m[1]!)
      .filter(
        (attr) =>
          attr !== "data-message-column" &&
          attr !== "data-message-body" &&
          attr !== "data-own-bubble",
      );

    expect(rowAttrs).toContain("data-message-header");
    expect(rowAttrs).toContain("data-adornment-row");

    for (const attr of new Set(rowAttrs)) {
      expect(cleanCss, `${attr} must have an explicit [data-align="end"] rule`).toContain(
        `[${attr}]`,
      );
    }
  });
});
