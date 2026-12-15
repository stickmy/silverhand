import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AttachmentSnapshot } from "@silverhand/shared";

vi.mock("@/platform", () => ({
  getPlatform: () => ({
    client: {
      getAttachmentMediaUrl: (id: string) => `silverhand-media://attachments/${id}`,
    },
  }),
}));

vi.mock("@/features/attachments/attachment-blob-cache", () => ({
  getAttachmentBlobUrl: () => undefined,
  loadAttachmentBlobUrl: vi.fn(),
  useAttachmentBlobToken: () => "tok-1",
}));

vi.mock("../model/attachment-busy", () => ({
  useAttachmentTaskRunning: () => false,
}));

import { AttachmentMediaTile, computeVideoFrameSize } from "./attachment-media-tile";

describe("computeVideoFrameSize", () => {
  it("falls back to 360px 16:9 when natural dimensions are missing or non-positive", () => {
    expect(computeVideoFrameSize(0, 0)).toEqual({ width: 360, aspectRatio: 16 / 9 });
    expect(computeVideoFrameSize(Number.NaN, 720)).toEqual({ width: 360, aspectRatio: 16 / 9 });
  });

  it("preserves standard landscape and square ratios within 360x320 bounds", () => {
    const hd = computeVideoFrameSize(1920, 1080);
    expect(hd.width).toBe(360);
    expect(hd.aspectRatio).toBeCloseTo(16 / 9, 4);

    const square = computeVideoFrameSize(800, 800);
    expect(square).toEqual({ width: 320, aspectRatio: 1 });
  });

  it("frames portrait phone recordings tightly while clamping extreme tall ratios to 9:16", () => {
    const portrait = computeVideoFrameSize(592, 1280);
    expect(portrait.aspectRatio).toBeCloseTo(9 / 16, 4);
    expect(portrait.width).toBe(180);

    const exact916 = computeVideoFrameSize(720, 1280);
    expect(exact916.aspectRatio).toBeCloseTo(9 / 16, 4);
    expect(exact916.width).toBe(180);
  });

  it("clamps ultra-wide ratios to 2.2 so height stays legible", () => {
    const ultraWide = computeVideoFrameSize(3840, 1080);
    expect(ultraWide.aspectRatio).toBe(2.2);
    expect(ultraWide.width).toBe(360);
  });
});

describe("AttachmentMediaTile video layout", () => {
  const sampleVideo: AttachmentSnapshot = {
    id: "att-vid-1",
    filename: "logo-loading.mp4",
    content_type: "video/mp4",
    size: 475_320,
  };

  it("renders a full-bleed video stage with top hover overlay instead of a separate bottom footer bar", () => {
    const html = renderToStaticMarkup(
      createElement(AttachmentMediaTile, {
        attachment: sampleVideo,
        kind: "video",
        label: "File #1",
        canExport: true,
      }),
    );

    expect(html).toContain('data-attachment-media="video"');
    expect(html).toContain("data-video-top-overlay");
    expect(html).toContain("logo-loading.mp4");
    expect(html).toContain("464.2 KB");
    expect(html).toContain("File #1");
    expect(html).not.toContain("border-t border-border-subtle");
  });

  it("omits download action in top overlay when canExport is false", () => {
    const html = renderToStaticMarkup(
      createElement(AttachmentMediaTile, {
        attachment: sampleVideo,
        kind: "video",
        canExport: false,
      }),
    );

    expect(html).toContain("data-video-top-overlay");
    expect(html).not.toContain('aria-label="Download logo-loading.mp4"');
  });
});
