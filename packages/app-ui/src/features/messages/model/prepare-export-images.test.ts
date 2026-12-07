import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeObjectFitRects,
  parseRadiusValue,
  prepareExportImages,
} from "./prepare-export-images";

afterEach(() => vi.unstubAllGlobals());

it("decodes and materializes images before they can be captured", async () => {
  const decode = vi.fn().mockResolvedValue(undefined);
  const image = {
    src: "blob:avatar",
    alt: "Author",
    naturalWidth: 32,
    naturalHeight: 32,
    getBoundingClientRect: () => ({ width: 28, height: 28 }),
    decode,
    removeAttribute: vi.fn(),
    loading: "lazy",
  };
  const drawImage = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage }),
    toDataURL: () => "data:image/png;base64,YQ==",
  };
  vi.stubGlobal("document", { createElement: () => canvas });
  await prepareExportImages({ querySelectorAll: () => [image] } as unknown as HTMLElement, 2);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(image.src).toBe("data:image/png;base64,YQ==");
  expect(image.loading).toBe("eager");
  expect(canvas.width).toBe(32);
  expect(drawImage).toHaveBeenCalledTimes(1);
});

it("reports missing image content instead of silently producing a blank avatar", async () => {
  const image = { alt: "Author", decode: vi.fn().mockRejectedValue(new Error("decode failed")) };
  await expect(
    prepareExportImages({ querySelectorAll: () => [image] } as unknown as HTMLElement, 2),
  ).rejects.toThrow("Unable to include image: Author");
});

it.each([
  [1904, 1904, 28, 28, 56, 56],
  [1200, 600, 28, 28, 112, 56],
  [600, 1200, 28, 28, 56, 112],
  [32, 32, 28, 28, 32, 32],
])(
  "prepares %ix%i images for %ix%i export boxes without changing aspect ratio",
  async (sourceWidth, sourceHeight, width, height, expectedWidth, expectedHeight) => {
    const image = {
      naturalWidth: sourceWidth,
      naturalHeight: sourceHeight,
      getBoundingClientRect: () => ({ width, height }),
      decode: vi.fn().mockResolvedValue(undefined),
      removeAttribute: vi.fn(),
    };
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: () => "data:image/png;base64,YQ==",
    };
    vi.stubGlobal("document", { createElement: () => canvas });
    await prepareExportImages({ querySelectorAll: () => [image] } as unknown as HTMLElement, 2);
    expect([canvas.width, canvas.height]).toEqual([expectedWidth, expectedHeight]);
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, expectedWidth, expectedHeight);
  },
);

describe("computeObjectFitRects", () => {
  it("crops wide sources horizontally for cover", () => {
    expect(computeObjectFitRects(400, 200, 10, 20, 100, 100, "cover")).toEqual({
      sx: 100,
      sy: 0,
      sw: 200,
      sh: 200,
      dx: 10,
      dy: 20,
      dw: 100,
      dh: 100,
    });
  });

  it("crops tall sources vertically for cover", () => {
    expect(computeObjectFitRects(200, 400, 10, 20, 100, 100, "cover")).toEqual({
      sx: 0,
      sy: 100,
      sw: 200,
      sh: 200,
      dx: 10,
      dy: 20,
      dw: 100,
      dh: 100,
    });
  });

  it("letterboxes portrait sources horizontally for contain", () => {
    expect(computeObjectFitRects(300, 400, 0, 0, 200, 200, "contain")).toEqual({
      sx: 0,
      sy: 0,
      sw: 300,
      sh: 400,
      dx: 25,
      dy: 0,
      dw: 150,
      dh: 200,
    });
  });

  it("letterboxes landscape sources vertically for contain", () => {
    expect(computeObjectFitRects(400, 200, 10, 20, 200, 200, "contain")).toEqual({
      sx: 0,
      sy: 0,
      sw: 400,
      sh: 200,
      dx: 10,
      dy: 70,
      dw: 200,
      dh: 100,
    });
  });

  it("fills destination directly for fill", () => {
    expect(computeObjectFitRects(300, 200, 5, 6, 120, 160, "fill")).toEqual({
      sx: 0,
      sy: 0,
      sw: 300,
      sh: 200,
      dx: 5,
      dy: 6,
      dw: 120,
      dh: 160,
    });
  });
});

describe("parseRadiusValue", () => {
  it("resolves px, percentage, and WebKit math expressions", () => {
    expect(parseRadiusValue("6px", 32, 32)).toBe(6);
    expect(parseRadiusValue("50%", 32, 32)).toBe(16);
    expect(parseRadiusValue("min(6px, 25%)", 32, 32)).toBe(6);
    expect(parseRadiusValue("min(6px, 25%)", 20, 20)).toBe(5);
    expect(parseRadiusValue("min(6px, 25%) min(6px, 25%)", 20, 20)).toBe(5);
    expect(parseRadiusValue("clamp(2px, 25%, 6px)", 16, 16)).toBe(4);
  });
});
