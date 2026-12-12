import { afterEach, describe, expect, it, vi } from "vitest";
import type { RowBadge } from "@/features/attention/attention-mode";
import {
  filterUnreadRows,
  matchesUnreadFilter,
  setSidebarUnreadOnly,
  toggleSidebarUnreadOnly,
} from "./use-sidebar-unread-filter";

interface TestRow {
  id: string;
  badge: RowBadge | null;
}

describe("sidebar unread-only filter", () => {
  afterEach(() => {
    setSidebarUnreadOnly(false);
    vi.restoreAllMocks();
  });

  it("keeps loud unread rows and excludes read and quiet (muted) rows", () => {
    expect(matchesUnreadFilter({ count: 3, tier: "loud" }, false)).toBe(true);
    expect(matchesUnreadFilter({ count: 5, tier: "quiet" }, false)).toBe(false);
    expect(matchesUnreadFilter(null, false)).toBe(false);
  });

  it("always keeps the currently selected row even when read or muted", () => {
    expect(matchesUnreadFilter(null, true)).toBe(true);
    expect(matchesUnreadFilter({ count: 2, tier: "quiet" }, true)).toBe(true);
    expect(matchesUnreadFilter({ count: 1, tier: "loud" }, true)).toBe(true);
  });

  it("filters rows in original order when enabled and passes through when disabled", () => {
    const rows: TestRow[] = [
      { id: "read-1", badge: null },
      { id: "loud-1", badge: { count: 2, tier: "loud" } },
      { id: "muted-1", badge: { count: 4, tier: "quiet" } },
      { id: "selected-read", badge: null },
      { id: "loud-2", badge: { count: 1, tier: "loud" } },
    ];

    expect(
      filterUnreadRows(rows, {
        unreadOnly: false,
        badgeOf: (r) => r.badge,
        isSelected: (r) => r.id === "selected-read",
      }).map((r) => r.id),
    ).toEqual(["read-1", "loud-1", "muted-1", "selected-read", "loud-2"]);

    expect(
      filterUnreadRows(rows, {
        unreadOnly: true,
        badgeOf: (r) => r.badge,
        isSelected: (r) => r.id === "selected-read",
      }).map((r) => r.id),
    ).toEqual(["loud-1", "selected-read", "loud-2"]);
  });

  it("is session-only and never touches localStorage", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(),
      setItem,
      removeItem: vi.fn(),
    });

    toggleSidebarUnreadOnly();
    setSidebarUnreadOnly(false);

    expect(setItem).not.toHaveBeenCalled();
  });
});
