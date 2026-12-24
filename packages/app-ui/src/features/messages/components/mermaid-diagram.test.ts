import { afterEach, describe, expect, it } from "vitest";
import {
  clearMermaidSvgCache,
  extractMermaidSources,
  getCachedMermaidSvg,
  mermaidCacheKey,
  mermaidScrollOwnerForZoom,
  rememberMermaidSvg,
  scopeCachedMermaidSvg,
} from "./mermaid-diagram";

// The export pre-render pass (#task:1322) scans message markdown for mermaid
// fences and keys the rendered SVGs by trimmed source. Markdown's `pre` override
// looks them up by `extractText(children).trim()`, so these keys must match.
describe("extractMermaidSources (#task:1322)", () => {
  it("extracts a single fence, trimmed to the diagram source", () => {
    const md = "intro\n\n```mermaid\ngraph TD; A-->B;\n```\n\noutro";
    expect(extractMermaidSources(md)).toEqual(["graph TD; A-->B;"]);
  });

  it("is case-insensitive on the info string (```Mermaid)", () => {
    expect(extractMermaidSources("```Mermaid\ngraph TD; A-->B;\n```")).toEqual([
      "graph TD; A-->B;",
    ]);
  });

  it("extracts every mermaid fence in order", () => {
    const md =
      "```mermaid\nflowchart TD\n  A-->B\n```\n" +
      "text\n" +
      "```mermaid\nsequenceDiagram\n  A->>B: hi\n```";
    expect(extractMermaidSources(md)).toEqual([
      "flowchart TD\n  A-->B",
      "sequenceDiagram\n  A->>B: hi",
    ]);
  });

  it("ignores non-mermaid fences and inline code", () => {
    const md = "```ts\nconst x = 1;\n```\n`mermaid`";
    expect(extractMermaidSources(md)).toEqual([]);
  });

  it("skips an empty mermaid fence", () => {
    expect(extractMermaidSources("```mermaid\n\n```")).toEqual([]);
  });
});

describe("Mermaid scroll ownership (#task:2129)", () => {
  it.each([0.5, 0.75, 1, 1.5, 2, 3])(
    "keeps inline zoom %s in the document scroll owner",
    (zoom) => {
      expect(mermaidScrollOwnerForZoom(zoom)).toBe("document");
    },
  );
});

describe("Mermaid SVG cache and per-instance id scoping (#task:3379)", () => {
  afterEach(() => {
    clearMermaidSvgCache();
  });

  it("caches SVGs separately by theme and trimmed source", () => {
    const lightEntry = { baseId: "mermaid-1-svg", svg: '<svg id="mermaid-1-svg">light</svg>' };
    const darkEntry = { baseId: "mermaid-2-svg", svg: '<svg id="mermaid-2-svg">dark</svg>' };
    rememberMermaidSvg("  graph TD; A-->B;  ", false, lightEntry);
    rememberMermaidSvg("graph TD; A-->B;", true, darkEntry);

    expect(mermaidCacheKey("  graph TD; A-->B;\n", false)).toBe(
      mermaidCacheKey("graph TD; A-->B;", false),
    );
    expect(getCachedMermaidSvg("graph TD; A-->B;", false)).toEqual(lightEntry);
    expect(getCachedMermaidSvg("graph TD; A-->B;", true)).toEqual(darkEntry);
  });

  it("rewrites internal SVG id references without colliding across duplicate mounts", () => {
    const entry = {
      baseId: "mermaid-1-svg",
      svg:
        '<svg id="mermaid-1-svg"><style>#mermaid-1-svg .node{}</style>' +
        '<defs><marker id="mermaid-1-svg_arrow"/></defs>' +
        '<path marker-end="url(#mermaid-1-svg_arrow)"/></svg>',
    };
    const scoped = scopeCachedMermaidSvg(entry, "mermaid-19-svg");
    expect(scoped).toContain('id="mermaid-19-svg"');
    expect(scoped).toContain("#mermaid-19-svg .node");
    expect(scoped).toContain('id="mermaid-19-svg_arrow"');
    expect(scoped).toContain("url(#mermaid-19-svg_arrow)");
    expect(scoped).not.toContain("mermaid-1-svg");
  });

  it("evicts the least-recently-used entry once the cache exceeds its cap", () => {
    for (let i = 0; i < 33; i += 1) {
      rememberMermaidSvg(`graph TD; A-->N${i};`, false, {
        baseId: `mermaid-${i}-svg`,
        svg: `<svg id="mermaid-${i}-svg"/>`,
      });
    }
    expect(getCachedMermaidSvg("graph TD; A-->N0;", false)).toBeNull();
    expect(getCachedMermaidSvg("graph TD; A-->N1;", false)).not.toBeNull();
    expect(getCachedMermaidSvg("graph TD; A-->N32;", false)).not.toBeNull();
  });
});
