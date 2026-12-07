import { toCanvas } from "html-to-image";

const TRANSPARENT_PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export interface ObjectFitRects {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

type CornerRadii = readonly [number, number, number, number];

interface ClipBox {
  x: number;
  y: number;
  width: number;
  height: number;
  radii: CornerRadii;
}

interface CapturedImageOverlay {
  image: HTMLImageElement;
  source: HTMLCanvasElement;
  borderBoxWidth: number;
  borderBoxHeight: number;
  contentBox: ClipBox;
  ancestorClips: ClipBox[];
  objectFit: string;
  opacity: number;
  previousSrc: string;
  previousWidth: string;
  previousHeight: string;
  previousBoxSizing: string;
}

/** Compute source crop and destination draw rects matching CSS `object-fit`
 *  (centered `object-position: 50% 50%`). */
export function computeObjectFitRects(
  sourceWidth: number,
  sourceHeight: number,
  destX: number,
  destY: number,
  destWidth: number,
  destHeight: number,
  objectFit: string,
): ObjectFitRects {
  if (sourceWidth <= 0 || sourceHeight <= 0 || destWidth <= 0 || destHeight <= 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0, dx: destX, dy: destY, dw: 0, dh: 0 };
  }

  const sourceAspect = sourceWidth / sourceHeight;
  const destAspect = destWidth / destHeight;

  if (objectFit === "cover") {
    if (sourceAspect > destAspect) {
      const sw = sourceHeight * destAspect;
      return {
        sx: (sourceWidth - sw) / 2,
        sy: 0,
        sw,
        sh: sourceHeight,
        dx: destX,
        dy: destY,
        dw: destWidth,
        dh: destHeight,
      };
    }
    const sh = sourceWidth / destAspect;
    return {
      sx: 0,
      sy: (sourceHeight - sh) / 2,
      sw: sourceWidth,
      sh,
      dx: destX,
      dy: destY,
      dw: destWidth,
      dh: destHeight,
    };
  }

  if (objectFit === "contain" || objectFit === "scale-down") {
    if (sourceAspect > destAspect) {
      const dh = destWidth / sourceAspect;
      return {
        sx: 0,
        sy: 0,
        sw: sourceWidth,
        sh: sourceHeight,
        dx: destX,
        dy: destY + (destHeight - dh) / 2,
        dw: destWidth,
        dh,
      };
    }
    const dw = destHeight * sourceAspect;
    return {
      sx: 0,
      sy: 0,
      sw: sourceWidth,
      sh: sourceHeight,
      dx: destX + (destWidth - dw) / 2,
      dy: destY,
      dw,
      dh: destHeight,
    };
  }

  return {
    sx: 0,
    sy: 0,
    sw: sourceWidth,
    sh: sourceHeight,
    dx: destX,
    dy: destY,
    dw: destWidth,
    dh: destHeight,
  };
}

