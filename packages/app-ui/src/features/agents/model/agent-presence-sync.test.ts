import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  AGENT_PRESENCE_CHANGED_EVENT,
  decodeTransportEpoch,
  decodeTransportSeq,
  type ServerFrame,
} from "@silverhand/shared";
import { api } from "@/lib/api";
import {
  agentAvailabilityKey,
  agentAvailabilityQueryOptions,
  agentPresenceKey,
  agentPresenceQueryOptions,
} from "../hooks/hooks";
import { decideAgentPresenceSyncAction, ingestAgentPresenceSyncFrame } from "./agent-presence-sync";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

const VIEWER_SCOPE = "viewer:u-1";
const EPOCH = decodeTransportEpoch("ep-1");
const SEQ = decodeTransportSeq(1);
const isViewerScope = (scope: string) => scope === VIEWER_SCOPE;

function eventFrame(
  kind: string,
  payload: Record<string, unknown>,
  scope = VIEWER_SCOPE,
): ServerFrame {
  return {
    type: "event",
    scope,
    epoch: EPOCH,
    seq: SEQ,
    kind,
    payload,
  };
}

function snapshotRequiredFrame(scope = VIEWER_SCOPE): ServerFrame {
  return {
    type: "snapshot_required",
    scope,
    reason: "gap_too_large",
    epoch: EPOCH,
    currentSeq: SEQ,
  };
}

describe("decideAgentPresenceSyncAction", () => {
  it("routes agent_availability_changed on viewer scope to availability invalidation", () => {
    expect(
      decideAgentPresenceSyncAction(
        eventFrame(AGENT_AVAILABILITY_CHANGED_EVENT, { agent_id: "a-1" }),
        isViewerScope,
      ),
    ).toEqual({ kind: "invalidate-availability", agentId: "a-1" });
  });

  it("routes agent_presence_changed on viewer scope to presence invalidation", () => {
    expect(
      decideAgentPresenceSyncAction(
        eventFrame(AGENT_PRESENCE_CHANGED_EVENT, { agent_id: "a-1" }),
        isViewerScope,
      ),
    ).toEqual({ kind: "invalidate-presence", agentId: "a-1" });
  });

  it("routes viewer snapshot_required to invalidate-all", () => {
    expect(decideAgentPresenceSyncAction(snapshotRequiredFrame(), isViewerScope)).toEqual({
      kind: "invalidate-all",
    });
  });

  it("ignores non-viewer scopes, unrelated event kinds, and malformed payloads", () => {
    expect(
      decideAgentPresenceSyncAction(
        eventFrame(AGENT_AVAILABILITY_CHANGED_EVENT, { agent_id: "a-1" }, "viewer:other"),
        isViewerScope,
      ),
    ).toBeNull();
    expect(decideAgentPresenceSyncAction(snapshotRequiredFrame("app"), isViewerScope)).toBeNull();
    expect(
      decideAgentPresenceSyncAction(
        eventFrame("agent_changed", { agent_id: "a-1" }),
        isViewerScope,
      ),
    ).toBeNull();
    expect(
      decideAgentPresenceSyncAction(
        eventFrame(AGENT_AVAILABILITY_CHANGED_EVENT, { wrong: 1 }),
        isViewerScope,
      ),
    ).toBeNull();
    expect(
      decideAgentPresenceSyncAction(
        eventFrame(AGENT_PRESENCE_CHANGED_EVENT, { wrong: 1 }),
        isViewerScope,
      ),
    ).toBeNull();
  });
});

