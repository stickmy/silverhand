/** Chromium cannot decode TIFF (macOS clipboard pastes arrive as TIFF). */
export function isTiff(contentType: string): boolean {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  return type === "image/tiff" || type === "image/tif";
}

/** The first TIFF page as a PNG blob; the decoder loads only when needed. */
export async function tiffToPng(bytes: ArrayBuffer): Promise<Blob> {
  const UTIF = await import("utif2");
  const [page] = UTIF.decode(bytes);
  if (!page) throw new Error("TIFF has no image");
  UTIF.decodeImage(bytes, page);
  const rgba = UTIF.toRGBA8(page);
  const canvas = document.createElement("canvas");
  canvas.width = page.width;
  canvas.height = page.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas");
  const pixels = new Uint8ClampedArray(rgba.byteLength);
  pixels.set(rgba);
  context.putImageData(new ImageData(pixels, page.width), 0, 0);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png) throw new Error("PNG encode failed");
  return png;
}

/** An object URL an `<img>` can show: TIFF is transcoded, anything else passes through. */
export async function displayableObjectUrl(blob: Blob): Promise<string> {
  if (isTiff(blob.type)) {
    try {
      return URL.createObjectURL(await tiffToPng(await blob.arrayBuffer()));
    } catch {
      // Undecodable variant: fall through to the original bytes.
    }
  }
  return URL.createObjectURL(blob);
}