function splitTopLevel(input: string, delimiter: "," | " "): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      const matches = delimiter === "," ? ch === "," : /\s/.test(ch);
      if (matches) {
        const slice = input.slice(start, i).trim();
        if (slice) parts.push(slice);
        start = i + 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function evalCssRadiusToken(token: string, basis: number): number {
  const s = token.trim();
  const fnMatch = /^(min|max|clamp)\((.*)\)$/i.exec(s);
  if (fnMatch) {
    const name = fnMatch[1]!.toLowerCase();
    const args = splitTopLevel(fnMatch[2]!, ",").map((arg) => evalCssRadiusToken(arg, basis));
    if (args.length === 0) return 0;
    if (name === "min") return Math.min(...args);
    if (name === "max") return Math.max(...args);
    if (name === "clamp" && args.length >= 3) {
      return Math.min(args[2]!, Math.max(args[0]!, args[1]!));
    }
    return args[0]!;
  }
  if (s.endsWith("%")) {
    const pct = Number.parseFloat(s);
    return Number.isFinite(pct) ? Math.max(0, (basis * pct) / 100) : 0;
  }
  const px = Number.parseFloat(s);
  return Number.isFinite(px) ? Math.max(0, px) : 0;
}

/** Resolve a computed CSS corner radius (including `px`, `%`, and unresolved
 *  WebKit `min()`/`max()`/`clamp()` expressions like `min(6px, 25%)`). */
export function parseRadiusValue(raw: string, width: number, height: number): number {
  const firstToken = splitTopLevel(raw.trim(), " ")[0] ?? "";
  if (!firstToken) return 0;
  return evalCssRadiusToken(firstToken, Math.min(width, height));
}

function normalizeCornerRadii(radii: CornerRadii, width: number, height: number): CornerRadii {
  const [tl, tr, br, bl] = radii.map((r) => Math.max(0, r)) as [number, number, number, number];
  const topSum = tl + tr;
  const bottomSum = bl + br;
  const leftSum = tl + bl;
  const rightSum = tr + br;
  const factor = Math.min(
    1,
    topSum > 0 ? width / topSum : 1,
    bottomSum > 0 ? width / bottomSum : 1,
    leftSum > 0 ? height / leftSum : 1,
    rightSum > 0 ? height / rightSum : 1,
  );
  return [tl * factor, tr * factor, br * factor, bl * factor];
}

function readInsetCornerRadii(
  style: CSSStyleDeclaration,
  width: number,
  height: number,
  insetLeft: number,
  insetTop: number,
  insetRight: number,
  insetBottom: number,
): CornerRadii {
  const tl = Math.max(
    0,
    parseRadiusValue(style.borderTopLeftRadius, width, height) - Math.max(insetLeft, insetTop),
  );
  const tr = Math.max(
    0,
    parseRadiusValue(style.borderTopRightRadius, width, height) - Math.max(insetRight, insetTop),
  );
  const br = Math.max(
    0,
    parseRadiusValue(style.borderBottomRightRadius, width, height) -
      Math.max(insetRight, insetBottom),
  );
  const bl = Math.max(
    0,
    parseRadiusValue(style.borderBottomLeftRadius, width, height) -
      Math.max(insetLeft, insetBottom),
  );
  return [tl, tr, br, bl];
}

function traceRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radii: CornerRadii,
): void {
  const [tl, tr, br, bl] = normalizeCornerRadii(radii, width, height);
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + width - tr, y);
  if (tr > 0) ctx.arcTo(x + width, y, x + width, y + tr, tr);
  ctx.lineTo(x + width, y + height - br);
  if (br > 0) ctx.arcTo(x + width, y + height, x + width - br, y + height, br);
  ctx.lineTo(x + bl, y + height);
  if (bl > 0) ctx.arcTo(x, y + height, x, y + height - bl, bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

function snapshotImageOverlays(root: HTMLElement): CapturedImageOverlay[] {
  const rootRect = root.getBoundingClientRect();
  if (rootRect.width <= 0 || rootRect.height <= 0) {
    return [];
  }

  const overlays: CapturedImageOverlay[] = [];
  for (const image of Array.from(root.querySelectorAll("img"))) {
    if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      continue;
    }
    const imgRect = image.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) {
      continue;
    }

    const source = document.createElement("canvas");
    source.width = image.naturalWidth;
    source.height = image.naturalHeight;
    const sourceCtx = source.getContext("2d");
    if (!sourceCtx) {
      continue;
    }
    sourceCtx.drawImage(image, 0, 0, source.width, source.height);

    const imgStyle = window.getComputedStyle(image);
    const bl = Number.parseFloat(imgStyle.borderLeftWidth) || 0;
    const bt = Number.parseFloat(imgStyle.borderTopWidth) || 0;
    const br = Number.parseFloat(imgStyle.borderRightWidth) || 0;
    const bb = Number.parseFloat(imgStyle.borderBottomWidth) || 0;
    const pl = Number.parseFloat(imgStyle.paddingLeft) || 0;
    const pt = Number.parseFloat(imgStyle.paddingTop) || 0;
    const pr = Number.parseFloat(imgStyle.paddingRight) || 0;
    const pb = Number.parseFloat(imgStyle.paddingBottom) || 0;

    const insetLeft = bl + pl;
    const insetTop = bt + pt;
    const insetRight = br + pr;
    const insetBottom = bb + pb;
    const contentW = Math.max(0, imgRect.width - insetLeft - insetRight);
    const contentH = Math.max(0, imgRect.height - insetTop - insetBottom);
    if (contentW <= 0 || contentH <= 0) {
      continue;
    }

    const ancestorClips: ClipBox[] = [];
    let current = image.parentElement;
    while (current) {
      const style = window.getComputedStyle(current);
      const clipsOverflow =
        style.overflowX === "hidden" ||
        style.overflowX === "clip" ||
        style.overflowY === "hidden" ||
        style.overflowY === "clip";
      if (clipsOverflow) {
        const rect = current.getBoundingClientRect();
        const cbl = Number.parseFloat(style.borderLeftWidth) || 0;
        const cbt = Number.parseFloat(style.borderTopWidth) || 0;
        const cbr = Number.parseFloat(style.borderRightWidth) || 0;
        const cbb = Number.parseFloat(style.borderBottomWidth) || 0;
        const cw = Math.max(0, rect.width - cbl - cbr);
        const ch = Math.max(0, rect.height - cbt - cbb);
        ancestorClips.push({
          x: rect.left + cbl - rootRect.left,
          y: rect.top + cbt - rootRect.top,
          width: cw,
          height: ch,
          radii: readInsetCornerRadii(style, rect.width, rect.height, cbl, cbt, cbr, cbb),
        });
      }
      if (current === root) {
        break;
      }
      current = current.parentElement;
    }

    const opacity = Number.parseFloat(imgStyle.opacity);
    overlays.push({
      image,
      source,
      borderBoxWidth: imgRect.width,
      borderBoxHeight: imgRect.height,
      contentBox: {
        x: imgRect.left + insetLeft - rootRect.left,
        y: imgRect.top + insetTop - rootRect.top,
        width: contentW,
        height: contentH,
        radii: readInsetCornerRadii(
          imgStyle,
          imgRect.width,
          imgRect.height,
          insetLeft,
          insetTop,
          insetRight,
          insetBottom,
        ),
      },
      ancestorClips,
      objectFit: imgStyle.objectFit || "fill",
      opacity: Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1,
      previousSrc: image.src,
      previousWidth: image.style.width,
      previousHeight: image.style.height,
      previousBoxSizing: image.style.boxSizing,
    });
  }

  return overlays;
}