describe("ingestAgentPresenceSyncFrame", () => {
  let qc: QueryClient;

  beforeEach(() => {
    vi.mocked(api).mockReset();
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    qc.clear();
  });

  it("keeps availability and presence strictly orthogonal per agent", () => {
    qc.setQueryData(agentAvailabilityKey("a-1"), "online");
    qc.setQueryData(agentPresenceKey("a-1"), { running: true });
    qc.setQueryData(agentAvailabilityKey("a-2"), "offline");
    qc.setQueryData(["agents", "a-1"], { view: "privileged", agent: { id: "a-1" } });

    ingestAgentPresenceSyncFrame(
      qc,
      eventFrame(AGENT_AVAILABILITY_CHANGED_EVENT, { agent_id: "a-1" }),
      isViewerScope,
    );

    expect(qc.getQueryState(agentAvailabilityKey("a-1"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(agentPresenceKey("a-1"))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(agentAvailabilityKey("a-2"))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["agents", "a-1"])?.isInvalidated).toBe(false);

    ingestAgentPresenceSyncFrame(
      qc,
      eventFrame(AGENT_PRESENCE_CHANGED_EVENT, { agent_id: "a-1" }),
      isViewerScope,
    );

    expect(qc.getQueryState(agentPresenceKey("a-1"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(agentAvailabilityKey("a-2"))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["agents", "a-1"])?.isInvalidated).toBe(false);
  });

  it("snapshot_required invalidates only cached availability and presence entries", () => {
    qc.setQueryData(agentAvailabilityKey("a-1"), "online");
    qc.setQueryData(agentPresenceKey("a-1"), { running: true });
    qc.setQueryData(agentAvailabilityKey("a-2"), "offline");
    qc.setQueryData(["agents", "a-1"], { view: "privileged", agent: { id: "a-1" } });
    qc.setQueryData(["agents", "a-1", "workspace", "tree", "home"], { entries: [] });

    ingestAgentPresenceSyncFrame(qc, snapshotRequiredFrame(), isViewerScope);

    expect(qc.getQueryState(agentAvailabilityKey("a-1"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(agentPresenceKey("a-1"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(agentAvailabilityKey("a-2"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["agents", "a-1"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["agents", "a-1", "workspace", "tree", "home"])?.isInvalidated).toBe(
      false,
    );
  });

  it("marks off-screen warm entries stale so returning via a reused QueryObserver refetches immediately (#task:3335)", async () => {
    // Seed DM-A (offline) → switch mounted observer to DM-B → while off-screen,
    // A comes online → switch the SAME observer back to DM-A without unmounting.
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === "/api/agents/a-1/availability") return { availability: "offline" };
      if (path === "/api/agents/a-2/availability") return { availability: "online" };
      throw new Error(`unexpected path: ${path}`);
    });

    const observer = new QueryObserver(qc, agentAvailabilityQueryOptions(qc, "a-1"));
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("offline"));

    // Switch DM-A → DM-B on the same observer (no unmount).
    observer.setOptions(agentAvailabilityQueryOptions(qc, "a-2"));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("online"));

    // While viewing DM-B, A becomes online. App-shell sync marks A's inactive
    // cache stale WITHOUT firing a background request while A is off-screen.
    vi.mocked(api).mockResolvedValue({ availability: "online" });
    const callsBeforeEvent = vi.mocked(api).mock.calls.length;
    ingestAgentPresenceSyncFrame(
      qc,
      eventFrame(AGENT_AVAILABILITY_CHANGED_EVENT, { agent_id: "a-1" }),
      isViewerScope,
    );
    expect(vi.mocked(api).mock.calls.length).toBe(callsBeforeEvent);
    expect(qc.getQueryState(agentAvailabilityKey("a-1"))?.isInvalidated).toBe(true);

    // Switch DM-B → DM-A on the SAME mounted observer: must refetch immediately!
    observer.setOptions(agentAvailabilityQueryOptions(qc, "a-1"));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("online"));
    expect(vi.mocked(api).mock.calls.length).toBe(callsBeforeEvent + 1);

    unsubscribe();
  });

  it("refetches warm presence on return to DM-A after off-screen agent_presence_changed", async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === "/api/agents/a-1/presence") return { running: false };
      if (path === "/api/agents/a-2/presence") return { running: false };
      throw new Error(`unexpected path: ${path}`);
    });

    const observer = new QueryObserver(qc, agentPresenceQueryOptions(qc, "a-1"));
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.running).toBe(false));

    observer.setOptions(agentPresenceQueryOptions(qc, "a-2"));
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.running).toBe(false));

    vi.mocked(api).mockResolvedValue({ running: true });
    ingestAgentPresenceSyncFrame(
      qc,
      eventFrame(AGENT_PRESENCE_CHANGED_EVENT, { agent_id: "a-1" }),
      isViewerScope,
    );

    observer.setOptions(agentPresenceQueryOptions(qc, "a-1"));
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.running).toBe(true));

    unsubscribe();
  });
});

describe("app-shell sync ownership fence (#task:3335)", () => {
  it("mounts useAgentPresenceSync in useAppShellGlobalSync and keeps agent presence read hooks WS-free", () => {
    const effectsSource = readFileSync(resolve(__dirname, "../../app-shell/effects.ts"), "utf8");
    const hooksSource = readFileSync(resolve(__dirname, "../hooks/hooks.ts"), "utf8");

    expect(effectsSource).toContain("useAgentPresenceSync()");
    expect(hooksSource).not.toContain("onWsFrame");
    expect(hooksSource).not.toContain("subscribeViewerScope");
  });
});
