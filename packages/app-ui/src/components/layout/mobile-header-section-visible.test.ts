import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { PageInstanceKey } from "@/navigation/page-instance";
import {
  MobileHeaderProvider,
  MobileHeaderScope,
  useHeaderSectionVisible,
} from "./mobile-header-slot";
import type { AppSection } from "./nav-rail";

function Probe() {
  return createElement("span", null, useHeaderSectionVisible() ? "visible" : "hidden");
}

function renderScoped({
  providerSection,
  scopeSection,
  pathname,
  pageKey,
}: {
  providerSection: AppSection;
  scopeSection: AppSection;
  pathname: string;
  pageKey: string | null;
}): string {
  const tree = createElement(
    MobileHeaderProvider,
    { section: providerSection, children: null },
    createElement(
      PageInstanceKey.Provider,
      { value: pageKey },
      createElement(
        MemoryRouter,
        { initialEntries: [pathname] },
        createElement(MobileHeaderScope, { section: scopeSection, children: createElement(Probe) }),
      ),
    ),
  );
  return renderToStaticMarkup(tree);
}

describe("useHeaderSectionVisible", () => {
  it("keeps a kept page's own section visible when a cross-section page pushes above it", () => {
    // Kept Chats page (`/chat`) underneath pushed Changelog (`/settings?settingsSection=changelog`)
    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "chat",
        pathname: "/chat",
        pageKey: "page-chat-root",
      }),
    ).toBe("<span>visible</span>");

    // Sibling Tasks shell inside that same kept Chats page stays hidden
    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "tasks",
        pathname: "/chat",
        pageKey: "page-chat-root",
      }),
    ).toBe("<span>hidden</span>");
  });

  it("keeps Me visible underneath pushed Settings while hiding non-Me siblings", () => {
    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "me",
        pathname: "/me",
        pageKey: "page-me-root",
      }),
    ).toBe("<span>visible</span>");

    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "settings",
        pathname: "/me",
        pageKey: "page-me-root",
      }),
    ).toBe("<span>hidden</span>");
  });

  it("falls back to MobileHeaderProvider section outside PageStack", () => {
    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "chat",
        pathname: "/chat",
        pageKey: null,
      }),
    ).toBe("<span>hidden</span>");

    expect(
      renderScoped({
        providerSection: "settings",
        scopeSection: "settings",
        pathname: "/chat",
        pageKey: null,
      }),
    ).toBe("<span>visible</span>");
  });
});
