import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  decodeTransportEpoch,
  decodeTransportSeq,
  type ConversationAgentRuntimeDto,
  type ServerFrame,
} from "@silverhand/shared";
import { agentRuntimeKey, agentsKey } from "@/features/channels/message-cache-core";
import { ingestChannelRuntimeAvailabilityFrame } from "./channel-runtime-availability-sync";

const isViewer = (scope: string) => scope === "viewer:u1";
const EPOCH = decodeTransportEpoch("e1");

function runtimeRow(agentId: string, hostAttached = true): ConversationAgentRuntimeDto {
  return {
    agent_id: agentId,
    scope_kind: "conversation",
    generation: 1,
    cli_session_id: null,
    pid: 42,
    status: "active",
    host_attached: hostAttached,
  };
}

function availabilityFrame(scope: string, seq: number, payload: unknown): ServerFrame {
  return {
    type: "event",
    scope,
    epoch: EPOCH,
    seq: decodeTransportSeq(seq),
    kind: AGENT_AVAILABILITY_CHANGED_EVENT,
    payload,
  };
}

describe("ingestChannelRuntimeAvailabilityFrame (#task:3334)", () => {
  it("invalidates only channel runtime caches containing the changed agent", () => {
    const qc = new QueryClient();
    qc.setQueryData(agentRuntimeKey("c1"), [runtimeRow("a1")]);
    qc.setQueryData(agentRuntimeKey("c2"), [runtimeRow("a2")]);
    const spy = vi.spyOn(qc, "invalidateQueries");

    ingestChannelRuntimeAvailabilityFrame(
      qc,
      availabilityFrame("viewer:u1", 1, { agent_id: "a1" }),
      isViewer,
    );

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: agentRuntimeKey("c1") });
  });

  it("also invalidates when the agent is on the cached channel roster", () => {
    const qc = new QueryClient();
    qc.setQueryData(agentRuntimeKey("c1"), []);
    qc.setQueryData(agentsKey("c1"), [{ agent_id: "a1", joined_at: 1 }]);
    const spy = vi.spyOn(qc, "invalidateQueries");

    ingestChannelRuntimeAvailabilityFrame(
      qc,
      availabilityFrame("viewer:u1", 2, { agent_id: "a1" }),
      isViewer,
    );

    expect(spy).toHaveBeenCalledWith({ queryKey: agentRuntimeKey("c1") });
  });

  it("invalidates all cached channel runtimes on viewer snapshot_required", () => {
    const qc = new QueryClient();
    qc.setQueryData(agentRuntimeKey("c1"), [runtimeRow("a1")]);
    qc.setQueryData(agentRuntimeKey("c2"), [runtimeRow("a2")]);
    const spy = vi.spyOn(qc, "invalidateQueries");

    const frame: ServerFrame = {
      type: "snapshot_required",
      scope: "viewer:u1",
      reason: "gap_too_large",
      epoch: EPOCH,
      currentSeq: decodeTransportSeq(5),
    };
    ingestChannelRuntimeAvailabilityFrame(qc, frame, isViewer);

    expect(spy).toHaveBeenCalledWith({ queryKey: agentRuntimeKey("c1") });
    expect(spy).toHaveBeenCalledWith({ queryKey: agentRuntimeKey("c2") });
  });

  it("ignores non-viewer scopes and malformed payloads", () => {
    const qc = new QueryClient();
    qc.setQueryData(agentRuntimeKey("c1"), [runtimeRow("a1")]);
    const spy = vi.spyOn(qc, "invalidateQueries");

    ingestChannelRuntimeAvailabilityFrame(
      qc,
      availabilityFrame("viewer:other", 1, { agent_id: "a1" }),
      isViewer,
    );
    ingestChannelRuntimeAvailabilityFrame(
      qc,
      availabilityFrame("viewer:u1", 2, { wrong: true }),
      isViewer,
    );

    expect(spy).not.toHaveBeenCalled();
  });
});
