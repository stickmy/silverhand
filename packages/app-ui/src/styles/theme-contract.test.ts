import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, THEME_IDS, type ThemeId } from "../features/appearance/types";

const STYLES_DIR = path.resolve(import.meta.dirname);
const THEMES_DIR = path.join(STYLES_DIR, "themes");
const APP_UI_SRC = path.resolve(STYLES_DIR, "..");
const REPO_ROOT = path.resolve(APP_UI_SRC, "../../..");

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function declaredTokens(css: string): Set<string> {
  const tokens = new Set<string>();
  const clean = stripComments(css);
  for (const match of clean.matchAll(/(--[a-z0-9-]+)\s*:/g)) {
    if (match[1]) tokens.add(match[1]);
  }
  return tokens;
}

function walkFiles(dir: string, extensions: Set<string>, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "out") continue;
      walkFiles(full, extensions, out);
    } else if (
      entry.isFile() &&
      extensions.has(path.extname(entry.name)) &&
      !entry.name.includes(".test.")
    ) {
      out.push(full);
    }
  }
  return out;
}

function themeCss(id: ThemeId): string {
  return readFileSync(path.join(THEMES_DIR, `${id}.css`), "utf8");
}

function privatePrefix(id: ThemeId): string {
  return `--${id}-`;
}

