import { describe, expect, it } from "vitest";
import type { StreamRowSnapshot } from "@silverhand/client";
import type { MessageDto } from "@silverhand/shared";
import { t } from "@/lib/i18n";
import {
  type ProjectStreamInput,
  buildMessageRefs,
  collectReferencedArtifactNumbers,
  collectReferencedLocators,
  collectReferencedTaskNumbers,
  diffStreamRows,
  projectStreamRows,
  projectSystemMessageRow,
  resolveStreamLocators,
  stripMarkdownCode,
} from "./native-message-stream-projector";

describe("diffStreamRows", () => {
  it("emits only added/changed rows and removals across incremental updates", () => {
    const r1: StreamRowSnapshot = { kind: "day_divider", id: "d1", v: "h1", label: "Today" };
    const r2: StreamRowSnapshot = {
      kind: "day_divider",
      id: "d2",
      v: "h2",
      label: "Yesterday",
    };
    const prevHashes = new Map<string, string>();
    const first = diffStreamRows([], prevHashes, [r1, r2]);
    expect(first.hasChanges).toBe(true);
    expect(first.upserts.map((r) => r.id)).toEqual(["d1", "d2"]);
    expect(first.removes).toEqual([]);

    prevHashes.set("d1", "h1");
    prevHashes.set("d2", "h2");
    const unchanged = diffStreamRows(["d1", "d2"], prevHashes, [r1, r2]);
    expect(unchanged.hasChanges).toBe(false);
    expect(unchanged.upserts).toEqual([]);
    expect(unchanged.removes).toEqual([]);

    const r2Edited: StreamRowSnapshot = {
      kind: "day_divider",
      id: "d2",
      v: "h2b",
      label: "Tue",
    };
    const r3: StreamRowSnapshot = { kind: "unread_divider", id: "u1", v: "h3", label: "New" };
    const delta = diffStreamRows(["d1", "d2"], prevHashes, [r2Edited, r3]);
    expect(delta.hasChanges).toBe(true);
    expect(delta.order).toEqual(["d2", "u1"]);
    expect(delta.upserts.map((r) => r.id)).toEqual(["d2", "u1"]);
    expect(delta.removes).toEqual(["d1"]);
  });
});

describe("buildMessageRefs", () => {
  it("collects only entities referenced in prose and resolves locators via fail-closed map", () => {
    const channelHref = "silverhand://workspace/silverhand/ui%20polish";
    const unknownHref = "silverhand://workspace/silverhand/no-such-channel";
    const refs = buildMessageRefs(
      `Hi @Norman check #ui-polish #task:42, <${channelHref}>, <${unknownHref}>, and \`#333 @Unused <${channelHref}>\``,
      {
        agentsByName: new Map([
          ["Norman", { id: "a1", name: "Norman", display_name: "Norman" } as any],
          ["Unused", { id: "a2", name: "Unused", display_name: "Unused" } as any],
        ]),
        humansByName: new Map(),
        channelsByName: new Map([["ui-polish", { id: "c1", title: "ui-polish" } as any]]),
        taskRefsByNumber: new Map([
          [42, { id: "t42", task_number: 42, title: "Native stream", status: "in_review" } as any],
          [
            333,
            { id: "t333", task_number: 333, title: "CSS hex collision", status: "todo" } as any,
          ],
        ]),
        locatorsByHref: new Map([
          [channelHref, { kind: "channel", label: "silverhand / #ui polish", clickable: true }],
        ]),
      },
    );
    expect(Object.keys(refs.mentions ?? {})).toEqual(["Norman"]);
    expect(refs.channels?.["ui-polish"]?.id).toBe("c1");
    expect(Object.keys(refs.tasks ?? {})).toEqual(["42"]);
    expect(refs.tasks?.["42"]?.id).toBe("t42");
    expect(refs.tasks?.["42"]?.number).toBe(42);
    expect(refs.locators?.[channelHref]).toEqual({
      kind: "channel",
      label: "silverhand / #ui polish",
      clickable: true,
    });
    expect(refs.locators?.[unknownHref]).toBeUndefined();
  });
});

