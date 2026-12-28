import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import {
  ARTIFACT_PREFIX,
  BARE_TASK_PREFIX,
  CHANNEL_PREFIX,
  CONVERSATION_PREFIX,
  MENTION_PREFIX,
  remarkRefs,
  TASK_PREFIX,
} from "./remark-refs";
import { AUTHORED_HREF_PROP, isPluginLink, isReferenceScheme } from "./reference-href";

interface ExpectedToken {
  kind: "text" | "mention" | "channel" | "conv" | "task" | "artifact" | "bare_task";
  value?: string;
  id?: string;
  text?: string;
}

interface SharedFixture {
  textCases: Array<{
    name: string;
    taskReferences: "resolve" | "raw";
    input: string;
    expected: ExpectedToken[];
  }>;
  markdownCases: Array<{
    name: string;
    taskReferences: "resolve" | "raw";
    input: string;
    expectedAutolinks: string[];
    expectedInertDestinations: string[];
  }>;
}

const fixturePath = resolve(
  import.meta.dirname,
  "../../../../../shared/fixtures/markdown-refs.json",
);
const fixture: SharedFixture = JSON.parse(readFileSync(fixturePath, "utf8"));

function coalesceText(tokens: ExpectedToken[]): ExpectedToken[] {
  const out: ExpectedToken[] = [];
  for (const tok of tokens) {
    const prev = out[out.length - 1];
    if (tok.kind === "text" && prev?.kind === "text") {
      prev.value = (prev.value ?? "") + (tok.value ?? "");
    } else {
      out.push({ ...tok });
    }
  }
  return out;
}

function runTextCase(input: string, taskReferences: "resolve" | "raw"): ExpectedToken[] {
  const tree: any = {
    type: "root",
    children: [{ type: "paragraph", children: [{ type: "text", value: input }] }],
  };
  remarkRefs({ taskReferences })(tree, { toString: () => input });
  const tokens: ExpectedToken[] = [];
  for (const node of tree.children[0].children) {
    if (node.type === "text") {
      tokens.push({ kind: "text", value: node.value });
      continue;
    }
    if (node.type === "link") {
      const url: string = node.url ?? "";
      const text: string = node.children?.[0]?.value ?? "";
      if (url.startsWith(MENTION_PREFIX)) {
        tokens.push({ kind: "mention", id: url.slice(MENTION_PREFIX.length), text });
      } else if (url.startsWith(CHANNEL_PREFIX)) {
        tokens.push({ kind: "channel", id: url.slice(CHANNEL_PREFIX.length), text });
      } else if (url.startsWith(CONVERSATION_PREFIX)) {
        tokens.push({ kind: "conv", id: url.slice(CONVERSATION_PREFIX.length), text });
      } else if (url.startsWith(TASK_PREFIX)) {
        tokens.push({ kind: "task", id: url.slice(TASK_PREFIX.length), text });
      } else if (url.startsWith(ARTIFACT_PREFIX)) {
        tokens.push({ kind: "artifact", id: url.slice(ARTIFACT_PREFIX.length), text });
      } else if (url.startsWith(BARE_TASK_PREFIX)) {
        tokens.push({ kind: "bare_task", id: url.slice(BARE_TASK_PREFIX.length), text });
      }
    }
  }
  return coalesceText(tokens);
}

describe("remarkRefs shared cross-platform fixture", () => {
  for (const tc of fixture.textCases) {
    it(tc.name, () => {
      expect(runTextCase(tc.input, tc.taskReferences)).toEqual(tc.expected);
    });
  }

  for (const mc of fixture.markdownCases) {
    it(mc.name, () => {
      const autolinks: string[] = [];
      const inert: string[] = [];
      renderToStaticMarkup(
        React.createElement(
          ReactMarkdown,
          {
            remarkPlugins: [remarkGfm, [remarkRefs, { taskReferences: mc.taskReferences }]],
            urlTransform: (url) => (isReferenceScheme(url) ? url : url),
            components: {
              a: ({ href, node, children }) => {
                if (typeof href === "string" && isReferenceScheme(href)) {
                  if (isPluginLink(node)) {
                    autolinks.push(String(node?.properties?.[AUTHORED_HREF_PROP] ?? ""));
                  } else {
                    inert.push(href);
                  }
                }
                return React.createElement("a", { href }, children);
              },
            },
          },
          mc.input,
        ),
      );
      expect(autolinks).toEqual(mc.expectedAutolinks);
      expect(inert).toEqual(mc.expectedInertDestinations);
    });
  }
});