/** Materialize the export's image elements as decoded PNGs before serializing
 * the DOM into SVG. This avoids handing WebKit nested blob/SVG/WebP resources
 * to decode during foreignObject rasterization. Only the offscreen export tree
 * is changed; live avatar caches and their object URL ownership stay untouched. */
export async function prepareExportImages(root: HTMLElement, pixelRatio: number): Promise<void> {
  await Promise.all(
    Array.from(root.querySelectorAll("img")).map(async (image) => {
      image.loading = "eager";
      try {
        await image.decode();
        const canvas = document.createElement("canvas");
        const { width, height } = image.getBoundingClientRect();
        // Keep enough pixels for the final export, including object-fit: cover,
        // without embedding multi-megapixel avatars in a tiny foreignObject.
        // WebKit can omit those nested images on the first SVG rasterization.
        // Preserve the source aspect ratio and never upscale a small source.
        const scale =
          width > 0 && height > 0
            ? Math.min(
                1,
                Math.max(width / image.naturalWidth, height / image.naturalHeight) * pixelRatio,
              )
            : 1;
        canvas.width = Math.ceil(image.naturalWidth * scale);
        canvas.height = Math.ceil(image.naturalHeight * scale);
        const context = canvas.getContext("2d");
        if (!context || !canvas.width || !canvas.height) throw new Error("Empty image");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = canvas.toDataURL("image/png");
        if (!png.startsWith("data:image/png;")) throw new Error("Image encoding failed");
        image.removeAttribute("srcset");
        image.src = png;
        await image.decode();
      } catch {
        throw new Error(`Unable to include image${image.alt ? `: ${image.alt}` : ""}`);
      }
    }),
  );
}

