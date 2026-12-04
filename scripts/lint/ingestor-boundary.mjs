// Enforces central realtime conversation ingestion boundaries in app-ui:
// 1. UI pages and components are pure cache readers (never invoke low-level message-cache mutators).
// 2. Conversation WS scopes (`conversation:` / `conversation-side:`) subscribe via `useInterest`,
//    never direct `subscribeWsScope(...)` outside `features/realtime/` and `lib/ws-client.ts`.
// 3. Transport floor advancement (`markSatisfied` / `commitSnapshotBaseline`) lives exclusively
//    in `lib/ws-client.ts` and `features/realtime/conversation-ingestor.ts`.

const VIEW_FORBIDDEN_MUTATORS = new Set([
  'appendMessageToCache',
  'applyMainlineMessageToChannelCaches',
  'applyClusterMessageToCaches',
  'patchMessageInActiveProjections',
  'patchWarmInactiveMessageRow',
  'applyCommittedMessage',
]);

const FLOOR_METHODS = new Set(['markSatisfied', 'commitSnapshotBaseline']);

function normalizeFilename(raw) {
  return String(raw ?? '').replaceAll('\\', '/');
}

function startsWithConversationScope(argNode) {
  if (!argNode) return false;
  if (argNode.type === 'Literal' && typeof argNode.value === 'string') {
    return (
      argNode.value.startsWith('conversation:') || argNode.value.startsWith('conversation-side:')
    );
  }
  if (argNode.type === 'TemplateLiteral' && argNode.quasis.length > 0) {
    const head = argNode.quasis[0].value.cooked ?? argNode.quasis[0].value.raw ?? '';
    return head.startsWith('conversation:') || head.startsWith('conversation-side:');
  }
  return false;
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      cacheMutatorInView:
        "View modules must stay pure cache readers; do not call '{{name}}' from pages/ or components/ (route mutations through features/realtime/conversation-ingestor or feature hooks).",
      directConversationSubscribe:
        'Subscribe to conversation WS scopes through useInterest (features/realtime/interest-registry) rather than direct subscribeWsScope.',
      floorAdvanceOutsideIngestor:
        "'{{name}}' may only be called from lib/ws-client.ts or features/realtime/conversation-ingestor.ts.",
    },
  },
  create(context) {
    const file = normalizeFilename(context.filename);
    const inAppUi = file.includes('/packages/app-ui/src/');
    if (!inAppUi) return {};

    const isViewModule =
      file.includes('/packages/app-ui/src/pages/') || file.includes('/components/');
    const inRealtimeOrWsClient =
      file.includes('/packages/app-ui/src/features/realtime/') ||
      file.endsWith('/packages/app-ui/src/lib/ws-client.ts');
    const inFloorOwner =
      file.endsWith('/packages/app-ui/src/lib/ws-client.ts') ||
      file.endsWith('/packages/app-ui/src/features/realtime/conversation-ingestor.ts');

    return {
      CallExpression(node) {
        const { callee } = node;

        if (
          isViewModule &&
          callee.type === 'Identifier' &&
          VIEW_FORBIDDEN_MUTATORS.has(callee.name)
        ) {
          context.report({
            node: callee,
            messageId: 'cacheMutatorInView',
            data: { name: callee.name },
          });
        }

        if (
          !inRealtimeOrWsClient &&
          callee.type === 'Identifier' &&
          callee.name === 'subscribeWsScope' &&
          startsWithConversationScope(node.arguments[0])
        ) {
          context.report({
            node,
            messageId: 'directConversationSubscribe',
          });
        }

        if (
          !inFloorOwner &&
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          FLOOR_METHODS.has(callee.property.name)
        ) {
          context.report({
            node: callee.property,
            messageId: 'floorAdvanceOutsideIngestor',
            data: { name: callee.property.name },
          });
        }
      },
    };
  },
};
