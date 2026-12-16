import { describe, expect, it } from "vitest";
import type { MessageDto } from "@silverhand/shared";
import { buildQuotedMessagePreview, formatQuotedPreviewText } from "./quote-reply-to-composer";
import {
  clearComposerDraft,
  patchComposerDraftQuoteReply,
  readComposerDraft,
} from "./composer-draft-cache";
import { prepareSendMessageBody } from "@/features/channels/send-message";

function makeMessage(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "msg-orig",
    conversation_id: "conv-1",
    from_kind: "agent",
    from_agent_id: "agent-1",
    from_user_id: null,
    author: {
      status: "active",
      kind: "agent",
      id: "agent-1",
      name: "Shannon",
      display_name: "Shannon",
      runtime: "claude",
      avatar_url: "/api/agents/agent-1/avatar?v=1",
    },
    content: "Line one\n\n   line two   with   spaces",
    metadata: null,
    attachments: null,
    reactions: null,
    seq: 1 as MessageDto["seq"],
    created_at: 1000,
    thread_root_id: null,
    linked_task: null,
    ...overrides,
  };
}

describe("quote reply helpers", () => {
  it("builds a collapsed preview with attachment summary when present", () => {
    const preview = buildQuotedMessagePreview(
      makeMessage({
        attachments: [
          {
            id: "att-1",
            filename: "diagram.png",
            size: 1024,
            content_type: "image/png",
          },
          {
            id: "att-2",
            filename: "notes.md",
            size: 512,
            content_type: "text/markdown",
          },
        ],
      }),
    );

    expect(preview.id).toBe("msg-orig");
    expect(preview.excerpt).toBe("Line one line two with spaces");
    expect(preview.attachments).toEqual({
      count: 2,
      first_kind: "image",
      first_filename: "diagram.png",
    });
  });

  it("persists and clears quoteReply per draftKey without touching other streams", () => {
    const preview = buildQuotedMessagePreview(makeMessage());
    clearComposerDraft("conv-1");
    clearComposerDraft("conv-1#cluster#root-1");

    patchComposerDraftQuoteReply("conv-1", preview);
    expect(readComposerDraft("conv-1")?.quoteReply?.id).toBe("msg-orig");
    expect(readComposerDraft("conv-1#cluster#root-1")).toBeNull();

    patchComposerDraftQuoteReply("conv-1", null);
    expect(readComposerDraft("conv-1")).toBeNull();
  });

  it("attaches quote_message_id orthogonally to reply_to_message_id in prepareSendMessageBody", async () => {
    const mainline = await prepareSendMessageBody({
      channelId: "conv-1",
      input: { content: "hi", quoteMessageId: "msg-orig" },
    });
    expect(mainline).toEqual({ content: "hi", quote_message_id: "msg-orig" });

    const inThread = await prepareSendMessageBody({
      channelId: "conv-1",
      threadRootId: "root-1",
      input: { content: "hi", quoteMessageId: "msg-in-thread" },
    });
    expect(inThread).toEqual({
      content: "hi",
      reply_to_message_id: "root-1",
      quote_message_id: "msg-in-thread",
    });
  });

  it("formats quote preview excerpts through plainTextFromMarkdown", () => {
    const preview = buildQuotedMessagePreview(
      makeMessage({
        content:
          "<silverhand://human/shiki> shipped **`3c6c914fb`** in <silverhand://workspace/silverhand/UI%2FUX%20优化>",
      }),
    );

    expect(formatQuotedPreviewText(preview)).toBe("@shiki shipped 3c6c914fb in #UI/UX 优化");
  });
});
