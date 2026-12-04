import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const iosDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appUiDir = resolve(iosDir, "../../packages/app-ui");
const appUiRequire = createRequire(resolve(appUiDir, "package.json"));
const glyphsCatalogDir = resolve(iosDir, "ios/App/App/Assets.xcassets/Glyphs");
const iconsEntry = resolve(appUiDir, "src/icons/index.ts");

const NAMESPACE_CONTENTS_JSON = `${JSON.stringify(
  {
    info: {
      author: "xcode",
      version: 1,
    },
    properties: {
      "provides-namespace": true,
    },
  },
  null,
  2,
)}\n`;

const IMAGESET_CONTENTS_JSON = `${JSON.stringify(
  {
    images: [
      {
        filename: "icon.svg",
        idiom: "universal",
      },
    ],
    info: {
      author: "xcode",
      version: 1,
    },
    properties: {
      "preserves-vector-representation": true,
      "template-rendering-intent": "template",
    },
  },
  null,
  2,
)}\n`;

export function normalizeGlyphSvg(rawMarkup) {
  let normalized = rawMarkup
    .replace(/\s+class="[^"]*"/g, "")
    .replace(/\s+style="[^"]*"/g, "")
    .replace(/\s+aria-hidden="true"/g, "")
    .replaceAll("currentColor", "#000000");

  const clipIds = new Map();
  normalized = normalized.replace(/<clipPath id="([^"]+)"/g, (_match, rawId) => {
    let nextId = clipIds.get(rawId);
    if (!nextId) {
      nextId = `clip_${clipIds.size}`;
      clipIds.set(rawId, nextId);
    }
    return `<clipPath id="${nextId}"`;
  });

  for (const [rawId, nextId] of clipIds) {
    normalized = normalized.replaceAll(`url(#${rawId})`, `url(#${nextId})`);
  }

  return `${normalized}\n`;
}

export async function renderCanonicalGlyphCatalog() {
  const server = await createServer({
    root: appUiDir,
    logLevel: "silent",
    appType: "custom",
    ssr: {
      external: ["react", "react-dom", "lucide"],
    },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
    },
  });

  try {
    const reactModule = appUiRequire("react");
    const reactDomServer = appUiRequire("react-dom/server");
    const iconsModule = await server.ssrLoadModule(iconsEntry);

    const catalog = new Map();
    for (const exported of Object.values(iconsModule)) {
      if (
        typeof exported !== "object" ||
        exported === null ||
        !("displayName" in exported) ||
        typeof exported.displayName !== "string" ||
        exported.displayName.length === 0
      ) {
        continue;
      }

      const markup = reactDomServer.renderToStaticMarkup(
        reactModule.createElement(exported, { size: 20 }),
      );
      catalog.set(exported.displayName, normalizeGlyphSvg(markup));
    }

    return new Map([...catalog.entries()].sort(([a], [b]) => a.localeCompare(b)));
  } finally {
    await server.close();
  }
}

function writeIfChanged(filePath, content) {
  if (existsSync(filePath) && readFileSync(filePath, "utf8") === content) {
    return false;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
  return true;
}

export async function syncGlyphCatalog({ check = false } = {}) {
  const catalog = await renderCanonicalGlyphCatalog();
  const expectedDirs = new Set([...catalog.keys()].map((name) => `${name}.imageset`));
  const drift = [];

  if (check) {
    const namespacePath = join(glyphsCatalogDir, "Contents.json");
    if (
      !existsSync(namespacePath) ||
      readFileSync(namespacePath, "utf8") !== NAMESPACE_CONTENTS_JSON
    ) {
      drift.push("Glyphs/Contents.json");
    }

    for (const [name, svg] of catalog) {
      const dir = join(glyphsCatalogDir, `${name}.imageset`);
      const contentsPath = join(dir, "Contents.json");
      const svgPath = join(dir, "icon.svg");
      if (
        !existsSync(contentsPath) ||
        readFileSync(contentsPath, "utf8") !== IMAGESET_CONTENTS_JSON
      ) {
        drift.push(`Glyphs/${name}.imageset/Contents.json`);
      }
      if (!existsSync(svgPath) || readFileSync(svgPath, "utf8") !== svg) {
        drift.push(`Glyphs/${name}.imageset/icon.svg`);
      }
    }

    if (existsSync(glyphsCatalogDir)) {
      for (const entry of readdirSync(glyphsCatalogDir, { withFileTypes: true })) {
        if (entry.isDirectory() && !expectedDirs.has(entry.name)) {
          drift.push(`unexpected Glyphs/${entry.name}`);
        }
      }
    }

    return { count: catalog.size, drift };
  }

  mkdirSync(glyphsCatalogDir, { recursive: true });
  writeIfChanged(join(glyphsCatalogDir, "Contents.json"), NAMESPACE_CONTENTS_JSON);

  for (const [name, svg] of catalog) {
    const dir = join(glyphsCatalogDir, `${name}.imageset`);
    writeIfChanged(join(dir, "Contents.json"), IMAGESET_CONTENTS_JSON);
    writeIfChanged(join(dir, "icon.svg"), svg);
  }

  for (const entry of readdirSync(glyphsCatalogDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !expectedDirs.has(entry.name)) {
      rmSync(join(glyphsCatalogDir, entry.name), { recursive: true, force: true });
    }
  }

  return { count: catalog.size, drift: [] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const result = await syncGlyphCatalog({ check });
  if (check && result.drift.length > 0) {
    console.error(
      `iOS SVG glyph catalog out of sync (${result.drift.length} entries): ${result.drift.slice(0, 8).join(", ")}`,
    );
    process.exit(1);
  }
}
