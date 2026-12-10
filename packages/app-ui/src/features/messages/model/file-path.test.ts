import { describe, expect, it } from "vitest";
import { looksLikeFilePath, splitFilePathLine } from "./file-path";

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

describe("splitFilePathLine", () => {
  it("parts the line suffix from the path", () => {
    expect(splitFilePathLine("runtime/codex-provisioner.ts:41:7")).toEqual({
      path: "runtime/codex-provisioner.ts",
      line: ":41:7",
    });
    expect(splitFilePathLine("/etc/hosts")).toEqual({ path: "/etc/hosts", line: "" });
  });
});
