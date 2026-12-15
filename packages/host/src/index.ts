/**
 * `@silverhand/host` — public surface.
 *
 * Two consumers:
 *
 *  - Backend / Electron main / dev:headless launcher: import the
 *    client and the spawn helper. They never need to know how the
 *    daemon parses argv or how it lays out its pid file.
 *
 *  - Tests + future remote-host adapters: import the protocol
 *    schemas so they can construct request/response frames without
 *    duplicating the wire format.
 *
 * The daemon entry script lives at `./daemon/entry.ts` and is NOT
 * re-exported here — it's a process, not a library. Anything that
 * needs to spawn it does so through `spawnDaemonChild`.
 */
export {
  agentHomeCommandEffect,
  commandAgentId,
  isAgentHomeMutatorEffect,
  type AgentHomeCommandEffect,
  type AgentHomeCommandKind,
} from './agent-home-command-effect.js';
export {
  HostClient,
  HostClientError,
  ProtocolVersionMismatchError,
  type HostClientOptions,
  type HostClientLogger,
  type HostClientNegotiatedProtocol,
  type ProtocolVersionMismatchReason,
} from './client/index.js';
export { SocketTransport } from './client/socket-transport.js';
export type { Transport, TransportEvents, DecodedFrame } from './client/transport.js';
export { enableNodeSystemCa, type NodeSystemCaActivation } from './node-system-ca.js';
// #task:1603 — legacy-runtime quiesce primitives for the desktop layout-v2
// migration preflight (§5.1): reclaim the legacy daemon pid/socket and reap
// orphan runtime children BEFORE any durable move.
export { reclaimStaleDaemonIfPresent } from './daemon/reclaim.js';
export { reconcileRuntimePidfiles } from './daemon/runtime-pidfiles.js';
export { reconcileRuntimeSpawns } from './daemon/spawn-prep.js';
export { createDaemonLogger, type DaemonLogger } from './daemon/logger.js';
export {
  spawnDaemonChild,
  type DaemonLauncher,
  type DaemonHandle,
  type DaemonFatalExitInfo,
  type DaemonFatalExitKind,
  type DaemonGenerationInfo,
  type SpawnDaemonOptions,
} from './spawn.js';
export {
  AnyFrameSchema,
  EventFrameSchema,
  HelloParamsSchema,
  HelloResultSchema,
  HOST_PROTOCOL_VERSION,
  KNOWN_CAPABILITIES_V1,
  LooseAnyFrameSchema,
  LooseResponseFrameSchema,
  RequestFrameSchema,
  ResponseFrameSchema,
  intentErrorSchema,
  intentSchemas,
  encodeFrame,
  splitNdjson,
  MAX_FRAME_BYTES,
  type IntentName,
  type IntentParams,
  type IntentResult,
  type IntentError,
  type HelloParams,
  type HelloResult,
  type KnownCapabilityV1,
  type LooseAnyFrame,
  type LooseResponseFrame,
  type RequestFrame,
  type ResponseFrame,
  type ResponseError,
  type EventFrame,
  type AnyFrame,
  type ConversationLogDebugParams,
  type ConversationLogDebugResult,
  type AgentRuntimeIntentScope,
  type AgentMessageSendParams,
  type AgentMessageSendResult,
  type AgentStaleReceiveParams,
  type AgentStaleReceiveResult,
  type AgentStaleReceiveErrorCode,
  type AgentStaleResolveParams,
  type AgentStaleResolveResult,
  type HostStatusParams,
  type HostStatusResult,
  type RuntimeStateDto,
  type RuntimeScope,
  type RuntimePhase,
  HOST_ACTIVE_RUNTIME_PHASES,
  isHostActiveRuntimePhase,
  type RuntimeStartParams,
  type RuntimeStartResult,
  type RuntimeStartErrorCode,
  type RuntimeStopParams,
  type RuntimeStopResult,
  type RuntimeDeliverParams,
  type RuntimeActionTarget,
  type RuntimeDeliverResult,
  type RuntimeDeliverRefusedResult,
  type RuntimeDeliverRefusedReason,
  type RuntimeDeliveryConsumedEvent,
  type RuntimeDeliveryFailedEvent,
  type RuntimeDeliveryFailedReason,
  type RuntimeStatusParams,
  type RuntimeStatusResult,
  type RuntimeClearSessionParams,
  type RuntimeClearSessionResult,
  type RuntimeStopAllParams,
  type RuntimeStopAllResult,
  type RuntimeCloseActivityLogParams,
  type RuntimeCloseActivityLogResult,
  type RuntimeOutputPauseParams,
  type RuntimeOutputPauseResult,
  type RuntimeOutputResumeParams,
  type RuntimeOutputResumeResult,
  type HostOutboundAttachParams,
  type HostOutboundAttachResult,
  type HostOutboundAttachFailureReason,
  type HostOutboundDetachParams,
  type HostOutboundDetachResult,
  type HostOutboundReloadParams,
  type HostOutboundReloadResult,
  type HostOutboundReloadFailureReason,
  type HostProxyConfig,
  type HostProxyConfigGetResult,
  type HostProxyConfigSetParams,
  type HostProxyConfigSetResult,
  type AgentWorkspaceIndexParams,
  type AgentWorkspaceIndexResult,
  type AgentWorkspaceIndexEntry,
  type AgentWorkspaceIndexErrorCode,
  type AgentWorkspaceTreeParams,
  type AgentWorkspaceTreeResult,
  type AgentWorkspaceFileReadParams,
  type AgentWorkspaceFileReadResult,
  type AgentWorkspaceFsErrorCode,
  type AgentL2SeedParams,
  type AgentL2SeedResult,
  type AgentL2SeedErrorCode,
  type AgentFilesPurgeParams,
  type AgentFilesPurgeResult,
  type AgentFilesPurgeErrorCode,
  type AgentProfileMcpReadParams,
  type AgentProfileMcpReadResult,
  type AgentProfileMcpWriteParams,
  type AgentProfileMcpWriteResult,
  type AgentProfileMcpErrorCode,
  type McpProbeParams,
  type McpProbeResult,
  type McpProbeSource,
  type McpProbeErrorCode,
} from './protocol.js';
export {
  OUTBOUND_DAEMON_EVENT_KINDS,
  OUTBOUND_PROTOCOL_VERSION,
  OUTBOUND_SERVER_COMMAND_KINDS,
  AgentMaterializeErrorCodeSchema,
  AgentMaterializeParamsSchema,
  AgentMaterializeResultSchema,
  AgentMaterializeWireErrorSchema,
  RuntimeStartWireErrorSchema,
  OutboundDaemonToServerCommandResponseFrameSchema,
  OutboundDaemonToServerEventFrameSchema,
  OutboundFrameSchema,
  OutboundHeartbeatFrameSchema,
  OutboundHeartbeatPingFrameSchema,
  OutboundHeartbeatPongFrameSchema,
  OutboundReadyEventFrameSchema,
  OutboundServerToDaemonCommandFrameSchema,
  RotateTokenParamsSchema,
  RotateTokenResultSchema,
  encodeOutboundFrame,
  outboundServerCommandSchemas,
  type AgentMaterializeErrorCode,
  type AgentMaterializeParams,
  type AgentMaterializeResult,
  type AgentMaterializeWireError,
  type RuntimeStartWireError,
  type OutboundCommandError,
  type OutboundDaemonEventKind,
  type OutboundDaemonToServerCommandResponseFrame,
  type OutboundDaemonToServerEventFrame,
  type OutboundFrame,
  type OutboundHeartbeatFrame,
  type OutboundHeartbeatPingFrame,
  type OutboundHeartbeatPongFrame,
  type OutboundServerCommandError,
  type OutboundServerCommandKind,
  type OutboundServerCommandParams,
  type OutboundServerCommandResult,
  type OutboundServerToDaemonCommandFrame,
  type RotateTokenParams,
  type RotateTokenResult,
} from './outbound-protocol.js';
export { DAEMON_VERSION } from './daemon/version.js';
/**
 * D5.a-2 — daemon-side local outbound frame server + its default socket
 * path helper. The embedded backend (D5.a-3) starts the daemon with
 * `localOutboundSocketPath = deriveLocalOutboundFrameSocketPath()` and
 * dials it with `EmbeddedUnixOutboundFrameAdapter`, so embedded and
 * standalone share the one outbound frame envelope. The class is exported
 * for the host-side unit test; the path helper for backend wiring.
 */
export {
  LocalOutboundFrameServer,
  deriveLocalOutboundFrameSocketPath,
  type LocalOutboundFrameServerOptions,
} from './daemon/local-outbound-frame-server.js';
/**
 * Typed materialization failure exposed by the host package. The
 * filesystem handler and template implementation remain daemon-owned.
 */
export { AgentMaterializeError } from './daemon/agent-materialize/index.js';
