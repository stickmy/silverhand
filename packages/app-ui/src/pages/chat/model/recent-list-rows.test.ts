import { describe, expect, it } from "vitest";
import type { DirectPairListItem, MessageAuthorDto } from "@silverhand/shared";
import type { ConversationLatest } from "@/features/conversations/latest/use-conversation-latest";
import type { ChannelListItem } from "@/features/workspaces/hooks";
import { t } from "@/lib/i18n";
import type { WorkspaceItem } from "../sidebar/workspaces-panel";
import { recentRowsOf } from "./recent-list-rows";

const workspaces: WorkspaceItem[] = [
  { id: "w1", name: "One", owner_agent_id: null, created_at: 1 },
  { id: "w2", name: "Two", owner_agent_id: null, created_at: 2 },
];

function channel(id: string, extra: Partial<ChannelListItem> = {}): ChannelListItem {
  return {
    id,
    title: id,
    roster_policy: "fixed",
    visibility: "public",
    archived_at: null,
    created_at: 1,
    is_member: true,
    ...extra,
  } as ChannelListItem;
}

function author(id: string): MessageAuthorDto {
  return {
    kind: "user",
    status: "active",
    id,
    name: id,
    display_name: "",
    avatar_url: null,
    runtime: null,
  } as MessageAuthorDto;
}

function latest(
  conversationId: string,
  at: number,
  senderId: string,
  threadRootId: string | null = null,
): ConversationLatest {
  return {
    conversation_id: conversationId,
    message_id: `m-${conversationId}`,
    seq: 1,
    created_at: at,
    thread_root_id: threadRootId,
    sender: author(senderId),
    preview: "hello",
    attachment_count: 0,
  };
}

const pair: DirectPairListItem = {
  conversation_id: "dm",
  counterpart: {
    status: "active",
    kind: "human",
    id: "friend",
    name: "friend",
    display_name: "",
    avatar_url: null,
    runtime: null,
  },
  unread_count: 0,
  read_only: false,
  created_at: 1,
};

function rows(input: {
  filter?: string | null;
  pinned?: string[];
  latest?: ConversationLatest[];
  channels?: ChannelListItem[][];
}) {
  return recentRowsOf({
    workspaces,
    channelLists: input.channels ?? [[channel("a")], [channel("b")]],
    unreadLists: [],
    attentionByChannel: new Map(),
    mutedByWorkspace: new Map(),
    pairs: [pair],
    latest: new Map((input.latest ?? []).map((entry) => [entry.conversation_id, entry])),
    pinned: new Set(input.pinned ?? []),
    filter: input.filter ?? null,
    viewerId: "me",
    now: 0,
  });
}

describe("recent rows", () => {
  it("lists the viewer's live channels and direct pairs, newest message first", () => {
    const result = rows({
      channels: [
        [channel("a"), channel("left", { is_member: false }), channel("old", { archived_at: 5 })],
        [channel("b")],
      ],
      latest: [latest("a", 10, "x"), latest("b", 30, "x"), latest("dm", 20, "friend")],
    });

    expect(result.map((row) => row.id)).toEqual(["b", "dm", "a"]);
  });

  it("puts pinned rows first", () => {
    const result = rows({
      pinned: ["a"],
      latest: [latest("a", 10, "x"), latest("b", 30, "x")],
    });

    expect(result[0]?.id).toBe("a");
    expect(result[0]?.pinned).toBe(true);
  });

  it("narrows to one project's channels when filtered", () => {
    expect(rows({ filter: "w2" }).map((row) => row.id)).toEqual(["b"]);
  });

  it("names the sender on channel lines and the viewer's own lines, never the DM counterpart", () => {
    const result = rows({
      latest: [latest("a", 30, "someone"), latest("b", 20, "me"), latest("dm", 10, "friend")],
    });
    const byId = new Map(result.map((row) => [row.id, row]));

    expect(byId.get("a")?.senderLabel).toBe("someone");
    expect(byId.get("b")?.senderLabel).toBe(t("chat.you"));
    expect(byId.get("dm")?.senderLabel).toBeNull();
  });

  it("opens a thread reply where it was written", () => {
    const [row] = rows({ filter: "w1", latest: [latest("a", 10, "x", "root")] });

    expect(row?.thread).toEqual({ rootId: "root", messageId: "m-a" });
  });

  it("omits direct pairs the viewer closed (#task:3301)", () => {
    const result = recentRowsOf({
      workspaces: [],
      channelLists: [],
      unreadLists: [],
      attentionByChannel: new Map(),
      mutedByWorkspace: new Map(),
      pairs: [pair, { ...pair, conversation_id: "dm-hidden", hidden: true }],
      latest: new Map(),
      pinned: new Set(),
      filter: null,
      viewerId: "me",
      now: 100,
    });
    expect(result.map((row) => row.id)).toEqual(["dm"]);
  });
});
