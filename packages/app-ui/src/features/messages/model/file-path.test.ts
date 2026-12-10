import { describe, expect, it } from "vitest";
import { filePathLabel, looksLikeFilePath } from "./file-path";

describe("looksLikeFilePath", () => {
  it("accepts relative, absolute and home paths", () => {
    for (const path of [
      "src/app.tsx",
      "packages/app-ui/src/styles/markdown.css",
      "/etc/hosts",
      "~/notes",
      "./scripts/test.sh",
      "src/app.tsx:42",
    ]) {
      expect(looksLikeFilePath(path), path).toBe(true);
    }
  });

  it("rejects code, urls, packages and bare names", () => {
    for (const text of [
      "pnpm test",
      "https://example.com/a.js",
      "@scope/pkg",
      "app.tsx",
      "a/b",
      "foo(bar/baz.ts)",
      "and/or",
    ]) {
      expect(looksLikeFilePath(text), text).toBe(false);
    }
  });
});

describe("filePathLabel", () => {
  it("keeps short paths whole and folds long ones to their last segment", () => {
    expect(filePathLabel("runtime/codex-provisioner.ts:41")).toEqual({
      shown: "runtime/codex-provisioner.ts",
      line: ":41",
    });
    expect(
      filePathLabel("/Users/shiki/workspace/silverhand/apps/desktop/release/app-0.5.5-arm64.dmg"),
    ).toEqual({ shown: "…/app-0.5.5-arm64.dmg", line: "" });
  });
});
