import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EmptyState } from "./empty-state";

describe("EmptyState", () => {
  it("renders the stacked two-layer card anatomy with centered title", () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { title: "No saved messages" }));
    expect(html).toContain("data-empty-state");
    expect(html).toContain('data-empty-state-size="default"');
    expect(html).toContain("data-empty-state-back");
    expect(html).toContain("data-empty-state-front");
    expect(html).toContain("No saved messages");
    expect(html).not.toContain("<button");
  });

  it("stacks the optional action button vertically beneath the text inside the front card", () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, {
        size: "compact",
        title: "No other unread chats",
        description: "You are all caught up",
        action: { label: "Show all", onClick: vi.fn() },
      }),
    );
    expect(html).toContain('data-empty-state-size="compact"');
    expect(html).toContain("No other unread chats");
    expect(html).toContain("You are all caught up");
    expect(html).toContain("Show all");
    expect(html.indexOf("No other unread chats")).toBeLessThan(html.indexOf("Show all"));
    expect(html).toContain("flex-col items-center");
  });

  it("accepts a custom ReactNode as action", () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, {
        title: "Empty",
        action: createElement("a", { href: "#reset" }, "Reset"),
      }),
    );
    expect(html).toContain('href="#reset"');
    expect(html).toContain("Reset");
  });

  it("applies optical vertical centering spacers when fill is enabled", () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, {
        size: "compact",
        fill: true,
        title: "No other unread chats",
      }),
    );
    expect(html).toContain("data-empty-state-fill");
    expect(html).toContain("before:flex-1");
    expect(html).toContain("after:flex-[2]");
  });
});