describe("locator collection and fail-closed resolution", () => {
  const makeMsg = (id: string, content: string): MessageDto =>
    ({
      id,
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "user",
      from_user_id: "u1",
      from_agent_id: null,
      content,
      metadata: null,
      created_at: 1_700_000_000_000,
    }) as unknown as MessageDto;

  it("formats workspace, channel, thread, and DM locators and omits unresolved targets", () => {
    const wsHref = "silverhand://workspace/silverhand";
    const chHref = "silverhand://workspace/silverhand/ui%20polish";
    const thHref = "silverhand://workspace/silverhand/ui%20polish/oBVY6RM762I2LuJe";
    const dmHref = "silverhand://dm/Norman/shiki";
    const otherDmHref = "silverhand://dm/Alice/Cindy";
    const missingChHref = "silverhand://workspace/silverhand/missing";
    const agentSpaceHref = "silverhand://workspace/Norman";

    const archivedChHref = "silverhand://workspace/silverhand/legacy";

    const msg = makeMsg(
      "m1",
      [
        `<${wsHref}>`,
        `<${chHref}>`,
        `<${thHref}>`,
        `<${dmHref}>`,
        `<${otherDmHref}>`,
        `<${missingChHref}>`,
        `<${agentSpaceHref}>`,
        `<${archivedChHref}>`,
        "`<silverhand://workspace/in-code>`",
      ].join(" "),
    );

    const sysAnchor = {
      id: "m_sys_anchor",
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "system",
      from_user_id: null,
      from_agent_id: null,
      content: "",
      metadata: {
        subtype: "thread_anchor",
        quoted_content: "Quoted context in <silverhand://workspace/Northstar/roadmap>",
      },
      created_at: 1_700_000_000_000,
    } as unknown as MessageDto;

    const collected = collectReferencedLocators(null, [
      { kind: "message", message: msg },
      { kind: "message", message: sysAnchor },
    ]);
    expect(collected.has("silverhand://workspace/in-code")).toBe(false);
    expect(collected.has("silverhand://workspace/Northstar/roadmap")).toBe(true);

    const resolved = resolveStreamLocators(collected, {
      workspaces: [
        { id: "ws1", name: "silverhand", owner_agent_id: null },
        { id: "ws_agent", name: "Norman", owner_agent_id: "a1" },
      ],
      channelsByWorkspaceId: new Map([
        [
          "ws1",
          [
            { id: "ch1", title: "ui polish", closed_at: null, archived_at: null },
            { id: "ch_arch", title: "legacy", closed_at: null, archived_at: 1_700_000_000_000 },
          ],
        ],
      ]),
      viewerHandle: "shiki",
      pairs: [
        {
          conversation_id: "dm1",
          counterpart: { status: "active", name: "Norman" },
        } as any,
      ],
    });

    expect(resolved.get(wsHref)).toEqual({
      target: { kind: "workspace", workspaceId: "ws1" },
      ref: { kind: "workspace", label: "silverhand", clickable: true },
    });
    expect(resolved.get(chHref)).toEqual({
      target: {
        kind: "channel",
        workspaceId: "ws1",
        conversationId: "ch1",
        threadRootId: null,
        closed: false,
      },
      ref: { kind: "channel", label: "silverhand / #ui polish", clickable: true },
    });
    expect(resolved.get(thHref)).toEqual({
      target: {
        kind: "channel",
        workspaceId: "ws1",
        conversationId: "ch1",
        threadRootId: "oBVY6RM762I2LuJe",
        closed: false,
      },
      ref: {
        kind: "channel",
        label: `silverhand / #ui polish / ${t("messages.thread")}`,
        clickable: true,
      },
    });
    expect(resolved.get(dmHref)).toEqual({
      target: { kind: "direct_pair", conversationId: "dm1", threadRootId: null },
      ref: { kind: "direct_pair", label: "@Norman & shiki", clickable: true },
    });
    expect(resolved.get(archivedChHref)).toEqual({
      target: {
        kind: "channel",
        workspaceId: "ws1",
        conversationId: "ch_arch",
        threadRootId: null,
        closed: true,
      },
      ref: {
        kind: "channel",
        label: "silverhand / #legacy",
        clickable: true,
        dimmed: true,
      },
    });
    // Fail-closed: DM viewer is not part of, missing channel, and Agent Space stay inert
    expect(resolved.has(otherDmHref)).toBe(false);
    expect(resolved.has(missingChHref)).toBe(false);
    expect(resolved.has(agentSpaceHref)).toBe(false);
  });
});

