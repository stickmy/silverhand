import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";

import { NavigationContext, type Driver } from "./provider";
import { NavigationStore } from "./store";
import { PageStack, scopePageOverlayKey, unmountedPages, usePageOverlayKey } from "./page-stack";

it("keeps the page on screen, every Tab's stack and a page sliding off", () => {
  expect(
    unmountedPages(["a", "b", "c", "d"], { page: "a", keptPages: ["b"], leaving: "c" }),
  ).toEqual(["d"]);
});

it("unmounts a page once Back leaves the stack and its slide ends", () => {
  const s = new NavigationStore("/chat/d/c");
  const channel = s.getSnapshot().page;
  s.go("/chat/d/c?settings=c");
  const settings = s.getSnapshot().page;
  s.back();
  const { page, keptPages } = s.getSnapshot();
  const mounted = [channel, settings];

  expect(unmountedPages(mounted, { page, keptPages, leaving: settings })).toEqual([]);
  expect(unmountedPages(mounted, { page, keptPages })).toEqual([settings]);
});

it("keeps another Tab's stack mounted across a Tab switch", () => {
  const s = new NavigationStore("/chat/d/c");
  const channel = s.getSnapshot().page;
  s.selectTab("tasks");
  const { page, keptPages } = s.getSnapshot();

  expect(unmountedPages([channel, page], { page, keptPages })).toEqual([]);
});

it("isolates overlay keys when the same DM appears twice on the stack and pops back twice", () => {
  const s = new NavigationStore("/chat");
  const root = s.getSnapshot().page;

  // 1. Enter DM #1
  s.go("/chat/dm/conv-1");
  const dmFirst = s.getSnapshot().page;

  // 2. Open Agent Profile from DM #1
  s.go("/chat/dm/conv-1?pane=agent:a1");
  const agentProfile = s.getSnapshot().page;

  // 3. Tap DM action in Agent Profile -> pushes DM #2
  s.go("/chat/dm/conv-1");
  const dmSecond = s.getSnapshot().page;

  expect(dmFirst).not.toBe(dmSecond);
  const firstOverlayKey = scopePageOverlayKey(dmFirst, "conv-1");
  const secondOverlayKey = scopePageOverlayKey(dmSecond, "conv-1");
  expect(firstOverlayKey).not.toBe(secondOverlayKey);

  // 4. First Back (DM #2 -> Agent Profile): only DM #2 unmounts after slide ends
  s.back();
  const afterFirstBack = s.getSnapshot();
  expect(afterFirstBack.page).toBe(agentProfile);
  expect(
    unmountedPages([root, dmFirst, agentProfile, dmSecond], {
      page: afterFirstBack.page,
      keptPages: afterFirstBack.keptPages,
    }),
  ).toEqual([dmSecond]);

  // 5. Second Back (Agent Profile -> DM #1): DM #1 remains mounted with its original overlay key
  s.back();
  const afterSecondBack = s.getSnapshot();
  expect(afterSecondBack.page).toBe(dmFirst);
  expect(afterSecondBack.keptPages).toContain(dmFirst);
  expect(scopePageOverlayKey(afterSecondBack.page, "conv-1")).toBe(firstOverlayKey);
});

it("scopes usePageOverlayKey to the enclosing PageStack frame and falls back outside PageStack", () => {
  function Probe() {
    const overlayKey = usePageOverlayKey("conv-1");
    return React.createElement("span", { "data-overlay-key": overlayKey });
  }

  expect(renderToStaticMarkup(React.createElement(Probe))).toBe(
    '<span data-overlay-key="conv-1"></span>',
  );

  const store = new NavigationStore("/chat/dm/conv-1");
  const snap = store.getSnapshot();
  const driver: Driver = {
    session: store.session,
    go: () => {},
    back: () => false,
    goBack: () => false,
    goForward: () => false,
    selectTab: () => {},
    openSection: () => {},
    tab: snap.tab,
    canBack: snap.canBack,
    canGoBack: snap.canGoBack,
    canGoForward: snap.canGoForward,
    page: snap.page,
    backPage: snap.back?.page ?? null,
    stack: snap.stack,
    keptPages: snap.keptPages,
    registerLeaveGuard: () => () => {},
  };

  const html = renderToStaticMarkup(
    React.createElement(
      NavigationContext.Provider,
      { value: driver },
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/chat/dm/conv-1"] },
        React.createElement(PageStack, null, React.createElement(Probe)),
      ),
    ),
  );
  expect(html).toContain(`data-overlay-key="${snap.page}::conv-1"`);
});
