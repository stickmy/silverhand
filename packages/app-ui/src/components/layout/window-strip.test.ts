import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WindowStrip } from "./window-strip";

function renderStrip(options: { sidebarToggle?: boolean; sidebarVisible?: boolean }) {
  return renderToStaticMarkup(
    React.createElement(WindowStrip, {
      sidebarToggle: options.sidebarToggle ?? true,
      sidebarVisible: options.sidebarVisible ?? true,
      onToggleSidebar: vi.fn(),
      canGoBack: true,
      canGoForward: true,
      onGoBack: vi.fn(),
      onGoForward: vi.fn(),
      workspaceArchived: false,
      update: React.createElement(
        "button",
        { type: "button", "data-app-update": "ready" },
        "Update",
      ),
    }),
  );
}

describe("WindowStrip", () => {
  it("places the update entry directly after the sidebar toggle and before history controls when docked", () => {
    const html = renderStrip({ sidebarToggle: true, sidebarVisible: true });
    const toggleIndex = html.indexOf("aria-pressed");
    const updateIndex = html.indexOf('data-app-update="ready"');
    const backIndex = html.indexOf('aria-label="Back"');

    expect(toggleIndex).toBeGreaterThan(-1);
    expect(updateIndex).toBeGreaterThan(toggleIndex);
    expect(backIndex).toBeGreaterThan(updateIndex);
  });

  it("keeps the update entry after the sidebar toggle and before history controls when collapsed", () => {
    const html = renderStrip({ sidebarToggle: true, sidebarVisible: false });
    const toggleIndex = html.indexOf("aria-pressed");
    const updateIndex = html.indexOf('data-app-update="ready"');
    const backIndex = html.indexOf('aria-label="Back"');

    expect(toggleIndex).toBeGreaterThan(-1);
    expect(updateIndex).toBeGreaterThan(toggleIndex);
    expect(backIndex).toBeGreaterThan(updateIndex);
  });
});
