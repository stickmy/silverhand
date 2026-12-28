import { describe, expect, it } from "vitest";
import { extractArtifactNumbers } from "./extract-artifact-refs";

describe("extractArtifactNumbers", () => {
  it("extracts unique artifact numbers in appearance order", () => {
    expect(extractArtifactNumbers("看下 #artifact:3 和 #artifact:1，再看 #artifact:3。")).toEqual([
      3, 1,
    ]);
  });

  it("ignores fenced code blocks and inline code spans", () => {
    const md = [
      "正文中提到 #artifact:2。",
      "行内代码 `#artifact:9` 不算。",
      "```bash",
      "silverhand artifact push --artifact '#artifact:8' ./dir",
      "```",
      "还有一个 #artifact:4。",
    ].join("\n");
    expect(extractArtifactNumbers(md)).toEqual([2, 4]);
  });

  it("ignores invalid numbers and embedded tokens", () => {
    expect(extractArtifactNumbers("#artifact:0 foo#artifact:5 #artifact:1a #artifact:7")).toEqual([
      7,
    ]);
  });
});
