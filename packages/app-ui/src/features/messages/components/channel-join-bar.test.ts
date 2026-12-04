import { describe, expect, it, vi } from "vitest";

import { claimNativeComposerSlot } from "@/features/messages/hooks/use-native-composer";
import { canShowChannelRowJoin } from "@/pages/chat/sidebar/channel-row-menu-items";

describe("claimNativeComposerSlot", () => {
  it("skips remove(key) when join bar hands off to composer in the same commit", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const capability = {
      sync: vi.fn().mockResolvedValue(undefined),
      remove,
      setText: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue(() => {}),
    };

    const releaseJoin = claimNativeComposerSlot(capability, "conv-1", null);
    // Simulate ChannelJoinBar unmount followed synchronously by Composer mount:
    releaseJoin();
    const releaseComposer = claimNativeComposerSlot(capability, "conv-1", null);

    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();

    // Standalone unmount removes the native composer after the microtask:
    releaseComposer();
    await Promise.resolve();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("conv-1");
  });
});

describe("canShowChannelRowJoin", () => {
  it("shows Join only for resolved non-members of unarchived open channels", () => {
    expect(canShowChannelRowJoin("nonmember", "open", false, true)).toBe(true);
    expect(canShowChannelRowJoin("member", "open", false, true)).toBe(false);
    expect(canShowChannelRowJoin("unknown", "open", false, true)).toBe(false);
    expect(canShowChannelRowJoin("nonmember", "fixed", false, true)).toBe(false);
    expect(canShowChannelRowJoin("nonmember", "open", true, true)).toBe(false);
    expect(canShowChannelRowJoin("nonmember", "open", false, false)).toBe(false);
  });
});
