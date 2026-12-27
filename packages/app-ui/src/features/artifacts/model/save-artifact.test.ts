import { describe, expect, it } from "vitest";
import { buildStoreZip } from "./save-artifact";

describe("buildStoreZip", () => {
  it("writes valid PKZIP local headers, central directory, and EOCD for UTF-8 files", () => {
    const encoder = new TextEncoder();
    const zip = buildStoreZip([
      { path: "index.html", bytes: encoder.encode("<h1>Hello</h1>") },
      { path: "docs/说明.md", bytes: encoder.encode("# 说明") },
    ]);

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // First local header signature
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // UTF-8 flag bit 11 set
    expect(view.getUint16(6, true)).toBe(0x0800);
    // EOCD at the end (last 22 bytes)
    const eocdOffset = zip.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);
    // Central directory starts at offset pointed to by EOCD
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50);
  });
});