describe("CSS three-layer theme architecture contract", () => {
  const globalCss = readFileSync(path.join(STYLES_DIR, "global.css"), "utf8");
  const tokensCss = readFileSync(path.join(STYLES_DIR, "tokens.css"), "utf8");

  const themeTokenSets = new Map<ThemeId, Set<string>>();
  const themePrimitiveSets = new Map<ThemeId, Set<string>>();
  for (const id of THEME_IDS) {
    const decls = declaredTokens(themeCss(id));
    themeTokenSets.set(id, decls);
    const prefix = privatePrefix(id);
    themePrimitiveSets.set(id, new Set([...decls].filter((tok) => !tok.startsWith(prefix))));
  }
  const semanticTokens = declaredTokens(tokensCss);

  it("declares the explicit sh-theme < sh-tokens < sh-app cascade in global.css", () => {
    const clean = stripComments(globalCss);
    expect(clean).toMatch(/@layer\s+sh-theme,\s*sh-tokens,\s*sh-app\s*;/);

    const themeImports = [
      ...clean.matchAll(/@import\s+"\.\/themes\/([a-z-]+)\.css"\s+layer\(sh-theme\)\s*;/g),
    ].map((m) => m[1]);
    expect(themeImports[0]).toBe(DEFAULT_APPEARANCE.theme);
    expect(new Set(themeImports)).toEqual(new Set(THEME_IDS));

    expect(clean).toMatch(/@import\s+"\.\/tokens\.css"\s+layer\(sh-tokens\)\s*;/);

    const hookFiles = readdirSync(THEMES_DIR)
      .filter((name) => name.endsWith(".hooks.css"))
      .sort();
    for (const file of hookFiles) {
      expect(clean).toContain(`@import "./themes/${file}" layer(sh-app);`);
    }
  });

  it("gives :root ownership exclusively to the default theme", () => {
    for (const id of THEME_IDS) {
      const clean = stripComments(themeCss(id));
      const hasRoot = /(^|[\s,}])\:root\b/.test(clean);
      if (id === DEFAULT_APPEARANCE.theme) {
        expect(hasRoot, `${id}.css must own :root`).toBe(true);
      } else {
        expect(hasRoot, `${id}.css must not declare :root`).toBe(false);
      }
      expect(clean).toContain(`[data-theme="${id}"]`);
    }
  });

  it("defines the exact same primitive set in every theme (no :root leaks)", () => {
    const baseline = themePrimitiveSets.get(DEFAULT_APPEARANCE.theme)!;
    expect(baseline.size).toBeGreaterThan(0);

    for (const id of THEME_IDS) {
      const current = themePrimitiveSets.get(id)!;
      const missing = [...baseline].filter((tok) => !current.has(tok)).sort();
      const extra = [...current].filter((tok) => !baseline.has(tok)).sort();
      expect({ theme: id, missing, extra }).toEqual({
        theme: id,
        missing: [],
        extra: [],
      });
    }
  });

  it("keeps theme primitives and derived semantic tokens strictly disjoint", () => {
    const allThemeTokens = new Set<string>();
    for (const set of themeTokenSets.values()) {
      for (const tok of set) allThemeTokens.add(tok);
    }
    const overlap = [...semanticTokens].filter((tok) => allThemeTokens.has(tok)).sort();
    expect(overlap).toEqual([]);
  });

  it("writes zero length primitives with explicit px units so CSS math formulas evaluate", () => {
    const violations: string[] = [];
    for (const id of THEME_IDS) {
      const clean = stripComments(themeCss(id));
      for (const match of clean.matchAll(/(--[a-z0-9-]*(?:radius|step|gap|line))\s*:\s*0\s*;/g)) {
        violations.push(`${id}.css: ${match[1]}: 0 (use 0px)`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('isolates named [data-theme="..."] rules to styles/themes/ (and sonner in bridge.css)', () => {
    const cssFiles = walkFiles(APP_UI_SRC, new Set([".css"]));
    const leaks: string[] = [];

    for (const file of cssFiles) {
      const rel = path.relative(APP_UI_SRC, file).replaceAll(path.sep, "/");
      if (rel.startsWith("styles/themes/")) continue;
      const clean = stripComments(readFileSync(file, "utf8"));
      for (const match of clean.matchAll(/\[data-theme\s*=\s*"[^"]+"\]/g)) {
        // Unlayered sonner toast overrides live in bridge.css by necessity.
        if (rel === "styles/bridge.css") continue;
        leaks.push(`${rel}: ${match[0]}`);
      }
    }

    expect(leaks).toEqual([]);
  });

  it("keeps theme hooks free of root token blocks, focus overrides, and aria coupling", () => {
    const hookFiles = readdirSync(THEMES_DIR)
      .filter((name) => name.endsWith(".hooks.css"))
      .sort();

    for (const file of hookFiles) {
      const clean = stripComments(readFileSync(path.join(THEMES_DIR, file), "utf8"));
      // No bare `[data-theme="..."] {` block in hooks (those belong in themes/<id>.css).
      expect(clean, `${file} has a bare root theme block`).not.toMatch(
        /(?:^|\})\s*\[data-theme="[^"]+"\]\s*\{/,
      );
      expect(clean, `${file} must not override --border-focus`).not.toMatch(/--border-focus\s*:/);
      expect(clean, `${file} must not couple to aria-label/aria-description`).not.toMatch(
        /\[aria-(?:label|description)/,
      );
    }
  });

  it("has no var(--defined-token, fallback) chains on tokens guaranteed by themes or tokens.css", () => {
    const guaranteed = new Set<string>(semanticTokens);
    for (const tok of themePrimitiveSets.get(DEFAULT_APPEARANCE.theme)!) {
      guaranteed.add(tok);
    }

    const files = walkFiles(APP_UI_SRC, new Set([".css", ".ts", ".tsx"]));
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(APP_UI_SRC, file).replaceAll(path.sep, "/");
      const content = file.endsWith(".css")
        ? stripComments(readFileSync(file, "utf8"))
        : readFileSync(file, "utf8");
      for (const match of content.matchAll(/var\(\s*(--[a-z0-9-]+)\s*,/g)) {
        const token = match[1];
        if (token && guaranteed.has(token)) {
          violations.push(`${rel}: var(${token}, ...)`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("has no dead tokens in themes/*.css or tokens.css", () => {
    const allDeclared = new Set<string>(semanticTokens);
    for (const set of themeTokenSets.values()) {
      for (const tok of set) allDeclared.add(tok);
    }

    const searchDirs = [
      APP_UI_SRC,
      path.join(REPO_ROOT, "apps/desktop/src"),
      path.join(REPO_ROOT, "apps/ios/src"),
    ];
    const sourceText = searchDirs
      .flatMap((dir) => walkFiles(dir, new Set([".css", ".ts", ".tsx"])))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    const dead: string[] = [];
    for (const tok of [...allDeclared].sort()) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const usagePattern = new RegExp(`(?:var\\(\\s*|[(:]\\s*|["'])${escaped}(?=[\\s,)'"/\\]])`);
      if (!usagePattern.test(sourceText)) {
        dead.push(tok);
      }
    }

    expect(dead).toEqual([]);
  });

  it("adapts code-block ground, header, border, ink, and syntax tokens inside [data-own-bubble]", () => {
    const markdownCss = stripComments(readFileSync(path.join(STYLES_DIR, "markdown.css"), "utf8"));
    const ownBubbleMatch = markdownCss.match(/\[data-own-bubble\]\s*\{([^}]*)\}/);
    expect(ownBubbleMatch, "[data-own-bubble] block must exist in markdown.css").not.toBeNull();
    const ownBubbleTokens = declaredTokens(ownBubbleMatch![1]!);

    const requiredCodeBlockTokens = [
      "--bg-island",
      "--code-block-header-bg",
      "--border-island",
      "--text-island",
      "--hljs-base",
      "--hljs-keyword",
      "--hljs-string",
      "--hljs-number",
      "--hljs-comment",
      "--hljs-meta",
      "--hljs-addition",
      "--hljs-deletion",
      "--hljs-selection-bg",
      "--hljs-selection-text",
    ];
    for (const token of requiredCodeBlockTokens) {
      expect(ownBubbleTokens.has(token), `[data-own-bubble] must override ${token}`).toBe(true);
    }
    // Mermaid viewports must stay on the page theme's diagram ground so SVGs
    // rendered for `isDarkTheme()` remain legible inline and in the lightbox.
    expect(ownBubbleTokens.has("--mermaid-diagram-bg")).toBe(false);
  });

  it("enforces a strictly ascending 4px-multiple Gestalt spacing ladder in tokens.css", () => {
    const clean = stripComments(tokensCss);
    const ladder = [
      "--space-tight",
      "--space-item",
      "--space-group",
      "--space-surface",
      "--space-section",
    ] as const;

    const values = ladder.map((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = clean.match(new RegExp(`${escaped}\\s*:\\s*(\\d+)px\\s*;`));
      expect(
        match,
        `${token} must be declared with an integer px value in tokens.css`,
      ).not.toBeNull();
      return Number(match![1]);
    });

    for (const [index, value] of values.entries()) {
      expect(
        value > 0 && value % 4 === 0,
        `${ladder[index]} (${value}px) must be a positive multiple of 4px`,
      ).toBe(true);
      if (index > 0) {
        expect(
          value,
          `${ladder[index]} (${value}px) must be strictly greater than ${ladder[index - 1]} (${values[index - 1]}px)`,
        ).toBeGreaterThan(values[index - 1]!);
      }
    }
  });

  it("derives floating and select item radii concentrically from their container radius", () => {
    const clean = stripComments(tokensCss);
    expect(clean).toMatch(
      /--floating-item-radius\s*:\s*max\(\s*0px\s*,\s*calc\(\s*var\(--floating-radius\)\s*-\s*var\(--space-tight\)\s*\)\s*\)\s*;/,
    );
    expect(clean).toMatch(
      /--select-item-radius\s*:\s*max\(\s*0px\s*,\s*calc\(\s*var\(--select-content-radius\)\s*-\s*var\(--space-tight\)\s*\)\s*\)\s*;/,
    );

    const tightMatch = clean.match(/--space-tight\s*:\s*(\d+)px\s*;/);
    expect(tightMatch).not.toBeNull();
    const inset = Number(tightMatch![1]);

    for (const id of THEME_IDS) {
      const theme = stripComments(themeCss(id));
      const floatingMatch = theme.match(/--floating-radius\s*:\s*(\d+)px\s*;/);
      const stepMatch = theme.match(/--radius-step\s*:\s*(\d+)px\s*;/);
      expect(floatingMatch, `${id}.css must declare integer px --floating-radius`).not.toBeNull();
      expect(stepMatch, `${id}.css must declare integer px --radius-step`).not.toBeNull();

      const floating = Number(floatingMatch![1]);
      const step = Number(stepMatch![1]);
      if (floating === 0) continue;

      const floatingItem = floating - inset;
      const selectItem = floating - step - inset;
      expect(
        floatingItem,
        `${id}: --floating-radius (${floating}px) minus ${inset}px inset must stay positive`,
      ).toBeGreaterThan(0);
      expect(
        selectItem,
        `${id}: --select-content-radius (${floating - step}px) minus ${inset}px inset must stay positive`,
      ).toBeGreaterThan(0);
    }
  });

  it("keeps --pane-bg opaque in every theme so tab overlays and sticky bars never bleed through", () => {
    const violations: string[] = [];
    for (const id of THEME_IDS) {
      const clean = stripComments(themeCss(id));
      for (const match of clean.matchAll(/--pane-bg\s*:\s*([^;]+);/g)) {
        const value = match[1]?.trim() ?? "";
        if (
          /\b(?:rgba|hsla|transparent)\b/i.test(value) ||
          /#[0-9a-f]{4}(?:[0-9a-f]{4})?\b/i.test(value)
        ) {
          violations.push(`${id}.css: --pane-bg: ${value}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("scopes glass frosted surfaces to menus, dropdown frames, and non-modal info popovers", () => {
    const glassHooks = stripComments(
      readFileSync(path.join(THEMES_DIR, "glass.hooks.css"), "utf8"),
    );
    // Bare `[role="listbox"]` matches inline scroll lists inside dropdowns/popovers (nested cards).
    expect(glassHooks).not.toMatch(/\[role="listbox"\]/);
    // Bare `[data-popover-frame]` sweeps modals, toolbars, and search palette into frosted glass.
    expect(glassHooks).not.toMatch(/\[data-popover-frame\](?![=])/);
    expect(glassHooks).not.toMatch(/\[data-composer-activity\]/);
  });

  it("forbids document-root (:root / html / body) :has() selectors that trigger full-page style invalidation (#task:3379)", () => {
    const cssFiles = walkFiles(APP_UI_SRC, new Set([".css"]));
    const violations: string[] = [];

    // Extract every selector prelude before `{` and inspect its leading compound
    // (before any top-level combinator outside parentheses). Attaching `:has(`
    // directly to `:root`, `html`, or `body` forces Blink to invalidate the
    // entire document on body DOM mutations (e.g. Mermaid SVG measurements).
    const readLeadingCompound = (selector: string): string => {
      let depth = 0;
      let i = 0;
      while (i < selector.length) {
        const ch = selector[i]!;
        if (ch === "(" || ch === "[") depth += 1;
        else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
        else if (depth === 0 && /[\s>+~]/.test(ch)) break;
        i += 1;
      }
      return selector.slice(0, i);
    };

    for (const file of cssFiles) {
      const rel = path.relative(APP_UI_SRC, file).replaceAll(path.sep, "/");
      const clean = stripComments(readFileSync(file, "utf8"));
      for (const match of clean.matchAll(/([^{};@]+)\{/g)) {
        const prelude = match[1]?.replace(/\s+/g, " ").trim() ?? "";
        if (!prelude || !prelude.includes(":has(")) continue;
        for (const rawSelector of prelude.split(",")) {
          const selector = rawSelector.trim();
          if (!selector) continue;
          const head = readLeadingCompound(selector);
          if (/^(?::root|html|body)(?=$|[:.[#])/i.test(head) && head.includes(":has(")) {
            violations.push(`${rel}: ${selector}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
