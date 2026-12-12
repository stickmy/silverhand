import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MessageDto, TaskSummaryDto, TaskSystemMetadata } from "@silverhand/shared";
import { decodeMessageSeq } from "@silverhand/shared";
import { SystemActivityCluster, TaskFoldTimeline } from "./system-activity-cluster";
import { TaskRefContextProvider } from "@/features/tasks/components/task-ref-context";
import { taskBoardCacheScope, taskByNumberKey } from "@/features/tasks/hooks/use-task-by-number";
import { type TaskHistoryEntry, taskHistoryKey } from "@/features/tasks/hooks/use-task-history";

/** Minimal MessageDto factory — same shape as Markdown.test's helper,
 *  duplicated locally so the cluster tests don't reach into another
 *  test file's private helpers. */
function makeSystemMessage(
  subtype: string,
  metadata: Record<string, unknown>,
  overrides: Partial<Omit<MessageDto, "seq">> & { seq?: number } = {},
): MessageDto {
  const { seq, ...rest } = overrides;
  return {
    id: "sys-cluster-1",
    conversation_id: "conv-1",
    from_kind: "system",
    from_agent_id: null,
    from_user_id: null,
    author: null,
    content: "",
    metadata: { subtype, ...metadata },
    attachments: null,
    seq: decodeMessageSeq(seq ?? 1),
    created_at: 0,
    thread_root_id: null,
    linked_task: null,
    reactions: null,
    ...rest,
  };
}

function seededTask(overrides: Partial<TaskSummaryDto> = {}): TaskSummaryDto {
  return {
    id: "task-42",
    task_number: 42,
    place: {
      kind: "workspace",
      conversation_id: "chan-1",
      workspace_id: "ws-1",
      channel_name: "general",
    },
    thread_root_id: null,
    status: "todo",
    title: "wire registry",
    assignee: null,
    creator: { type: "agent", id: "a-alice", name: "Alice" },
    created_at: 0,
    closed_at: null,
    ...overrides,
  };
}

function renderCluster(messages: MessageDto[], seededTasks: TaskSummaryDto[] = []): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const t of seededTasks) {
    if (t.place.kind !== "workspace") throw new Error("workspace fixture expected");
    qc.setQueryData(
      taskByNumberKey(
        taskBoardCacheScope({ workspaceId: t.place.workspace_id, conversationId: "conv-1" }),
        t.task_number,
      ),
      t,
    );
  }
  return renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: "/" },
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          TaskRefContextProvider,
          { value: { workspaceId: "ws-1", conversationId: "conv-1", onOpenTask: () => undefined } },
          React.createElement(SystemActivityCluster, {
            messages,
            channelsByName: new Map(),
            onOpenChannelRef: () => undefined,
          }),
        ),
      ),
    ),
  );
}

const fullTaskMeta = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  task_number: 42,
  task_status: "todo",
  task_id: "task-42",
  task_message_id: "msg-task-42",
  task_title: "wire registry",
  task_assignee: null,
  actor: { kind: "agent", id: "a-alice", name: "Alice" },
  ...overrides,
});

describe("SystemActivityCluster (PR-10)", () => {
  it("wraps the run in `.system-activity-cluster` and exposes the row count via data attribute", () => {
    const a = makeSystemMessage("task_create", fullTaskMeta(), { id: "a" });
    const b = makeSystemMessage("task_status", fullTaskMeta({ task_status: "in_review" }), {
      id: "b",
    });
    const html = renderCluster([a, b], [seededTask({ status: "in_review" })]);
    // The cluster's outermost element carries the row-count data marker.
    expect(html).toMatch(/^<div[^>]*\bdata-system-activity-cluster="2"/);
  });

  it("shows consecutive events on one task as its latest line without verbose change/return counters, and keeps other tasks apart", () => {
    const a = makeSystemMessage("task_status", fullTaskMeta({ task_status: "in_progress" }), {
      id: "a",
    });
    const b = makeSystemMessage("task_status", fullTaskMeta({ task_status: "in_review" }), {
      id: "b",
    });
    const c = makeSystemMessage("task_status", fullTaskMeta({ task_status: "in_progress" }), {
      id: "c",
    });
    const d = makeSystemMessage("task_unclaim", fullTaskMeta({ task_status: "todo" }), { id: "d" });
    const folded = renderCluster([a, b, c, d], [seededTask()]);
    expect(folded.match(/data-system-event-row="1"/g) ?? []).toHaveLength(1);
    expect(folded).toContain('data-task-event-dot="unclaim"');
    expect(folded).not.toContain("data-task-fold-count");
    expect(folded).not.toContain("data-task-fold-returns");
    expect(folded).toContain("data-task-fold-toggle");

    const other = makeSystemMessage("task_create", fullTaskMeta({ task_number: 7 }), { id: "e" });
    const apart = renderCluster([a, other], [seededTask()]);
    expect(apart.match(/data-system-event-row="1"/g) ?? []).toHaveLength(2);
  });

  it("faithfully renders whatever subtypes it is handed, without re-gating (defensive passthrough)", () => {
    // DEFENSIVE-INPUT test — NOT a grouping contract. The decision of
    // which subtypes actually cluster lives in `group-messages.ts`, and
    // since #task:1145 `session_cleared` / `rename` are NOT clusterable
    // (they render standalone). This test only pins that the cluster
    // component is a dumb passthrough: if some caller ever hands it a
    // mixed/arbitrary message list, it renders each subtype via the
    // standalone SystemMessage renderer instead of dropping or
    // re-filtering rows. Using non-clusterable subtypes here on purpose,
    // to prove the renderer doesn't second-guess its input.
    const a = makeSystemMessage("task_claim", fullTaskMeta(), { id: "a" });
    const b = makeSystemMessage(
      "session_cleared",
      {
        agent_id: "a-bob",
        agent_name: "Bob",
        actor_user_id: "local",
        previous_cli_session_id_prefix: "fbe21c8a",
        was_running: true,
      },
      { id: "b" },
    );
    const c = makeSystemMessage(
      "rename",
      { old_name: "version2", new_name: "version3" },
      { id: "c" },
    );
    const html = renderCluster([a, b, c], [seededTask()]);
    // task event signal
    expect(html).toContain("data-task-event-dot");
    expect(html).toContain('data-task-ref="42"');
    // session_cleared signal
    expect(html).toContain('data-session-cleared="1"');
    // rename signal
    expect(html).toContain('data-rename-row="1"');
  });

  it("a 1-element cluster still uses the cluster wrapper (so even a lone audit row visually demotes)", () => {
    // Even a stray task event between two real messages should drop
    // below real-message visual weight. The grouping pass produces a
    // 1-element cluster for it; the renderer must not optimize that
    // away into a bare `<SystemMessage>` (which would re-attach the
    // standalone chunky `px-4 py-1.5` padding).
    const only = makeSystemMessage("task_claim", fullTaskMeta(), { id: "only" });
    const html = renderCluster([only], [seededTask()]);
    expect(html).toMatch(/^<div[^>]*\bdata-system-activity-cluster="1"/);
    expect(html).toContain('data-system-event-row="1"');
  });
});

