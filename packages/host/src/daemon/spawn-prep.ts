import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, readdirSync, rmSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SILVERHAND_CONVERSATION_ID_ENV,
  SILVERHAND_DAEMON_SOCKET_ENV,
  SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV,
} from '@silverhand/shared';
import { defaultAppRoot, resolveStandaloneDaemonPaths } from '@silverhand/shared/app-data-layout';
import type { RuntimeScope } from '../protocol.js';
import type { DaemonLogger } from './logger.js';
import {
  summarizeSilverhandEnvPresence,
  type SilverhandEnvPresenceSummary,
} from './spawn-diagnostics.js';

export interface SilverhandCliLauncher {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface SpawnPrepInput {
  runtimeScope: RuntimeScope;
  agentId: string;
  systemPromptText: string;
  silverhandCli: SilverhandCliLauncher;
  /**
   * Per-spawn Silverhand CLI identity/control-plane env. This is written into
   * the `silverhand` shim itself so CLI calls still work when a runtime's tool
   * shell preserves PATH but scrubs the parent process env.
   */
  silverhandEnv: Record<string, string>;
  daemonSocketPath?: string;
  /**
   * Silverhand-managed private runtime spawn root (e.g. `~/.silverhand/run/runtime-spawns`).
   * Never defaults to OS `tmpdir()`, which macOS `dirhelper` sweeps after 3 days
   * of idle mtime even while long-lived agent processes remain online.
   */
  rootDir?: string;
  /**
   * Current daemon instance id (`<startedAt>-<pid>`). When supplied, per-spawn
   * directories nest under `<rootDir>/<daemonInstanceId>/...` so startup orphan
   * reconciliation can safely sweep dead prior daemon instances.
   */
  daemonInstanceId?: string;
}

export interface SpawnPrepHandle {
  systemPromptPath: string;
  lastDeliveredSeqPath: string;
  binDir: string;
  silverhandShimPath: string;
  /** Secret-free proof of which required Silverhand env keys were embedded. */
  silverhandShimEnvPresence: SilverhandEnvPresenceSummary;
  /** The per-spawn private dir (mkdtemp root). Other spawn-time generated
   *  files (e.g. the profile MCP config handed to a runtime) are written
   *  under here so they're cleaned up together. */
  dir: string;
  /**
   * Synchronous fast-path check for whether `bin/silverhand` is present and
   * executable. Keeps healthy deliveries free of extra async hops before stdin
   * writes; returns `true` after `cleanup()` so exited handles never enter repair.
   */
  isCliShimReadySync(): boolean;
  /**
   * Verifies `bin/silverhand` still exists and is executable; recreates it
   * atomically from the spawn's cached shim content if it disappeared while
   * the runtime remained alive. Returns `true` when recreated, `false` when
   * already healthy (or already cleaned up).
   */
  ensureCliShim(): Promise<boolean>;
  cleanup(): Promise<void>;
}

export interface RuntimeSpawnReconcileResult {
  skipped: boolean;
  scanned: number;
  removed: number;
  preserved: number;
  errors: number;
}

export function defaultRuntimeSpawnRootDir(): string {
  return resolveStandaloneDaemonPaths(defaultAppRoot()).runtimeSpawns;
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function writeShimAtomically(
  dir: string,
  binDir: string,
  silverhandShimPath: string,
  shim: string,
): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(binDir, { recursive: true, mode: 0o700 });
  const tmpPath = join(binDir, `.silverhand.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, shim, { encoding: 'utf-8', mode: 0o700 });
    await chmod(tmpPath, 0o700);
    await rename(tmpPath, silverhandShimPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function prepareSpawnFiles(input: SpawnPrepInput): Promise<SpawnPrepHandle> {
  const scopeDir =
    input.runtimeScope.kind === 'agent'
      ? join('agent', input.agentId)
      : join(input.runtimeScope.conversation_id, input.agentId);
  const rootDir = input.rootDir ?? defaultRuntimeSpawnRootDir();
  const parentDir = input.daemonInstanceId
    ? join(rootDir, input.daemonInstanceId, scopeDir)
    : join(rootDir, scopeDir);
  await mkdir(parentDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(parentDir, 'spawn-'));

  const systemPromptPath = join(dir, 'system-prompt.md');
  // #task:2095: both scopes now write a bare `<seq>\n` scalar (the per-stream
  // `{version:1,streams}` JSON is retired), so the agent-arm `.json` filename
  // is gone — one filename for both, matching origin/main.
  const lastDeliveredSeqPath = join(dir, 'last-delivered-seq');
  const binDir = join(dir, 'bin');
  const silverhandShimPath = join(binDir, 'silverhand');
  const shimEnv: Record<string, string> = {
    ...(input.silverhandCli.env ?? {}),
    ...input.silverhandEnv,
    ...(input.daemonSocketPath ? { [SILVERHAND_DAEMON_SOCKET_ENV]: input.daemonSocketPath } : {}),
    [SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV]: lastDeliveredSeqPath,
  };
  // A configured launcher may carry a legacy ambient conversation env of its
  // own. AgentSlot must delete it from the generated shim just as the child
  // process env does; omission from `silverhandEnv` is not sufficient.
  if (input.runtimeScope.kind === 'agent') {
    delete shimEnv[SILVERHAND_CONVERSATION_ID_ENV];
  }
  const shim = renderSilverhandShim(
    input.silverhandCli,
    shimEnv,
    input.runtimeScope.kind === 'agent' ? [SILVERHAND_CONVERSATION_ID_ENV] : [],
  );

  await Promise.all([
    writeShimAtomically(dir, binDir, silverhandShimPath, shim),
    writeFile(systemPromptPath, input.systemPromptText, 'utf-8'),
  ]);

  let cleanedUp = false;
  let shimOp: Promise<void> = Promise.resolve();

  const isCliShimReadySync = (): boolean => {
    if (cleanedUp) return true;
    try {
      accessSync(silverhandShimPath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  const ensureCliShim = async (): Promise<boolean> => {
    if (cleanedUp) return false;
    if (await isExecutableFile(silverhandShimPath)) return false;
    let recreated = false;
    const run = shimOp
      .catch(() => {})
      .then(async () => {
        if (cleanedUp) return;
        if (await isExecutableFile(silverhandShimPath)) return;
        await writeShimAtomically(dir, binDir, silverhandShimPath, shim);
        recreated = true;
      });
    shimOp = run;
    await run;
    return recreated;
  };

  return {
    systemPromptPath,
    lastDeliveredSeqPath,
    binDir,
    silverhandShimPath,
    silverhandShimEnvPresence: summarizeSilverhandEnvPresence(shimEnv, {
      conversationIdRequired: input.runtimeScope.kind === 'conversation',
    }),
    dir,
    isCliShimReadySync,
    ensureCliShim,
    cleanup: async () => {
      cleanedUp = true;
      await shimOp.catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/**
 * Startup sweep for orphaned per-spawn directories left behind by crashed or
 * SIGKILLed prior daemon instances. Runs after `reconcileRuntimePidfiles` so
 * any prior daemon instance whose children could not be reaped (EPERM/error)
 * stays preserved.
 */
export function reconcileRuntimeSpawns(params: {
  rootDir: string;
  selfDaemonInstanceId: string;
  preservedDaemonInstanceIds?: readonly string[];
  logger: DaemonLogger;
}): RuntimeSpawnReconcileResult {
  const result: RuntimeSpawnReconcileResult = {
    skipped: false,
    scanned: 0,
    removed: 0,
    preserved: 0,
    errors: 0,
  };

  if (!existsSync(params.rootDir)) {
    result.skipped = true;
    params.logger.info(
      { runtime_spawn_root: params.rootDir },
      'runtime spawn root missing; skipping orphan reconcile',
    );
    return result;
  }

  let entries;
  try {
    entries = readdirSync(params.rootDir, { withFileTypes: true });
  } catch (err) {
    result.errors++;
    params.logger.warn(
      {
        runtime_spawn_root: params.rootDir,
        err: (err as Error).message,
      },
      'failed to read runtime spawn root; skipping orphan reconcile',
    );
    return result;
  }

  const preserved = new Set<string>([
    params.selfDaemonInstanceId,
    ...(params.preservedDaemonInstanceIds ?? []),
  ]);

  for (const entry of entries) {
    result.scanned++;
    if (preserved.has(entry.name)) {
      result.preserved++;
      continue;
    }
    const entryPath = join(params.rootDir, entry.name);
    try {
      rmSync(entryPath, { recursive: true, force: true });
      result.removed++;
      params.logger.info(
        {
          runtime_spawn_entry: entryPath,
          daemon_instance: entry.name,
        },
        'removed orphaned runtime spawn directory from prior daemon instance',
      );
    } catch (err) {
      result.errors++;
      params.logger.warn(
        {
          runtime_spawn_entry: entryPath,
          daemon_instance: entry.name,
          err: (err as Error).message,
        },
        'failed to remove orphaned runtime spawn directory; continuing',
      );
    }
  }

  return result;
}

function renderSilverhandShim(
  launcher: SilverhandCliLauncher,
  env: Record<string, string>,
  unsetKeys: readonly string[],
): string {
  const envAssignments = Object.entries(env)
    .map(([key, value]) => `export ${shellName(key)}=${shellString(value)}`)
    .join('\n');
  const envUnsets = unsetKeys.map((key) => `unset ${shellName(key)}`).join('\n');
  const command = [launcher.command, ...launcher.args].map((part) => shellString(part)).join(' ');
  return ['#!/bin/sh', 'set -eu', envUnsets, envAssignments, `exec ${command} "$@"`, '']
    .filter((line) => line.length > 0)
    .join('\n');
}

function shellName(value: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return value;
  throw new Error(`invalid env var name for silverhand shim: ${value}`);
}

function shellString(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
