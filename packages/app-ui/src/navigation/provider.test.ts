import { expect, it } from "vitest";
import { shouldReplaceNavigation } from "./provider";
import { NavigationStore } from "./store";
const url = (s: NavigationStore) =>
  s.getSnapshot().location.pathname + s.getSnapshot().location.search;
it("restores independent tab histories after a new push in the previous tab", () => {
  const s = new NavigationStore("/chat");
  s.go("/chat/d/c");
  s.selectTab("tasks");
  s.go("/tasks?pane=task.t");
  s.go("/chat/d/c");
  s.selectTab("chat");
  s.go("/chat/d/c?pane=settings");
  s.selectTab("tasks");
  expect(url(s)).toBe("/chat/d/c");
  s.back();
  expect(url(s)).toBe("/tasks?pane=task.t");
});
it("uses the same history for members, overview and conversation", () => {
  const s = new NavigationStore("/chat/d/c");
  s.go("/chat/d/c?pane=settings");
  s.go("/chat/d/c?pane=settings.members");
  s.back();
  expect(url(s)).toBe("/chat/d/c?pane=settings");
  s.back();
  expect(url(s)).toBe("/chat/d/c");
});
it("Close replaces the current pane instead of going back to an earlier thread", () => {
  const s = new NavigationStore("/chat/d/c");
  s.go("/chat/d/c?pane=threads.a");
  s.go("/chat/d/c?pane=threads.b");
  s.go("/chat/d/c", { replace: true });
  expect(url(s)).toBe("/chat/d/c");
});
it("More belongs to its source tab and same URL tab switches publish state", () => {
  const s = new NavigationStore("/chat");
  s.selectTab("activity");
  s.go("/members");
  s.selectTab("chat");
  s.go("/members");
  s.selectTab("activity");
  expect(s.getSnapshot().tab).toBe("activity");
  s.back();
  expect(url(s)).toBe("/activity");
});
it("external links choose their tab, deep links have a parent, disposed sessions ignore callbacks", () => {
  const s = new NavigationStore("/chat/d/c?pane=settings.members");
  s.back();
  expect(url(s)).toBe("/chat/d/c?pane=settings");
  s.external("/tasks?pane=task.t");
  expect(s.getSnapshot().tab).toBe("tasks");
  s.dispose();
  s.external("/chat/private");
  expect(url(s)).toBe("/tasks?pane=task.t");
});
it("keeps library forward traversal within the active tab", () => {
  const s = new NavigationStore("/chat");
  s.go("/chat/d/c");
  s.go("/chat/d/c?pane=settings");
  s.traverse(-1);
  expect(url(s)).toBe("/chat/d/c");
  s.traverse(1);
  expect(url(s)).toBe("/chat/d/c?pane=settings");
  s.selectTab("tasks");
  s.traverse(1);
  expect(url(s)).toBe("/tasks");
});
it("Closing an overlay returns to the entry that opened it", () => {
  const s = new NavigationStore("/tasks");
  s.go("/tasks?pane=task.t");
  s.go("/tasks", { replace: true });
  expect(url(s)).toBe("/tasks");
  expect(s.getSnapshot().canBack).toBe(false);
});
it("a push starts a page, a replace keeps it, and Back returns to the kept page", () => {
  const s = new NavigationStore("/chat/d/c");
  const channel = s.getSnapshot().page;
  s.go("/chat/d/c?pane=threads.a");
  const thread = s.getSnapshot();
  expect(thread.page).not.toBe(channel);
  expect(thread.keptPages[0]).toBe(channel);
  s.go("/chat/d/c?pane=threads.b", { replace: true });
  expect(s.getSnapshot().page).toBe(thread.page);
  s.back();
  expect(s.getSnapshot().page).toBe(channel);
});
it("keeps every page of every Tab's stack", () => {
  const s = new NavigationStore("/chat");
  const chats = s.getSnapshot().page;
  s.go("/chat/d/c");
  const channel = s.getSnapshot().page;
  s.go("/chat/d/c?pane=settings");
  const settings = s.getSnapshot().page;
  s.go("/chat/d/c?pane=settings.members");
  expect(s.getSnapshot().keptPages).toEqual(
    expect.arrayContaining([chats, channel, settings, s.getSnapshot().page]),
  );
  s.selectTab("tasks");
  expect(s.getSnapshot().keptPages).toEqual(expect.arrayContaining([chats, channel, settings]));
  s.selectTab("chat");
  s.back();
  s.back();
  expect(s.getSnapshot().page).toBe(channel);
  expect(s.getSnapshot().keptPages).not.toContain(settings);
});