function makeHistoryEntry(
  id: string,
  createdAt: number,
  meta: Partial<TaskSystemMetadata> & { subtype: TaskSystemMetadata["subtype"] },
): TaskHistoryEntry {
  return {
    id,
    createdAt,
    meta: {
      task_id: "task-42",
      task_number: 42,
      task_status: "in_progress",
      task_title: "wire registry",
      task_assignee: null,
      actor: { kind: "agent", id: "a-alice", name: "Alice" },
      ...meta,
    } as TaskSystemMetadata,
  };
}

function renderFoldTimeline(entries: TaskHistoryEntry[], initialShowAll = false): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(taskHistoryKey("task-42"), entries);
  return renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: "/" },
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(TaskFoldTimeline, { taskId: "task-42", initialShowAll }),
      ),
    ),
  );
}

describe("TaskFoldTimeline — preview truncation, scroll cap, and lifetime round numbering", () => {
  // 8 entries newest-first spanning 3 in_progress rounds:
  // oldest -> newest: create, in_progress (r1), in_review, in_progress (r2), edit, in_review, in_progress (r3), in_review
  const longHistory: TaskHistoryEntry[] = [
    makeHistoryEntry("e8", 8_000, { subtype: "task_status", task_status: "in_review" }),
    makeHistoryEntry("e7", 7_000, { subtype: "task_status", task_status: "in_progress" }),
    makeHistoryEntry("e6", 6_000, { subtype: "task_status", task_status: "in_review" }),
    makeHistoryEntry("e5", 5_000, { subtype: "task_edit", task_status: "in_progress" }),
    makeHistoryEntry("e4", 4_000, { subtype: "task_status", task_status: "in_progress" }),
    makeHistoryEntry("e3", 3_000, { subtype: "task_status", task_status: "in_review" }),
    makeHistoryEntry("e2", 2_000, { subtype: "task_status", task_status: "in_progress" }),
    makeHistoryEntry("e1", 1_000, { subtype: "task_create", task_status: "todo" }),
  ];

  it("shows only the newest 5 items by default without a scroll container, preserving lifetime round numbers", () => {
    const html = renderFoldTimeline(longHistory, false);
    expect(html.match(/data-task-history-item/g) ?? []).toHaveLength(5);
    expect(html).toContain('data-task-fold-expanded="preview"');
    expect(html).not.toContain("data-task-fold-scroll");
    expect(html).toContain("data-task-fold-more");
    expect(html).toContain("8");
    // e7 is lifetime round 3 and e4 is lifetime round 2 — NOT misnumbered as round 2 / round 1.
    expect(html).toContain("round 3");
    expect(html).toContain("round 2");
    expect(html).not.toContain("round 1");
  });

  it("wraps all items inside the max-height scroll container when expanded to full history", () => {
    const html = renderFoldTimeline(longHistory, true);
    expect(html.match(/data-task-history-item/g) ?? []).toHaveLength(8);
    expect(html).toContain('data-task-fold-expanded="all"');
    expect(html).toContain("data-task-fold-scroll");
    expect(html).toContain("data-task-fold-more");
    expect(html).toContain("round 3");
    expect(html).toContain("round 2");
    expect(html).toContain("round 1");
  });

  it("omits both the scroll wrapper and show-more button when history has <= 5 entries", () => {
    const shortHistory = longHistory.slice(0, 5);
    const html = renderFoldTimeline(shortHistory, false);
    expect(html.match(/data-task-history-item/g) ?? []).toHaveLength(5);
    expect(html).not.toContain("data-task-fold-scroll");
    expect(html).not.toContain("data-task-fold-more");
  });
});
