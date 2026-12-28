import { describe, expect, it } from "vitest";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import type { PickerItem } from "@/features/messages/model/composer-picker";
import {
  resolveArtifactComposerDirectory,
  spliceMentionPick,
  spliceMentionTrigger,
} from "./use-artifact-mentions";

describe("resolveArtifactComposerDirectory", () => {
  it("uses the artifact's own workspace directory whenever workspaceId is present", () => {
    const inherited: ComposerDirectory = { kind: "viewer", counterpartAgent: null };
    expect(resolveArtifactComposerDirectory("ws_123", inherited)).toEqual({
      kind: "workspace",
      workspaceId: "ws_123",
      workspaceName: null,
      hasChannelNamespace: false,
    });
  });

  it("inherits the parent conversation directory for DM artifacts without a workspace", () => {
    const inherited: ComposerDirectory = {
      kind: "viewer",
      counterpartAgent: {
        id: "ag_1",
        name: "Shannon",
        display_name: "Shannon",
        avatar_url: null,
        runtime: "claude",
      },
    };
    expect(resolveArtifactComposerDirectory(null, inherited)).toBe(inherited);
  });

  it("falls back to viewer arm when neither workspaceId nor inherited directory is given", () => {
    expect(resolveArtifactComposerDirectory(undefined, undefined)).toEqual({
      kind: "viewer",
      counterpartAgent: null,
    });
  });
});

describe("spliceMentionPick", () => {
  const agentItem: PickerItem = {
    kind: "agent",
    inConversation: true,
    agent: {
      id: "ag_1",
      name: "Shannon",
      display_name: "Shannon",
      avatar_url: null,
      runtime: "claude",
    },
  };

  it("replaces the active @query span and appends a trailing space", () => {
    expect(spliceMentionPick("请看下 @sha 这里", { pos: 4, query: "sha" }, agentItem)).toEqual({
      text: "请看下 @Shannon  这里",
      caret: 13,
    });
  });

  it("works directly after CJK prose without spaces", () => {
    expect(spliceMentionPick("谢谢@sh", { pos: 2, query: "sh" }, agentItem)).toEqual({
      text: "谢谢@Shannon ",
      caret: 11,
    });
  });
});

describe("spliceMentionTrigger", () => {
  it("pads a space after ASCII word or slash characters", () => {
    expect(spliceMentionTrigger("hello", 5)).toEqual({ text: "hello @", caret: 7 });
    expect(spliceMentionTrigger("path/", 5)).toEqual({ text: "path/ @", caret: 7 });
  });

  it("inserts directly at start, after whitespace, or after CJK text", () => {
    expect(spliceMentionTrigger("", 0)).toEqual({ text: "@", caret: 1 });
    expect(spliceMentionTrigger("hi ", 3)).toEqual({ text: "hi @", caret: 4 });
    expect(spliceMentionTrigger("请看下", 3)).toEqual({ text: "请看下@", caret: 4 });
  });
});
