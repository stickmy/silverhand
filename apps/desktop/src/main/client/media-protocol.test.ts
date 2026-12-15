import { describe, expect, it, vi } from "vitest";
import {
  buildAttachmentMediaUrl,
  handleAttachmentMediaRequest,
  parseAttachmentMediaUrl,
} from "./media-protocol.js";

describe("desktop authenticated media protocol", () => {
  it("builds and parses valid single-segment attachment URLs only", () => {
    const url = buildAttachmentMediaUrl("att_123", "0:2");
    expect(url).toBe("silverhand-media://attachment/att_123?rev=0%3A2");
    expect(parseAttachmentMediaUrl(url)).toBe("/api/attachments/att_123");

    for (const invalid of [
      "https://example.com/api/attachments/att_123",
      "silverhand-media://other/att_123",
      "silverhand-media://attachment/",
      "silverhand-media://attachment/a/b",
      "silverhand-media://attachment/..",
      "silverhand-media://attachment/%2e%2e",
      "silverhand-media://attachment/a%2Fb",
      "silverhand-media://attachment/%E0%A4%A",
    ]) {
      expect(parseAttachmentMediaUrl(invalid), invalid).toBeNull();
    }
  });

  it("forwards Bearer auth and Range headers and streams 206 responses without exposing cookies", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
      return new Response("part", {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "4",
          "content-range": "bytes 0-3/100",
          "accept-ranges": "bytes",
          "set-cookie": "secret=1",
        },
      });
    });

    const response = await handleAttachmentMediaRequest(
      new Request(buildAttachmentMediaUrl("att-1"), {
        headers: { Range: "bytes=0-3" },
      }),
      {
        getSession: () => ({
          token: "tok-secret",
          switchingServer: false,
          backendUrl: "https://server.example",
          isCurrent: () => true,
        }),
        baseHeaders: () => new Headers({ "X-Test": "1" }),
        backendFetch: fetchMock,
      },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe("https://server.example/api/attachments/att-1");
    const sentHeaders = init.headers as Headers;
    expect(sentHeaders.get("authorization")).toBe("Bearer tok-secret");
    expect(sentHeaders.get("range")).toBe("bytes=0-3");
    expect(sentHeaders.get("x-test")).toBe("1");

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-3/100");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe("part");
  });

  it("rejects non-GET/HEAD, missing sessions, and session-generation switches", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    const deps = {
      getSession: () => ({
        token: "tok",
        switchingServer: false,
        backendUrl: "https://server.example",
        isCurrent: () => false,
      }),
      baseHeaders: () => new Headers(),
      backendFetch: fetchMock,
    };

    const postRes = await handleAttachmentMediaRequest(
      new Request(buildAttachmentMediaUrl("att-1"), { method: "POST" }),
      deps,
    );
    expect(postRes.status).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();

    const switchedRes = await handleAttachmentMediaRequest(
      new Request(buildAttachmentMediaUrl("att-1")),
      deps,
    );
    expect(switchedRes.status).toBe(409);

    const noAuthRes = await handleAttachmentMediaRequest(
      new Request(buildAttachmentMediaUrl("att-1")),
      {
        ...deps,
        getSession: () => ({
          token: null,
          switchingServer: false,
          backendUrl: "https://server.example",
          isCurrent: () => true,
        }),
      },
    );
    expect(noAuthRes.status).toBe(401);
  });
});
