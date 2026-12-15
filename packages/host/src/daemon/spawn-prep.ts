import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SILVERHAND_CONVERSATION_ID_ENV,
  SILVERHAND_DAEMON_SOCKET_ENV,
  SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV,
} from '@silverhand/shared';
import { defaultAppRoot, resolveStandaloneDaemonPaths } from '@silverhand/shared/app-data-layout';
import type { RuntimeScope } from '../protocol.js';
import type { DaemonLogger } from './logger.js';
import { DAEMON_INSTANCE_ID_PATTERN } from './runtime-pidfiles.js';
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
   * Kept outside OS `tmpdir()` so macOS `dirhelper` cannot sweep active
   * long-lived agent CLI shims.
   */
  rootDir: string;
  /**
   * Current daemon instance id (`<startedAt>-<pid>`). Per-spawn directories
   * live directly under `<rootDir>/<daemonInstanceId>/s-XXXXXX` so paths stay
   * short and startup orphan reconciliation can safely sweep dead prior daemon
   * instances.
   */
  daemonInstanceId: string;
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
  cleanup(): Promise<void>;
}

export interface RuntimeSpawnReconcileResult {
  skipped: boolean;
  scanned: number;
  removed: number;
  preserved: number;
  errors: number;
}

const SPAWN_DIR_NAME_PATTERN = /^s-[A-Za-z0-9_-]+$/;

export function defaultRuntimeSpawnRootDir(): string {
  return resolveStandaloneDaemonPaths(defaultAppRoot()).runtimeSpawns;
}

export async function prepareSpawnFiles(input: SpawnPrepInput): Promise<SpawnPrepHandle> {
  const parentDir = join(input.rootDir, input.daemonInstanceId);
  await mkdir(parentDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(parentDir, 's-'));

  try {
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

    await mkdir(binDir, { recursive: true, mode: 0o700 });
    const writeResults = await Promise.allSettled([
      writeFile(silverhandShimPath, shim, { encoding: 'utf-8', mode: 0o700 }).then(() =>
        chmod(silverhandShimPath, 0o700),
      ),
      writeFile(systemPromptPath, input.systemPromptText, 'utf-8'),
    ]);
    const rejected = writeResults.find(
      (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
    );
    if (rejected) {
      throw rejected.reason;
    }

    return {
      systemPromptPath,
      lastDeliveredSeqPath,
      binDir,
      silverhandShimPath,
      silverhandShimEnvPresence: summarizeSilverhandEnvPresence(shimEnv, {
        conversationIdRequired: input.runtimeScope.kind === 'conversation',
      }),
      dir,
      cleanup: async () => {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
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
    if (!entry.isDirectory() || !DAEMON_INSTANCE_ID_PATTERN.test(entry.name)) {
      result.preserved++;
      params.logger.warn(
        {
          runtime_spawn_entry: entryPath,
          entry_name: entry.name,
        },
        'preserving unrecognized entry in runtime spawn root',
      );
      continue;
    }
    let children;
    try {
      children = readdirSync(entryPath, { withFileTypes: true });
    } catch (err) {
      result.errors++;
      params.logger.warn(
        {
          runtime_spawn_entry: entryPath,
          daemon_instance: entry.name,
          err: (err as Error).message,
        },
        'failed to inspect runtime spawn instance directory; preserving',
      );
      continue;
    }
    const hasUnexpectedChild = children.some(
      (child) => !child.isDirectory() || !SPAWN_DIR_NAME_PATTERN.test(child.name),
    );
    if (hasUnexpectedChild) {
      result.preserved++;
      params.logger.warn(
        {
          runtime_spawn_entry: entryPath,
          daemon_instance: entry.name,
        },
        'preserving runtime spawn instance directory containing unrecognized entries',
      );
      continue;
    }
    try {
      for (const child of children) {
        rmSync(join(entryPath, child.name), { recursive: true, force: true });
      }
      rmdirSync(entryPath);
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
