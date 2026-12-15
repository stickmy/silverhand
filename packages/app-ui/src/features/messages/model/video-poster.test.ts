import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractVideoPosterUrl } from "./video-poster";

type FakeVideo = {
  muted: boolean;
  playsInline: boolean;
  preload: string;
  duration: number;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  src: string;
  onloadedmetadata: (() => void) | null;
  onloadeddata: (() => void) | null;
  onseeked: (() => void) | null;
  onerror: (() => void) | null;
  removeAttribute: ReturnType<typeof vi.fn>;
  load: ReturnType<typeof vi.fn>;
};

describe("extractVideoPosterUrl", () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let fakeVideo: FakeVideo;
  let drawImage: ReturnType<typeof vi.fn>;
  let pixelAlpha: number;
  let blobIndex: number;

  beforeEach(() => {
    blobIndex = 0;
    pixelAlpha = 255;
    drawImage = vi.fn();
    fakeVideo = {
      muted: false,
      playsInline: false,
      preload: "",
      duration: 5.2,
      readyState: 4,
      videoWidth: 592,
      videoHeight: 1280,
      currentTime: 0,
      src: "",
      onloadedmetadata: null,
      onloadeddata: null,
      onseeked: null,
      onerror: null,
      removeAttribute: vi.fn(),
      load: vi.fn(),
    };

    createObjectURL = vi.fn(() => {
      blobIndex += 1;
      return `blob:mock-${blobIndex}`;
    });
    revokeObjectURL = vi.fn();

    vi.stubGlobal("URL", {
      createObjectURL,
      revokeObjectURL,
    });
    vi.stubGlobal("document", {
      createElement: (tagName: string) => {
        if (tagName === "video") {
          return fakeVideo;
        }
        if (tagName === "canvas") {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage,
              getImageData: () => ({
                data: new Uint8ClampedArray([10, 20, 30, pixelAlpha]),
              }),
            }),
            toBlob: (cb: (blob: Blob | null) => void) => {
              cb(new Blob(["jpeg"], { type: "image/jpeg" }));
            },
          };
        }
        throw new Error(`Unexpected element: ${tagName}`);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses preload=auto and waits for seeked even when readyState>=2 on loadedmetadata", async () => {
    const file = new File(["video"], "logo-loading.mp4", { type: "video/mp4" });
    const promise = extractVideoPosterUrl(file);

    expect(fakeVideo.preload).toBe("auto");
    expect(fakeVideo.src).toBe("blob:mock-1");

    // Chromium fires loadedmetadata (with readyState=4) and loadeddata before
    // the seeked frame is decoded; neither should trigger an early capture.
    fakeVideo.onloadedmetadata?.();
    expect(fakeVideo.currentTime).toBe(0.1);
    fakeVideo.onloadeddata?.();
    expect(drawImage).not.toHaveBeenCalled();

    fakeVideo.onseeked?.();
    const posterUrl = await promise;

    expect(posterUrl).toBe("blob:mock-2");
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-1");
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it("returns undefined instead of a blank black JPEG when drawImage leaves an undecoded transparent canvas", async () => {
    pixelAlpha = 0;
    const file = new File(["video"], "undecoded.mp4", { type: "video/mp4" });
    const promise = extractVideoPosterUrl(file);

    fakeVideo.onloadedmetadata?.();
    fakeVideo.onseeked?.();

    expect(await promise).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-1");
  });

  it("falls back to loadeddata when duration is unavailable", async () => {
    fakeVideo.duration = Number.NaN;
    fakeVideo.readyState = 1;
    const file = new File(["video"], "stream.webm", { type: "video/webm" });
    const promise = extractVideoPosterUrl(file);

    fakeVideo.onloadedmetadata?.();
    expect(drawImage).not.toHaveBeenCalled();

    fakeVideo.readyState = 2;
    fakeVideo.onloadeddata?.();

    expect(await promise).toBe("blob:mock-2");
    expect(drawImage).toHaveBeenCalledTimes(1);
  });
});
