// Exercise the actual frontend ESLint config and TS parser on the three iOS native
// architecture rules (`native-css-geometry`, `native-view-logic`, `permission-predicate-home`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

const eslint = new ESLint();

async function ruleMessages(code, filePath, ruleId) {
  const [result] = await eslint.lintText(code, { filePath });
  assert.equal(result.fatalErrorCount, 0);
  return result.messages.filter((m) => m.ruleId === ruleId).map((m) => m.message);
}

test('native-css-geometry blocks CSS geometry reads and var() regexes in native projections', async () => {
  const hits = await ruleMessages(
    `
    export function sample(el: HTMLElement) {
      const style = getComputedStyle(el);
      const r = style.getPropertyValue("--pane-radius");
      const w = Number.parseFloat(style.borderTopWidth);
      const re = /var\\(--x\\)/g;
      return { r, w, re };
    }
    `,
    'packages/app-ui/src/features/demo/native-demo.tsx',
    'silverhand/native-css-geometry',
  );
  assert.equal(hits.length, 3);
});

test('native-css-geometry allows reading color tokens in native projections', async () => {
  const hits = await ruleMessages(
    `
    export function sample(el: HTMLElement) {
      const style = getComputedStyle(el);
      return {
        bg: style.getPropertyValue("--bg-base").trim(),
        border: style.getPropertyValue("--border-subtle").trim(),
      };
    }
    `,
    'packages/app-ui/src/features/demo/native-demo.tsx',
    'silverhand/native-css-geometry',
  );
  assert.equal(hits.length, 0);
});

test('native-view-logic blocks importing non-component logic from web .tsx views into native files', async () => {
  const hits = await ruleMessages(
    `
    import { WorkspaceSettingsDialog } from "@/features/workspaces/workspace-settings-dialog";
    import { channelInitial } from "@/features/conversations/components/channel-avatar";
    export { WorkspaceSettingsDialog, channelInitial };
    `,
    'packages/app-ui/src/features/demo/native-demo.tsx',
    'silverhand/native-view-logic',
  );
  assert.equal(hits.length, 1);
  assert.match(hits[0], /'channelInitial'/);
});

test('native-view-logic allows importing shared logic from .ts model modules', async () => {
  const hits = await ruleMessages(
    `
    import { canRenameWorkspace } from "@/features/workspaces/workspace-permissions";
    export { canRenameWorkspace };
    `,
    'packages/app-ui/src/features/demo/native-demo.tsx',
    'silverhand/native-view-logic',
  );
  assert.equal(hits.length, 0);
});

test('permission-predicate-home blocks inline role comparisons outside *permissions.ts', async () => {
  const bad = await ruleMessages(
    `
    export function canDo(viewerRole: string | null) {
      return viewerRole === "owner" || viewerRole === "admin";
    }
    `,
    'packages/app-ui/src/features/workspaces/some-view.tsx',
    'silverhand/permission-predicate-home',
  );
  assert.equal(bad.length, 2);

  const ok = await ruleMessages(
    `
    export function canDo(viewerRole: string | null) {
      return viewerRole === "owner" || viewerRole === "admin";
    }
    `,
    'packages/app-ui/src/features/workspaces/some-permissions.ts',
    'silverhand/permission-predicate-home',
  );
  assert.equal(ok.length, 0);
});
