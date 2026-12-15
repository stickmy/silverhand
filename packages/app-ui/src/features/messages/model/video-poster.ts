const POSTER_MAX_EDGE = 160;
const POSTER_TIMEOUT_MS = 3_000;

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
    video.preload = "metadata";

    let settled = false;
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
      if (video.readyState >= 2) {
        captureFrame();
        return;
      }
      try {
        const target =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(0.1, video.duration / 2)
            : 0;
        video.currentTime = target;
      } catch {
        // Wait for onloadeddata or timeout.
      }
    };
    video.onloadeddata = captureFrame;
    video.onseeked = captureFrame;
    video.onerror = () => finish(undefined);
    video.src = videoUrl;
  });
}
