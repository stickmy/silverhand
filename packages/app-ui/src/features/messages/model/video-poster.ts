const POSTER_MAX_EDGE = 160;
const POSTER_TIMEOUT_MS = 3_000;

function hasOpaquePixel(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  if (typeof ctx.getImageData !== "function") {
    return true;
  }
  try {
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! > 0) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Extracts a compact JPEG first-frame poster blob URL for a local video File
 * using an offscreen `<video>` and `<canvas>`. Returns `undefined` when the
 * environment lacks DOM/canvas support, the codec cannot be decoded, or
 * decoding stalls past the timeout.
 */
export function extractVideoPosterUrl(file: File): Promise<string | undefined> {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const videoUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    // `preload="auto"` prevents Chromium/Electron from suspending the decoder
    // on metadata for local `blob:` URLs (which otherwise fires `loadeddata`
    // with `readyState === 4` before frame 0 is decoded, producing a blank
    // canvas that JPEG-encodes as solid black).
    video.preload = "auto";

    let settled = false;
    let awaitingSeek = false;
    const finish = (result: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(videoUrl);
      resolve(result);
    };

    const captureFrame = () => {
      if (settled) return;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (width <= 0 || height <= 0) {
        finish(undefined);
        return;
      }
      const scale = Math.min(1, POSTER_MAX_EDGE / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        finish(undefined);
        return;
      }
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!hasOpaquePixel(ctx, canvas.width, canvas.height)) {
          finish(undefined);
          return;
        }
        canvas.toBlob(
          (blob) => {
            finish(blob ? URL.createObjectURL(blob) : undefined);
          },
          "image/jpeg",
          0.78,
        );
      } catch {
        finish(undefined);
      }
    };

    const timer = setTimeout(() => finish(undefined), POSTER_TIMEOUT_MS);

    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        const target = Math.min(0.1, video.duration / 2);
        if (target > 0) {
          try {
            awaitingSeek = true;
            video.currentTime = target;
            return;
          } catch {
            awaitingSeek = false;
          }
        }
      }
      if (video.readyState >= 2) {
        captureFrame();
      }
    };
    video.onloadeddata = () => {
      if (!awaitingSeek) {
        captureFrame();
      }
    };
    video.onseeked = () => {
      awaitingSeek = false;
      captureFrame();
    };
    video.onerror = () => finish(undefined);
    video.src = videoUrl;
  });
}
