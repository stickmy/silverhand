import type { ReleaseNoticeCapability } from "@silverhand/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSeenChangelogVersion } from "./changelog-storage";

const mockGo = vi.fn();
let mockNativeReleaseNotice: ReleaseNoticeCapability | undefined;

vi.mock("@/platform", () => ({
  getPlatform: () => ({
    releaseNotice: mockNativeReleaseNotice,
  }),
}));

vi.mock("@/router", () => ({
  useNav: () => ({
    go: mockGo,
  }),
}));

vi.mock("./use-changelogs", () => ({
  useChangelogEnabled: () => true,
  useAppVersion: () => "1.0",
  useChangelogs: () => ({
    data: [
      {
        id: "cl-1",
        version: "1.0",
        platform: "ios",
        title: "iOS 1.0",
        body_markdown: "- Native pill",
        status: "published",
        published_at: 1_797_444_000_000,
        created_at: 1_797_444_000_000,
        updated_at: 1_797_444_000_000,
      },
    ],
  }),
}));

import {
  applyReleaseNoticeEvent,
  buildNativeReleaseNotice,
  ChangelogReleaseNotice,
} from "./changelog-release-notice";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
}

describe("ChangelogReleaseNotice", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    mockGo.mockClear();
  });

  afterEach(() => {
    mockNativeReleaseNotice = undefined;
    vi.unstubAllGlobals();
  });

  it("renders the DOM pill when no native releaseNotice capability exists", () => {
    mockNativeReleaseNotice = undefined;
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/chat"] },
        createElement(ChangelogReleaseNotice),
      ),
    );

    expect(html).toContain('role="status"');
    expect(html).toContain("v1.0");
    expect(html).toContain("bottom-38");
  });

  it("suppresses DOM rendering when native releaseNotice capability is present (iOS)", () => {
    mockNativeReleaseNotice = {
      show: vi.fn(async () => {}),
      dismiss: vi.fn(async () => {}),
      subscribe: vi.fn(async () => () => {}),
    };

    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/chat"] },
        createElement(ChangelogReleaseNotice),
      ),
    );

    expect(html).toBe("");
  });

  it("builds a complete native release notice payload with changelog glyph", () => {
    const payload = buildNativeReleaseNotice("1.0");
    expect(payload).toEqual(
      expect.objectContaining({
        id: "1.0",
        glyph: "changelog",
        accentColor: "#0071e3",
      }),
    );
    expect(payload.title).toContain("1.0");
    expect(payload.actionLabel.length).toBeGreaterThan(0);
    expect(payload.dismissLabel.length).toBeGreaterThan(0);
  });

  it("marks version seen and navigates to changelog on open, and only marks seen on dismiss", () => {
    applyReleaseNoticeEvent({ kind: "dismiss", id: "1.0" }, "1.0", mockGo);
    expect(hasSeenChangelogVersion("1.0")).toBe(true);
    expect(mockGo).not.toHaveBeenCalled();

    applyReleaseNoticeEvent({ kind: "open", id: "1.1" }, "1.1", mockGo);
    expect(hasSeenChangelogVersion("1.1")).toBe(true);
    expect(mockGo).toHaveBeenCalledWith("/settings?settingsSection=changelog");
  });
});
