import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { claimNativeComposerSlot } from "@/features/messages/hooks/use-native-composer";
import { canShowChannelRowJoin } from "@/pages/chat/sidebar/channel-row-menu-items";
import { ChannelJoinBar } from "./channel-join-bar";

// The composer-slot affordance a non-member sees when browsing a public
// channel. These lock the behavior that matters: the Join action is live while
// idle and inert while a join is in flight (no double-submit). Deliberately NOT
// asserting the label copy, sizes, or spacing — those are visual/copy-review
// concerns, not behavior (ratified test guidelines).

describe("ChannelJoinBar", () => {
  function countButtons(html: string): number {
    return (html.match(/<button\b/g) ?? []).length;
  }

  it("idle: exactly one Join action, enabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChannelJoinBar, { onJoin: () => {}, joining: false }),
    );
    // The bar must carry exactly one real `<button>` action — guards against
    // the component decaying into an inert `<div>` where "no disabled" would
    // pass vacuously.
    expect(countButtons(html)).toBe(1);
    // The `disabled` ATTRIBUTE is absent when idle (Tailwind `disabled:` utility
    // classes always appear in the markup, so match the attribute precisely).
    expect(html).not.toContain('disabled=""');
  });

  it("joining: the single action is disabled (no double-submit)", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChannelJoinBar, { onJoin: () => {}, joining: true }),
    );
    expect(countButtons(html)).toBe(1);
    expect(html).toContain('disabled=""');
  });

  it("closed channel: the single action is disabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChannelJoinBar, {
        onJoin: () => {},
        joining: false,
        disabled: true,
      }),
    );
    expect(countButtons(html)).toBe(1);
    expect(html).toContain('disabled=""');
  });
});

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
