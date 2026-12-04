import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

const eslint = new ESLint();

async function boundaryViolations(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  assert.equal(result.fatalErrorCount, 0);
  return result.messages
    .filter((message) => message.ruleId === 'silverhand/ingestor-boundary')
    .map((message) => message.messageId ?? message.message);
}

test('flags cache mutators in components, direct conversation subscribeWsScope, and off-seam markSatisfied', async () => {
  const hits = await boundaryViolations(
    `
    export function ChannelPane(qc, eventWsClient, id) {
      patchMessageInActiveProjections(qc, id, (m) => m);
      subscribeWsScope(\`conversation:\${id}\`);
      eventWsClient.markSatisfied(\`conversation:\${id}\`, 1, 1);
    }
  `,
    'packages/app-ui/src/features/conversation-shell/components/channel-pane.tsx',
  );
  assert.equal(hits.length, 3);
});

test('allows non-conversation subscribeWsScope in feature hooks and floor calls in conversation-ingestor', async () => {
  assert.deepEqual(
    await boundaryViolations(
      `
      export function syncWorkspaces(id) {
        return subscribeWsScope(\`workspace:\${id}\`);
      }
    `,
      'packages/app-ui/src/features/workspaces/hooks.ts',
    ),
    [],
  );
  assert.deepEqual(
    await boundaryViolations(
      `
      export function finishFrame(eventWsClient, scope, seq, epoch) {
        eventWsClient.markSatisfied(scope, seq, epoch);
      }
    `,
      'packages/app-ui/src/features/realtime/conversation-ingestor.ts',
    ),
    [],
  );
});