/** Render `root` to a PNG data URL while compositing decoded `<img>` elements
 *  directly onto the 2D output canvas.
 *
 *  WebKit decodes larger `data:image/png` payloads nested inside an SVG
 *  `<foreignObject>` asynchronously, causing `html-to-image`'s single-pass
 *  `drawImage` to paint message photo attachments as blank boxes. Swapping each
 *  `<img>` to a 1x1 transparent placeholder during `toCanvas` (with pinned box
 *  dimensions so layout, borders, and rounded frames stay intact) and painting
 *  the decoded canvases directly onto the output canvas eliminates that race
 *  and prevents double-compositing semi-transparent PNGs. */
export async function captureExportPng(
  root: HTMLElement,
  options: { pixelRatio: number; backgroundColor: string },
): Promise<string> {
  await prepareExportImages(root, options.pixelRatio);

  const rootRect = root.getBoundingClientRect();
  const overlays = snapshotImageOverlays(root);

  let outputCanvas: HTMLCanvasElement;
  try {
    for (const overlay of overlays) {
      overlay.image.style.boxSizing = "border-box";
      overlay.image.style.width = `${overlay.borderBoxWidth}px`;
      overlay.image.style.height = `${overlay.borderBoxHeight}px`;
      overlay.image.src = TRANSPARENT_PIXEL;
    }

    outputCanvas = await toCanvas(root, {
      pixelRatio: options.pixelRatio,
      cacheBust: false,
      backgroundColor: options.backgroundColor,
    });
  } finally {
    for (const overlay of overlays) {
      overlay.image.src = overlay.previousSrc;
      overlay.image.style.width = overlay.previousWidth;
      overlay.image.style.height = overlay.previousHeight;
      overlay.image.style.boxSizing = overlay.previousBoxSizing;
    }
  }

  const ctx = outputCanvas.getContext("2d");
  if (ctx && rootRect.width > 0 && rootRect.height > 0) {
    const scaleX = outputCanvas.width / rootRect.width;
    const scaleY = outputCanvas.height / rootRect.height;
    const radiusScale = Math.min(scaleX, scaleY);

    for (const overlay of overlays) {
      if (overlay.opacity <= 0) {
        continue;
      }

      ctx.save();
      ctx.globalAlpha = overlay.opacity;
      ctx.imageSmoothingQuality = "high";

      for (const clip of overlay.ancestorClips) {
        traceRoundedRectPath(
          ctx,
          clip.x * scaleX,
          clip.y * scaleY,
          clip.width * scaleX,
          clip.height * scaleY,
          clip.radii.map((r) => r * radiusScale) as unknown as CornerRadii,
        );
        ctx.clip();
      }

      const box = overlay.contentBox;
      traceRoundedRectPath(
        ctx,
        box.x * scaleX,
        box.y * scaleY,
        box.width * scaleX,
        box.height * scaleY,
        box.radii.map((r) => r * radiusScale) as unknown as CornerRadii,
      );
      ctx.clip();

      const rects = computeObjectFitRects(
        overlay.source.width,
        overlay.source.height,
        box.x * scaleX,
        box.y * scaleY,
        box.width * scaleX,
        box.height * scaleY,
        overlay.objectFit,
      );
      if (rects.sw > 0 && rects.sh > 0 && rects.dw > 0 && rects.dh > 0) {
        ctx.drawImage(
          overlay.source,
          rects.sx,
          rects.sy,
          rects.sw,
          rects.sh,
          rects.dx,
          rects.dy,
          rects.dw,
          rects.dh,
        );
      }

      ctx.restore();
    }
  }

  return outputCanvas.toDataURL("image/png");
}
