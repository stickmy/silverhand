import { describe, expect, it } from "vitest";
import {
  SIDEBAR_FIXED_BRANCH_IDS,
  type DirectPairListItem,
  type ListFavoritesDto,
  type ViewerSortStateDto,
} from "@silverhand/shared";
import type { WorkspaceItem } from "../sidebar/workspaces-panel";
import { sidebarBranches } from "./sidebar-branches";
import { treeSectionsOf, type WorkspaceChannelsInput } from "./tree-sections";

const team: WorkspaceItem = { id: "team", name: "Team", owner_agent_id: null, created_at: 1 };

function channel(id: string, createdAt: number, unread = 0) {
  return {
    item: {
      id,
      title: id,
      roster_policy: "fixed" as const,
      visibility: "public" as const,
      archived_at: null,
      created_at: createdAt,
      is_member: true,
    },
    unread,
  };
}

function sort(
  mode: "recent" | "manual",
  entries: { id: string; rank?: number; starred?: boolean }[],
): ViewerSortStateDto {
  return {
    list_key: "channels:team",
    modes: { "": mode },
    entries: entries.map((entry) => ({
      entity_id: entry.id,
      rank: entry.rank ?? null,
      last_accessed_at: null,
      starred_at: entry.starred ? 1 : null,
    })),
  };
}

function channelsInput(
  rows: ReturnType<typeof channel>[],
  viewerSort?: ViewerSortStateDto,
): WorkspaceChannelsInput {
  return {
    items: rows.map((row) => row.item),
    viewerSort,
    attentionByChannel: new Map(),
    unreadByChannel: Object.fromEntries(rows.map((row) => [row.item.id, row.unread])),
  };
}

function pair(id: string, unread = 0): DirectPairListItem {
  return {
    conversation_id: id,
    counterpart: {
      status: "active",
      kind: "human",
      id: `user-${id}`,
      name: id,
      display_name: "",
      avatar_url: null,
      runtime: null,
    },
    unread_count: unread,
    read_only: false,
    created_at: 1,
  };
}

const noFavorites: ListFavoritesDto = {
  items: [],
  direct_pairs: [],
  viewer_sort: { list_key: "favorites", modes: {}, entries: [] },
};

function sections(input: {
  workspaces?: WorkspaceItem[];
  channels?: WorkspaceChannelsInput;
  favorites?: ListFavoritesDto;
  pairs?: DirectPairListItem[];
  expanded?: Record<string, boolean>;
  loading?: boolean;
  selectedConversationId?: string | null;
}) {
  const workspaces = input.workspaces ?? [team];
  return treeSectionsOf({
    branches: sidebarBranches(workspaces, undefined),
    favorites: input.favorites ?? noFavorites,
    favoritesLoading: input.loading ?? false,
    favoriteAttention: new Map(),
    pairs: input.pairs ?? [],
    pairsLoading: input.loading ?? false,
    channels: new Map(input.channels ? [[workspaces[0]!.id, input.channels]] : []),
    agentsById: undefined,
    expanded: (persistId, fallback) => input.expanded?.[persistId] ?? fallback,
    selectedConversationId: input.selectedConversationId,
  });
}