describe("stripMarkdownCode and collectReferencedTaskNumbers", () => {
  const makeMsg = (id: string, content: string): MessageDto =>
    ({
      id,
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "user",
      from_user_id: "u1",
      from_agent_id: null,
      content,
      metadata: null,
      created_at: 1_700_000_000_000,
    }) as unknown as MessageDto;

  it("ignores CSS hex colors in fenced/inline code and non-task bare numbers", () => {
    const content = [
      "See #task:3171, #task:2, #42, and #task:317/#task:318.",
      "Steps #1, #2, #10 and hex #123abc or word#999 should not match.",
      "Inline `#333` and ``#654321`` should not match.",
      "```css",
      ".card { color: #333; background: #123456; }",
      "```",
      "~~~css",
      "border-color: #777;",
      "~~~",
    ].join("\n");

    expect(stripMarkdownCode("a `#333` b")).toBe("a   b");
    expect(
      collectReferencedTaskNumbers(null, [{ kind: "message", message: makeMsg("m1", content) }]),
    ).toEqual([2, 42, 317, 318, 3171]);
  });

  it("strips fenced code blocks nested inside blockquotes and lists", () => {
    const nested = [
      "> ```md",
      "> #task:999 <silverhand://workspace/Northstar/in-quote-fence>",
      "> ```",
      "- item",
      "  ```md",
      "  #task:888 <silverhand://workspace/Northstar/in-list-fence>",
      "  ```",
      "Real #task:77 and <silverhand://workspace/Northstar/general>",
    ].join("\n");

    expect(
      collectReferencedTaskNumbers(null, [{ kind: "message", message: makeMsg("m2", nested) }]),
    ).toEqual([77]);
    const locators = collectReferencedLocators(null, [
      { kind: "message", message: makeMsg("m2", nested) },
    ]);
    expect(Array.from(locators.keys())).toEqual(["silverhand://workspace/Northstar/general"]);
  });
});

