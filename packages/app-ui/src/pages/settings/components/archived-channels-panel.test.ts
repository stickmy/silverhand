import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ArchivedChannelsPanel, ARCHIVED_FILTER_DEFAULT } from "./archived-channels-panel";
import { t } from "@/lib/i18n";

const state = vi.hoisted(() => ({ compact: true }));
vi.mock("@/navigation/layout", () => ({ useCompactLayout: () => state.compact }));
vi.mock("@/platform", () => ({ getPlatform: () => ({}) }));
vi.mock("@/navigation/page-stack", () => ({ usePageLive: () => true }));
vi.mock("@/features/agents/hooks/hooks", () => ({ useAgents: () => ({ data: [] }) }));
vi.mock("@/features/agents/hooks/avatar-hooks", () => ({
  useAgentAvatarObjectUrls: () => new Map(),
}));
vi.mock("@/features/workspaces/hooks", () => ({
  useArchivedChannelsIndex: () => ({ data: [], isLoading: false, isFetching: true }),
  useArchiveChannel: () => ({}),
  useArchiveWorkspace: () => ({}),
}));

beforeEach(() => {
  state.compact = true;
});

it("starts Archived with its compact filters collapsed", () => {
  const html = renderToStaticMarkup(
    createElement(ArchivedChannelsPanel, {
      workspaces: [],
      filter: ARCHIVED_FILTER_DEFAULT,
      onFilterChange: vi.fn(),
      onOpenChannel: vi.fn(),
      onOpenWorkspace: vi.fn(),
      onOpenWorkspaceSettings: vi.fn(),
    }),
  );
  expect(html).toContain(`aria-label="${t("ui.filters.show")}"`);
  expect(html).toContain(`aria-label="${t("ui.filters.label")}" hidden=""`);
});
