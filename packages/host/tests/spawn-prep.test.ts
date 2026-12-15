import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SILVERHAND_AGENT_ID_ENV,
  SILVERHAND_AUTH_TOKEN_ENV,
  SILVERHAND_CONVERSATION_ID_ENV,
  SILVERHAND_DAEMON_SOCKET_ENV,
  SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV,
  SILVERHAND_SERVER_URL_ENV,
} from '@silverhand/shared';
import { createDaemonLogControl, type DaemonLogger } from '../src/daemon/logger.js';
import {
  defaultRuntimeSpawnRootDir,
  prepareSpawnFiles,
  reconcileRuntimeSpawns,
  type SpawnPrepHandle,
} from '../src/daemon/spawn-prep.js';

const handles: SpawnPrepHandle[] = [];
const tempRoots: string[] = [];

function makeSandboxRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'silverhand-spawn-prep-test-'));
  tempRoots.push(root);
  return root;
}

function makeFakeLogger(): DaemonLogger {
  return {
    filePath: '/dev/null',
    logControl: createDaemonLogControl('debug'),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    close: vi.fn(async () => {}),
  };
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.cleanup()));
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('prepareSpawnFiles', () => {
  it('writes a self-contained silverhand shim with per-spawn CLI env under the private runtime spawn root', async () => {
    const rootDir = join(makeSandboxRoot(), 'runtime-spawns');
    const handle = await prepareSpawnFiles({
      rootDir,
      daemonInstanceId: '1700000000000-42',
      runtimeScope: {
        kind: 'conversation',
        conversation_id: 'conv-shim',
        agent_id: 'agent-shim',
      },
      agentId: 'agent-shim',
      systemPromptText: 'system prompt',
      silverhandCli: {
        command: process.execPath,
        args: [
          '-e',
          [
            'const keys = process.argv.slice(1);',
            'console.log(JSON.stringify(Object.fromEntries(keys.map(k => [k, process.env[k] ?? null]))));',
          ].join(' '),
        ],
        env: {
          PATH: '/launcher/path',
          SILVERHAND_CONVERSATION_ID: 'wrong-from-launcher',
        },
      },
      silverhandEnv: {
        [SILVERHAND_CONVERSATION_ID_ENV]: 'conv-shim',
        [SILVERHAND_AGENT_ID_ENV]: 'agent-shim',
        [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
        [SILVERHAND_AUTH_TOKEN_ENV]: 'tok-shim',
      },
      daemonSocketPath: '/tmp/silverhand.sock',
    });
    handles.push(handle);

    expect(dirname(handle.dir)).toBe(join(rootDir, '1700000000000-42'));
    expect(basename(handle.dir).startsWith('s-')).toBe(true);
    const shimPath = join(handle.binDir, 'silverhand');
    expect(handle.silverhandShimPath).toBe(shimPath);
    const out = execFileSync(
      shimPath,
      [
        SILVERHAND_CONVERSATION_ID_ENV,
        SILVERHAND_AGENT_ID_ENV,
        SILVERHAND_SERVER_URL_ENV,
        SILVERHAND_AUTH_TOKEN_ENV,
        SILVERHAND_DAEMON_SOCKET_ENV,
        SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV,
        'PATH',
      ],
      {
        encoding: 'utf-8',
        env: { PATH: '/usr/bin:/bin' },
      },
    );

    expect(JSON.parse(out)).toMatchObject({
      [SILVERHAND_CONVERSATION_ID_ENV]: 'conv-shim',
      [SILVERHAND_AGENT_ID_ENV]: 'agent-shim',
      [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
      [SILVERHAND_AUTH_TOKEN_ENV]: 'tok-shim',
      [SILVERHAND_DAEMON_SOCKET_ENV]: '/tmp/silverhand.sock',
      [SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV]: handle.lastDeliveredSeqPath,
      PATH: '/launcher/path',
    });
    expect(handle.silverhandShimEnvPresence).toEqual({
      all_present: true,
      present_keys: [
        SILVERHAND_CONVERSATION_ID_ENV,
        SILVERHAND_AGENT_ID_ENV,
        SILVERHAND_SERVER_URL_ENV,
        SILVERHAND_AUTH_TOKEN_ENV,
      ],
      missing_keys: [],
    });
  });

  it('removes a launcher-provided ambient conversation from an AgentSlot shim', async () => {
    const rootDir = join(makeSandboxRoot(), 'runtime-spawns');
    const handle = await prepareSpawnFiles({
      rootDir,
      runtimeScope: { kind: 'agent', agent_id: 'agent-shim' },
      agentId: 'agent-shim',
      systemPromptText: 'agent scoped system prompt',
      silverhandCli: {
        command: process.execPath,
        args: [
          '-e',
          `console.log(JSON.stringify({ conversation: process.env.${SILVERHAND_CONVERSATION_ID_ENV} ?? null, agent: process.env.${SILVERHAND_AGENT_ID_ENV} ?? null }))`,
        ],
        env: {
          [SILVERHAND_CONVERSATION_ID_ENV]: 'legacy-launcher-target',
        },
      },
      silverhandEnv: {
        [SILVERHAND_AGENT_ID_ENV]: 'agent-shim',
        [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
        [SILVERHAND_AUTH_TOKEN_ENV]: 'tok-shim',
      },
    });
    handles.push(handle);

    const out = execFileSync(join(handle.binDir, 'silverhand'), [], {
      encoding: 'utf-8',
      env: {
        PATH: '/usr/bin:/bin',
        [SILVERHAND_CONVERSATION_ID_ENV]: 'inherited-parent-target',
      },
    });
    expect(JSON.parse(out)).toEqual({
      conversation: null,
      agent: 'agent-shim',
    });
    expect(handle.silverhandShimEnvPresence).toEqual({
      all_present: true,
      present_keys: [SILVERHAND_AGENT_ID_ENV, SILVERHAND_SERVER_URL_ENV, SILVERHAND_AUTH_TOKEN_ENV],
      missing_keys: [],
    });
  });

  it('self-heals a deleted bin/silverhand shim and refuses resurrection after cleanup', async () => {
    const rootDir = join(makeSandboxRoot(), 'runtime-spawns');
    const handle = await prepareSpawnFiles({
      rootDir,
      runtimeScope: {
        kind: 'conversation',
        conversation_id: 'conv-heal',
        agent_id: 'agent-heal',
      },
      agentId: 'agent-heal',
      systemPromptText: 'heal prompt',
      silverhandCli: {
        command: process.execPath,
        args: ['-e', `console.log(process.env.${SILVERHAND_AGENT_ID_ENV})`],
      },
      silverhandEnv: {
        [SILVERHAND_CONVERSATION_ID_ENV]: 'conv-heal',
        [SILVERHAND_AGENT_ID_ENV]: 'agent-heal',
        [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
        [SILVERHAND_AUTH_TOKEN_ENV]: 'tok-heal',
      },
    });
    handles.push(handle);

    // Already healthy: fast-path returns false.
    expect(await handle.ensureCliShim()).toBe(false);

    // Simulate external purge (e.g. emptied bin dir).
    await rm(handle.binDir, { recursive: true, force: true });
    expect(existsSync(handle.silverhandShimPath)).toBe(false);

    expect(await handle.ensureCliShim()).toBe(true);
    expect(existsSync(handle.silverhandShimPath)).toBe(true);
    expect(
      execFileSync(handle.silverhandShimPath, [], {
        encoding: 'utf-8',
        env: { PATH: '/usr/bin:/bin' },
      }).trim(),
    ).toBe('agent-heal');

    // Second call is a fast-path no-op again.
    expect(await handle.ensureCliShim()).toBe(false);

    // After cleanup, ensureCliShim must never resurrect the directory, and no
    // intermediate scope directories remain behind.
    await handle.cleanup();
    expect(existsSync(handle.dir)).toBe(false);
    expect(readdirSync(rootDir)).toEqual([]);
    expect(await handle.ensureCliShim()).toBe(false);
    expect(existsSync(handle.dir)).toBe(false);
  });

  it('defaults to SILVERHAND_DIR/daemon/runtime-spawns rather than OS tmpdir()', async () => {
    const sandbox = makeSandboxRoot();
    const prev = process.env.SILVERHAND_DIR;
    process.env.SILVERHAND_DIR = sandbox;
    try {
      expect(defaultRuntimeSpawnRootDir()).toBe(join(sandbox, 'daemon', 'runtime-spawns'));
      const handle = await prepareSpawnFiles({
        runtimeScope: { kind: 'agent', agent_id: 'agent-default-root' },
        agentId: 'agent-default-root',
        systemPromptText: 'default root prompt',
        silverhandCli: { command: process.execPath, args: ['-v'] },
        silverhandEnv: {
          [SILVERHAND_AGENT_ID_ENV]: 'agent-default-root',
          [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
          [SILVERHAND_AUTH_TOKEN_ENV]: 'tok-default',
        },
      });
      handles.push(handle);
      expect(handle.dir.startsWith(join(sandbox, 'daemon', 'runtime-spawns'))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.SILVERHAND_DIR;
      else process.env.SILVERHAND_DIR = prev;
    }
  });

  it('cleans up the spawn directory and leaves no CLI shim behind when a parallel write fails', async () => {
    const rootDir = join(makeSandboxRoot(), 'runtime-spawns');
    await expect(
      prepareSpawnFiles({
        rootDir,
        runtimeScope: { kind: 'agent', agent_id: 'agent-fail' },
        agentId: 'agent-fail',
        systemPromptText: null as unknown as string,
        silverhandCli: { command: process.execPath, args: ['-v'] },
        silverhandEnv: {
          [SILVERHAND_AGENT_ID_ENV]: 'agent-fail',
          [SILVERHAND_SERVER_URL_ENV]: 'https://silverhand.example.test',
          [SILVERHAND_AUTH_TOKEN_ENV]: 'secret-token',
        },
      }),
    ).rejects.toThrow();

    expect(readdirSync(rootDir)).toEqual([]);
  });
});

describe('reconcileRuntimeSpawns', () => {
  it('removes dead prior daemon instances while preserving self and EPERM-preserved instances', () => {
    const rootDir = join(makeSandboxRoot(), 'runtime-spawns');
    const selfDir = join(rootDir, '1700000002000-200', 's-self');
    const epermDir = join(rootDir, '1700000001000-150', 's-eperm');
    const deadDir = join(rootDir, '1700000000000-100', 's-dead');
    mkdirSync(selfDir, { recursive: true });
    mkdirSync(epermDir, { recursive: true });
    mkdirSync(deadDir, { recursive: true });

    const result = reconcileRuntimeSpawns({
      rootDir,
      selfDaemonInstanceId: '1700000002000-200',
      preservedDaemonInstanceIds: ['1700000002000-200', '1700000001000-150'],
      logger: makeFakeLogger(),
    });

    expect(result).toEqual({
      skipped: false,
      scanned: 3,
      removed: 1,
      preserved: 2,
      errors: 0,
    });
    expect(existsSync(selfDir)).toBe(true);
    expect(existsSync(epermDir)).toBe(true);
    expect(existsSync(join(rootDir, '1700000000000-100'))).toBe(false);
  });

  it('preserves unrecognized files, directories, symlinks, and foreign children', () => {
    const sandbox = makeSandboxRoot();
    const rootDir = join(sandbox, 'runtime-spawns');
    const outsideDir = join(sandbox, 'outside');
    mkdirSync(rootDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'target.txt'), 'keep');

    const docsDir = join(rootDir, 'documents');
    mkdirSync(docsDir);
    writeFileSync(join(docsDir, 'keep.txt'), 'keep');
    const foreignFile = join(rootDir, 'keep.txt');
    writeFileSync(foreignFile, 'keep');
    symlinkSync(outsideDir, join(rootDir, '1700000000000-55'));

    const mixedInstance = join(rootDir, '1700000000000-66');
    mkdirSync(join(mixedInstance, 's-AbCdEF'), { recursive: true });
    writeFileSync(join(mixedInstance, 'user-note.md'), 'keep');

    const ownedDead = join(rootDir, '1700000000000-42', 's-AbCdEF');
    mkdirSync(ownedDead, { recursive: true });
    const ownedEmptyDead = join(rootDir, '1700000000000-43');
    mkdirSync(ownedEmptyDead, { recursive: true });

    const result = reconcileRuntimeSpawns({
      rootDir,
      selfDaemonInstanceId: '1700000002000-50',
      logger: makeFakeLogger(),
    });

    expect(result).toEqual({
      skipped: false,
      scanned: 6,
      removed: 2,
      preserved: 4,
      errors: 0,
    });
    expect(existsSync(join(rootDir, '1700000000000-42'))).toBe(false);
    expect(existsSync(ownedEmptyDead)).toBe(false);
    expect(existsSync(join(docsDir, 'keep.txt'))).toBe(true);
    expect(existsSync(foreignFile)).toBe(true);
    expect(existsSync(join(outsideDir, 'target.txt'))).toBe(true);
    expect(existsSync(join(mixedInstance, 'user-note.md'))).toBe(true);
  });
});