describe("task activity clusters and event rows", () => {
  const makeTaskMsg = (
    id: string,
    taskNumber: number,
    subtype: string,
    taskStatus: string,
  ): MessageDto =>
    ({
      id,
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "system",
      from_user_id: null,
      from_agent_id: null,
      content: `task #${taskNumber} -> ${taskStatus}`,
      metadata: {
        subtype,
        task_number: taskNumber,
        task_status: taskStatus,
      },
      created_at: 1_700_000_000_000,
    }) as unknown as MessageDto;

  it("reuses existing row projections when another message changes", () => {
    const first = makeTaskMsg("m1", 42, "task_claim", "in_progress");
    const second = makeTaskMsg("m2", 51, "task_claim", "in_progress");
    const input: ProjectStreamInput = {
      items: [
        { kind: "message", message: first },
        { kind: "message", message: second },
      ],
      dayLabels: new Map(),
      authorContinuations: new Set(),
      agentsById: new Map(),
      agentsByName: new Map(),
      humansByName: new Map(),
      channelsByName: new Map(),
      alignOwnRight: false,
      canParticipate: true,
      canMutateLinkedTask: true,
    };
    const cache = new WeakMap();
    const before = projectStreamRows(input, cache);
    const edited = makeTaskMsg("m2", 51, "task_status", "done");
    const after = projectStreamRows(
      {
        ...input,
        items: [input.items[0]!, { kind: "message", message: edited }],
      },
      cache,
    );
    expect(after[0]).toBe(before[0]);
    expect(after[1]?.v).not.toBe(before[1]?.v);
  });

  it("folds consecutive same-task events into latest-state task event rows", () => {
    const m1 = makeTaskMsg("m1", 700, "task_claim", "in_progress");
    const m2 = makeTaskMsg("m2", 700, "task_status", "done");
    const m3 = makeTaskMsg("m3", 698, "task_status", "done");

    const taskRefs = new Map([
      [700, { id: "tsk_700", task_number: 700, title: "Polish header", status: "done" as const }],
      [698, { id: "tsk_698", task_number: 698, title: "Rounded pills", status: "done" as const }],
    ]);

    const rows = projectStreamRows({
      items: [{ kind: "cluster", id: "cl1", messages: [m1, m2, m3] }],
      dayLabels: new Map(),
      authorContinuations: new Set(),
      agentsById: new Map(),
      agentsByName: new Map(),
      humansByName: new Map(),
      channelsByName: new Map(),
      taskRefsByNumber: taskRefs,
      alignOwnRight: true,
      canParticipate: true,
      canMutateLinkedTask: true,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("activity_cluster");
    expect(rows[0]?.cluster?.rows).toHaveLength(2);
    expect(rows[0]?.cluster?.rows[0]?.taskEvent).toMatchObject({
      cubeKind: "done",
      taskNumberLabel: "#700",
      taskTitle: "Polish header",
      taskId: "tsk_700",
    });
    expect(rows[0]?.cluster?.rows[1]?.taskEvent).toMatchObject({
      cubeKind: "done",
      taskNumberLabel: "#698",
      taskTitle: "Rounded pills",
      taskId: "tsk_698",
    });

    expect(
      collectReferencedTaskNumbers(null, [{ kind: "cluster", id: "cl1", messages: [m1, m2, m3] }]),
    ).toEqual([698, 700]);
  });

  it("degrades partial task events cleanly without leaking raw narration", () => {
    const msg = makeTaskMsg("m1", 700, "task_status", "done");
    const row = projectSystemMessageRow(msg);
    expect(row.taskEvent).toMatchObject({
      cubeKind: "done",
      taskNumberLabel: "#task:700",
      degradedMetaText: "Done",
    });
  });

  it("projects onboarding system rows as collapsed Markdown cards with resolved refs", () => {
    const msg = {
      id: "onb1",
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "system",
      from_user_id: null,
      from_agent_id: null,
      content:
        "You (<silverhand://agent/Doge>) have just been created.\nWrite guidance to `system_prompt.md` once <silverhand://human/shiki> answers.",
      metadata: { subtype: "onboarding" },
      created_at: 1_700_000_000_000,
    } as unknown as MessageDto;

    const row = projectSystemMessageRow(msg, {
      agentsByName: new Map([
        ["Doge", { id: "a_doge", name: "Doge", display_name: "Doge" } as any],
      ]),
      humansByName: new Map([
        ["shiki", { id: "u_shiki", name: "shiki", display_name: "shiki" } as any],
      ]),
      channelsByName: new Map(),
    });

    expect(row.layout).toBe("info");
    expect(row.collapsibleMarkdown).toMatchObject({
      badgeLabel: t("messages.onboarding"),
      previewLine: "You (@Doge) have just been created.",
      markdown: msg.content,
    });
    expect(row.collapsibleMarkdown?.defaultExpanded).toBeUndefined();
    expect(row.collapsibleMarkdown?.refs?.mentions?.Doge?.id).toBe("a_doge");
    expect(row.collapsibleMarkdown?.refs?.mentions?.shiki?.id).toBe("u_shiki");
  });

  it("collects and projects inline #artifact:<n> references while ignoring code spans", () => {
    const msg = {
      id: "m_art",
      conversation_id: "c1",
      thread_root_id: null,
      from_kind: "agent",
      from_user_id: null,
      from_agent_id: "a1",
      author: { kind: "agent", id: "a1", name: "Leo", display_name: "Leo", status: "active" },
      content: "已发布《报告》#artifact:1 和 #artifact:5/#artifact:2，忽略 `#artifact:99`",
      metadata: null,
      created_at: 1_700_000_000_000,
    } as unknown as MessageDto;

    expect(collectReferencedArtifactNumbers(null, [{ kind: "message", message: msg }])).toEqual([
      1, 2, 5,
    ]);

    const refs = buildMessageRefs(msg.content, {
      agentsByName: new Map(),
      humansByName: new Map(),
      channelsByName: new Map([["artifact", { id: "ch_art", title: "artifact" }]]),
      artifactRefsByNumber: new Map([
        [1, { id: "art_1", artifact_number: 1, title: "本机内存占用报告", status: "working" }],
      ]),
    });
    expect(refs.artifacts).toEqual({
      "1": { id: "art_1", number: 1, title: "本机内存占用报告", status: "working" },
    });
    expect(refs.channels).toBeUndefined();
  });
});
