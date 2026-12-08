import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BRIDGE_CONTRACT_FIXTURES } from "./bridge-contract-fixtures";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const BRIDGE_FILE = resolve(SRC_DIR, "bridge.ts");
const FIXTURE_JSON_PATH = resolve(
  SRC_DIR,
  "../ios/App/AppTests/Fixtures/bridge-contract-fixtures.json",
);

/**
 * Extracts every method name on `interface NativeBridge` whose input carries a
 * JSON-serialized string (`{ json: string }`). Any new JSON bridge surface
 * must add minimal + maximal fixtures here and a matching Swift decode assertion.
 */
function extractJsonBridgeMethods(source: string): string[] {
  const ifaceMatch = /export interface NativeBridge \{([\s\S]*?)\n\}/.exec(source);
  if (!ifaceMatch) {
    throw new Error("Could not locate `export interface NativeBridge` in apps/ios/src/bridge.ts");
  }
  const body = ifaceMatch[1] ?? "";
  const methods: string[] = [];
  const methodPattern = /^\s*(\w+)\s*\(\s*\w+\s*:\s*\{\s*json\s*:\s*string\s*\}\s*\)/gm;
  for (const match of body.matchAll(methodPattern)) {
    if (match[1]) {
      methods.push(match[1]);
    }
  }
  return methods.sort();
}

describe("iOS JSON bridge contract fixtures", () => {
  it("covers every `{ json: string }` method declared on NativeBridge", () => {
    const bridgeSource = readFileSync(BRIDGE_FILE, "utf8");
    const declared = extractJsonBridgeMethods(bridgeSource);
    const covered = Object.keys(BRIDGE_CONTRACT_FIXTURES).sort();

    expect(declared.length).toBeGreaterThan(0);
    expect(covered).toEqual(declared);

    for (const [method, set] of Object.entries(BRIDGE_CONTRACT_FIXTURES)) {
      expect(set.minimal.length, `${method} minimal fixtures`).toBeGreaterThan(0);
      expect(set.maximal.length, `${method} maximal fixtures`).toBeGreaterThan(0);
    }
  });

  it("matches the committed JSON fixture file consumed by Swift BridgeContractTests", () => {
    const expected = `${JSON.stringify(BRIDGE_CONTRACT_FIXTURES, null, 2)}\n`;

    if (process.env.UPDATE_BRIDGE_FIXTURES === "1") {
      mkdirSync(dirname(FIXTURE_JSON_PATH), { recursive: true });
      writeFileSync(FIXTURE_JSON_PATH, expected, "utf8");
    }

    const actual = readFileSync(FIXTURE_JSON_PATH, "utf8");
    expect(
      actual,
      "Committed bridge-contract-fixtures.json is out of date. Run `UPDATE_BRIDGE_FIXTURES=1 pnpm --filter @silverhand/ios test` and re-run Swift BridgeContractTests.",
    ).toBe(expected);
  });
});
