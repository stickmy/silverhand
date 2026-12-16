import { describe, expect, it } from "vitest";
import type { AgentDto, DirectPairListItem, UserDto } from "@silverhand/shared";
import {
  buildDirectMessagePickerEntries,
  filterDirectMessagePickerEntries,
} from "./direct-message-picker-dialog";

const user = (id: string, name: string, displayName: string): UserDto => ({
  id,
  name,
  display_name: displayName,
  avatar_url: null,
  created_at: 1,
  updated_at: 1,
});

const agent = (
  id: string,
  name: string,
  displayName: string,
  sessionScope: "agent" | "conversation" = "agent",
): AgentDto =>
  ({
    id,
    name,
    display_name: displayName,
    avatar_url: null,
    runtime: "claude",
    session_scope: sessionScope,
  }) as AgentDto;

const dmPair = (
  conversationId: string,
  kind: "human" | "agent",
  id: string,
  name: string,
  displayName: string,
  hidden = false,
): DirectPairListItem => ({
  conversation_id: conversationId,
  counterpart:
    kind === "agent"
      ? {
          status: "active",
          kind: "agent",
          id,
          name,
          display_name: displayName,
          avatar_url: null,
          runtime: "claude",
        }
      : {
          status: "active",
          kind: "human",
          id,
          name,
          display_name: displayName,
          avatar_url: null,
          runtime: null,
        },
  unread_count: 0,
  read_only: false,
  created_at: 10,
  hidden,
});

describe("DirectMessagePickerDialog model (#task:3301)", () => {
  it("merges people & DM-capable agents with existing hidden pairs and excludes viewer", () => {
    const { people, agents } = buildDirectMessagePickerEntries({
      viewerId: "u-self",
      relatedUsers: [
        user("u-self", "shiki", "Shiki"),
        user("u-alice", "alice", "Alice"),
        user("u-bob", "bob", "Bob"),
      ],
      agents: [
        agent("a-shannon", "shannon", "Shannon", "agent"),
        agent("a-scoped", "scoped", "Scoped Bot", "conversation"),
      ],
      pairs: [
        dmPair("dm-alice", "human", "u-alice", "alice", "Alice", true),
        dmPair("dm-charlie", "human", "u-charlie", "charlie", "Charlie", true),
        dmPair("dm-shannon", "agent", "a-shannon", "shannon", "Shannon", false),
      ],
    });

    expect(people.map((p) => [p.id, p.existingConversationId, p.hidden])).toEqual([
      ["u-alice", "dm-alice", true],
      ["u-bob", null, false],
      ["u-charlie", "dm-charlie", true],
    ]);
    expect(agents.map((a) => [a.id, a.existingConversationId, a.hidden])).toEqual([
      ["a-shannon", "dm-shannon", false],
    ]);
  });

  it("filters entries case-insensitively by display name or handle", () => {
    const { people } = buildDirectMessagePickerEntries({
      viewerId: null,
      relatedUsers: [user("u-1", "alice_dev", "Alice Wang"), user("u-2", "bob", "Bob Chen")],
      agents: [],
      pairs: [],
    });

    expect(filterDirectMessagePickerEntries(people, "WANG").map((e) => e.id)).toEqual(["u-1"]);
    expect(filterDirectMessagePickerEntries(people, "alice_").map((e) => e.id)).toEqual(["u-1"]);
    expect(filterDirectMessagePickerEntries(people, "  ").map((e) => e.id)).toEqual(["u-1", "u-2"]);
  });
});
