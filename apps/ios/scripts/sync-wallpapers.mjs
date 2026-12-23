import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const iosDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appUiWallpapersDir = resolve(iosDir, "../../packages/app-ui/src/assets/wallpapers");
const wallpapersCatalogDir = resolve(iosDir, "ios/App/App/Assets.xcassets/Wallpapers");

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
        filename: "tile.svg",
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

function readCanonicalWallpapers() {
  const catalog = new Map();
  if (!existsSync(appUiWallpapersDir)) {
    return catalog;
  }

  for (const entry of readdirSync(appUiWallpapersDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".svg")) {
      continue;
    }
    const id = basename(entry.name, ".svg");
    const svg = readFileSync(join(appUiWallpapersDir, entry.name), "utf8");
    catalog.set(id, svg);
  }

  return new Map([...catalog.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function writeIfChanged(filePath, content) {
  if (existsSync(filePath) && readFileSync(filePath, "utf8") === content) {
    return false;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
  return true;
}

export function syncWallpaperCatalog({ check = false } = {}) {
  const catalog = readCanonicalWallpapers();
  const expectedDirs = new Set([...catalog.keys()].map((name) => `${name}.imageset`));
  const drift = [];

  if (check) {
    const namespacePath = join(wallpapersCatalogDir, "Contents.json");
    if (
      !existsSync(namespacePath) ||
      readFileSync(namespacePath, "utf8") !== NAMESPACE_CONTENTS_JSON
    ) {
      drift.push("Wallpapers/Contents.json");
    }

    for (const [name, svg] of catalog) {
      const dir = join(wallpapersCatalogDir, `${name}.imageset`);
      const contentsPath = join(dir, "Contents.json");
      const svgPath = join(dir, "tile.svg");
      if (
        !existsSync(contentsPath) ||
        readFileSync(contentsPath, "utf8") !== IMAGESET_CONTENTS_JSON
      ) {
        drift.push(`Wallpapers/${name}.imageset/Contents.json`);
      }
      if (!existsSync(svgPath) || readFileSync(svgPath, "utf8") !== svg) {
        drift.push(`Wallpapers/${name}.imageset/tile.svg`);
      }
    }

    if (existsSync(wallpapersCatalogDir)) {
      for (const entry of readdirSync(wallpapersCatalogDir, { withFileTypes: true })) {
        if (entry.isDirectory() && !expectedDirs.has(entry.name)) {
          drift.push(`unexpected Wallpapers/${entry.name}`);
        }
      }
    }

    return { count: catalog.size, drift };
  }

  mkdirSync(wallpapersCatalogDir, { recursive: true });
  writeIfChanged(join(wallpapersCatalogDir, "Contents.json"), NAMESPACE_CONTENTS_JSON);

  for (const [name, svg] of catalog) {
    const dir = join(wallpapersCatalogDir, `${name}.imageset`);
    writeIfChanged(join(dir, "Contents.json"), IMAGESET_CONTENTS_JSON);
    writeIfChanged(join(dir, "tile.svg"), svg);
  }

  for (const entry of readdirSync(wallpapersCatalogDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !expectedDirs.has(entry.name)) {
      rmSync(join(wallpapersCatalogDir, entry.name), { recursive: true, force: true });
    }
  }

  return { count: catalog.size, drift: [] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const result = syncWallpaperCatalog({ check });
  if (check && result.drift.length > 0) {
    console.error(
      `iOS SVG wallpaper catalog out of sync (${result.drift.length} entries): ${result.drift.slice(0, 8).join(", ")}`,
    );
    process.exit(1);
  }
}