describe("tree sections", () => {
  it("follows the branch order and skips branches with nothing to show", () => {
    const result = treeSectionsOf({
      branches: sidebarBranches(
        [team],
        ["workspace:team", "workspace:gone", ...SIDEBAR_FIXED_BRANCH_IDS],
      ),
      favorites: noFavorites,
      favoritesLoading: false,
      favoriteAttention: new Map(),
      pairs: [],
      pairsLoading: false,
      channels: new Map(),
      agentsById: undefined,
      expanded: (_, fallback) => fallback,
    });

    expect(result.map((section) => section.kind)).toEqual([
      "workspace",
      "starred",
      "direct-messages",
    ]);
  });

  it("orders an expanded project's channels by its sort mode and leaves starred ones out", () => {
    const rows = [channel("a", 1), channel("b", 2), channel("c", 3)];
    const viewerSort = sort("manual", [
      { id: "a", rank: 2 },
      { id: "b", rank: 1 },
      { id: "c", starred: true },
    ]);

    const [project] = sections({
      workspaces: [team],
      channels: channelsInput(rows, viewerSort),
      expanded: { "ws.team": true },
    }).filter((section) => section.kind === "workspace");

    expect(project?.lines.map((line) => line.id)).toEqual(["b", "a"]);
  });

  it("reveals only loud rows of a collapsed project, and only while it is awake", () => {
    const rows = [channel("quiet", 1), channel("loud", 2, 3)];
    const project = (unread: number) =>
      sections({
        workspaces: [{ ...team, unread }],
        channels: channelsInput(rows),
      }).find((section) => section.kind === "workspace");

    expect(project(1)?.lines.map((line) => line.id)).toEqual(["loud"]);
    expect(project(0)?.lines).toEqual([]);
  });

  it("marks agent activity on a collapsed project only when nothing is unread", () => {
    const header = (workspace: WorkspaceItem, expanded: boolean) =>
      sections({ workspaces: [workspace], expanded: { "ws.team": expanded } }).find(
        (section) => section.kind === "workspace",
      )?.header;

    expect(header({ ...team, active: true }, false)?.active).toBe(true);
    expect(header({ ...team, active: true, unread: 2 }, false)?.active).toBe(false);
    expect(header({ ...team, active: true }, true)?.active).toBe(false);
  });

  it("moves a starred direct pair out of DIRECT MESSAGES", () => {
    const favorites: ListFavoritesDto = {
      ...noFavorites,
      direct_pairs: [
        {
          favorite_key: "fav-p1",
          conversation_id: "p1",
          counterpart: pair("p1").counterpart,
          starred_at: 1,
          created_at: 1,
          unread_count: 0,
        },
      ],
    };
    const result = sections({ favorites, pairs: [pair("p1"), pair("p2")] });

    expect(result.find((s) => s.kind === "starred")?.lines.map((line) => line.id)).toEqual(["p1"]);
    expect(result.find((s) => s.kind === "direct-messages")?.lines.map((line) => line.id)).toEqual([
      "p2",
    ]);
  });

  it("keeps a collapsed fixed section's loud rows", () => {
    const result = sections({
      pairs: [pair("read"), pair("unread", 2)],
      expanded: { "direct-messages": false },
    });

    expect(result.find((s) => s.kind === "direct-messages")?.lines.map((line) => line.id)).toEqual([
      "unread",
    ]);
  });

  it("stands in for the rows of an expanded empty section while loading, then when empty", () => {
    const placeholder = (loading: boolean) =>
      sections({ loading }).find((s) => s.kind === "direct-messages")?.placeholder;

    expect(placeholder(true)).toBe("loading");
    expect(placeholder(false)).toBe("empty");
  });

  it("keeps the selected row revealed inside collapsed workspace and fixed sections", () => {
    const result = sections({
      channels: channelsInput([channel("a", 1), channel("b", 2)]),
      pairs: [pair("dm-1"), pair("dm-2")],
      expanded: { "ws.team": false, "direct-messages": false },
      selectedConversationId: "b",
    });

    expect(result.find((s) => s.kind === "workspace")?.lines.map((line) => line.id)).toEqual(["b"]);
    expect(result.find((s) => s.kind === "direct-messages")?.lines.map((line) => line.id)).toEqual(
      [],
    );

    const dmResult = sections({
      pairs: [pair("dm-1"), pair("dm-2")],
      expanded: { "direct-messages": false },
      selectedConversationId: "dm-2",
    });
    expect(
      dmResult.find((s) => s.kind === "direct-messages")?.lines.map((line) => line.id),
    ).toEqual(["dm-2"]);
  });
});
