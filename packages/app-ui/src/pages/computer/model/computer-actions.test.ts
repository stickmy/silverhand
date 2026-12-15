import { describe, expect, it } from "vitest";
import type { HostDto } from "@silverhand/shared";
import { computerActions, type ComputerActionsInput } from "./computer-actions";

const VIEWER = "viewer-1";
const CURRENT = "host-current";
const OTHER = "host-other";

function makeHost(overrides: Partial<HostDto>): HostDto {
  return {
    id: OTHER,
    name: "other",
    kind: "remote",
    created_at: 0,
    revoked_at: null,
    last_seen_at: null,
    activated_at: 0,
    finalized_at: 0,
    connected_host_name: null,
    provisioning_source: "user_invite",
    status: "active",
    placeable: true,
    creator_user_id: VIEWER,
    display_label: null,
    ...overrides,
  } as HostDto;
}

function run(input: Partial<ComputerActionsInput> & { host: HostDto }) {
  return computerActions({
    viewerId: VIEWER,
    ...input,
  });
}

describe("computerActions — unified delete lifecycle invariants", () => {
  it("app-managed → delete only (no connection)", () => {
    const result = run({
      host: makeHost({
        id: CURRENT,
        kind: "local",
        provisioning_source: "app_install",
      }),
    });
    expect(result).toEqual({
      connection: false,
      delete: true,
    });
  });

  it("user-managed → connection + delete", () => {
    const result = run({
      host: makeHost({
        id: OTHER,
        provisioning_source: "user_invite",
      }),
    });
    expect(result).toEqual({
      connection: true,
      delete: true,
    });
  });
});

describe("computerActions — ownership & provisioning gates", () => {
  it("non-owner sees no mutations", () => {
    const result = run({
      host: makeHost({
        id: CURRENT,
        provisioning_source: "app_install",
        creator_user_id: "someone-else",
      }),
    });
    expect(result).toEqual({
      connection: false,
      delete: false,
    });
  });

  it("unauthenticated viewer sees no mutations", () => {
    const result = computerActions({
      host: makeHost({ id: CURRENT, provisioning_source: "app_install" }),
      viewerId: null,
    });
    expect(result).toEqual({
      connection: false,
      delete: false,
    });
  });

  it("active `system` row fails closed to NONE", () => {
    const result = run({
      host: makeHost({
        id: CURRENT,
        provisioning_source: "system",
      }),
    });
    expect(result).toEqual({
      connection: false,
      delete: false,
    });
  });
});