it("replaces panes only on regular native-stack hosts and preserves desktop push history", () => {
  // Desktop / Web (no native page stack): panes always push, even in regular layout.
  expect(
    shouldReplaceNavigation(
      { replace: true, pane: true },
      { compact: false, ownsNativePageStack: false },
    ),
  ).toBe(false);
  expect(
    shouldReplaceNavigation(
      { replace: true, pane: true },
      { compact: true, ownsNativePageStack: false },
    ),
  ).toBe(false);
  // Compact iOS (native page stack): panes push so Back pops the screen.
  expect(
    shouldReplaceNavigation(
      { replace: true, pane: true },
      { compact: true, ownsNativePageStack: true },
    ),
  ).toBe(false);
  // Regular iPad / Duo (native page stack): side panes replace in place to keep channel overlays intact.
  expect(
    shouldReplaceNavigation(
      { replace: true, pane: true },
      { compact: false, ownsNativePageStack: true },
    ),
  ).toBe(true);
  // Non-pane routes always honor `replace`.
  expect(
    shouldReplaceNavigation({ replace: true }, { compact: true, ownsNativePageStack: true }),
  ).toBe(true);
  expect(
    shouldReplaceNavigation({ replace: true }, { compact: false, ownsNativePageStack: false }),
  ).toBe(true);
  expect(
    shouldReplaceNavigation(
      { replace: false, pane: false },
      { compact: false, ownsNativePageStack: true },
    ),
  ).toBe(false);
  expect(shouldReplaceNavigation(undefined, { compact: false, ownsNativePageStack: true })).toBe(
    false,
  );
});

it("traverses cross-tab desktop visit history with goBack / goForward and truncates forward branch on new push", () => {
  const s = new NavigationStore("/chat");
  expect(s.getSnapshot().canGoBack).toBe(false);
  expect(s.getSnapshot().canGoForward).toBe(false);

  // Initial route recovery replaces in place — still no back history.
  s.go("/chat/w/ws1", { replace: true });
  s.go("/chat/w/ws1/c/ch1", { replace: true });
  expect(url(s)).toBe("/chat/w/ws1/c/ch1");
  expect(s.getSnapshot().canGoBack).toBe(false);

  // Navigate across channels and sections.
  s.go("/chat/w/ws1/c/ch2");
  s.openSection("activity", "/activity");
  s.openSection("tasks", "/tasks");
  s.openSection("me", "/members/agent-1");
  expect(s.getSnapshot().canGoBack).toBe(true);
  expect(s.getSnapshot().canGoForward).toBe(false);

  // Step all the way back across sections and channels.
  expect(s.goBack()).toBe(true);
  expect(s.getSnapshot().tab).toBe("tasks");
  expect(url(s)).toBe("/tasks");
  expect(s.getSnapshot().canGoForward).toBe(true);

  expect(s.goBack()).toBe(true);
  expect(s.getSnapshot().tab).toBe("activity");
  expect(url(s)).toBe("/activity");

  expect(s.goBack()).toBe(true);
  expect(s.getSnapshot().tab).toBe("chat");
  expect(url(s)).toBe("/chat/w/ws1/c/ch2");

  expect(s.goBack()).toBe(true);
  expect(url(s)).toBe("/chat/w/ws1/c/ch1");
  expect(s.getSnapshot().canGoBack).toBe(false);
  expect(s.goBack()).toBe(false);

  // Step forward again.
  expect(s.goForward()).toBe(true);
  expect(url(s)).toBe("/chat/w/ws1/c/ch2");
  expect(s.goForward()).toBe(true);
  expect(s.getSnapshot().tab).toBe("activity");
  expect(url(s)).toBe("/activity");

  // Navigating to a new destination truncates the forward tail.
  s.go("/activity/w/ws1/c/ch9");
  expect(s.getSnapshot().canGoForward).toBe(false);
  expect(s.goForward()).toBe(false);
  expect(s.goBack()).toBe(true);
  expect(url(s)).toBe("/activity");
});

it("collapses adjacent duplicate trail entries when closing an overlay with replace", () => {
  const s = new NavigationStore("/chat/w/ws1/c/ch1");
  s.go("/chat/w/ws1/c/ch1?pane=threads.r1");
  expect(s.getSnapshot().canGoBack).toBe(true);

  // Closing the thread pane via replace returns to ch1 without leaving [ch1, ch1].
  s.go("/chat/w/ws1/c/ch1", { replace: true });
  expect(url(s)).toBe("/chat/w/ws1/c/ch1");
  expect(s.getSnapshot().canGoBack).toBe(false);
  expect(s.getSnapshot().canGoForward).toBe(false);
});
