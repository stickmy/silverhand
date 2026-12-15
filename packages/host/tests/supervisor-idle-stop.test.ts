import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { Supervisor } from '../src/daemon/supervisor/index.js';
import { createDaemonLogControl } from '../src/daemon/logger.js';
import { ClaudeDriver } from '../src/drivers/claude.js';
import { testRuntimeStartResolveDeps, testStartOptions } from './_helpers/runtime-start-options.js';

const IDLE_TTL_MS = 30 * 60_000;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeChild(pid: number) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdin,
    stdout,
    stderr,
    killed: false,
    exitCode: null as number | null,
    kill() {
      if (child.killed) return true;
      child.killed = true;
      child.exitCode = 0;
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      return true;
    },
  });

  const written: unknown[] = [];
  let buf = '';
  stdin.on('data', (chunk) => {
    buf += chunk.toString();
    let idx: number;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) written.push(JSON.parse(line));
    }
  });

  const sendStdout = (payload: unknown) => {
    stdout.write(`${JSON.stringify(payload)}\n`);
  };

  return { child: child as unknown as ChildProcess, fake: child, written, sendStdout };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('waitUntil timed out');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function makeHarness(initialNow = 10_000) {
  const dir = mkdtempSync(join(tmpdir(), 'silverhand-idle-stop-'));
  tempDirs.push(dir);
  const resolveDeps = testRuntimeStartResolveDeps({
    agentHomeRootDir: join(dir, 'agents'),
  });
  let clock = initialNow;
  const emitted: Array<Record<string, unknown>> = [];
  const children: Array<ReturnType<typeof createFakeChild>> = [];
  let nextPid = 5100;

  const supervisor = new Supervisor({
    now: () => clock,
    emit: (event) => {
      emitted.push(event as Record<string, unknown>);
    },
    logger: {
      filePath: '/dev/null',
      logControl: createDaemonLogControl('info'),
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      close: async () => {},
    },
    driverFor: () => new ClaudeDriver(),
    resolveRuntime: async () => ({ binary: '/usr/local/bin/claude', version: '2.1.100' }),
    runtimeSpawnRootDir: join(dir, 'spawns'),
    runtimeStartResolveDeps: resolveDeps,
    controlPlaneServerUrl: () => 'http://127.0.0.1:8765',
    localSilverhandCliLauncher: { command: process.execPath, args: ['-e', ''] },
    spawnFn: () => {
      const created = createFakeChild(nextPid++);
      children.push(created);
      return created.child;
    },
  });

  const scope = {
    kind: 'conversation' as const,
    conversation_id: 'conv-idle',
    agent_id: 'agent-idle',
  };

  async function spawnReady() {
    const startResult = await supervisor.start({
      conversation_id: scope.conversation_id,
      agent_id: scope.agent_id,
      runtime_generation: 1,
      options: testStartOptions({
        runtime: 'claude',
        agentId: scope.agent_id,
        agentName: 'idle-tester',
        conversationId: scope.conversation_id,
      }),
    });
    expect(startResult.started).toBe(true);
    await waitUntil(() => emitted.some((e) => e.event === 'runtime_ready_for_drain'));
    const child = children[0];
    if (!child) throw new Error('expected spawned child');
    // Establish session_init so deliver() can admit subsequent messages.
    child.sendStdout({ type: 'system', subtype: 'init', session_id: 'sess-idle-1' });
    await waitUntil(() =>
      emitted.some(
        (e) =>
          e.event === 'runtime_parsed_event' &&
          (e.parsed as { kind?: string } | undefined)?.kind === 'session_init',
      ),
    );
    return child;
  }

  return {
    supervisor,
    scope,
    emitted,
    spawnReady,
    getClock: () => clock,
    setClock: (ms: number) => {
      clock = ms;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('Supervisor conditional idle stop (runtime.idle_stop.v1)', () => {
  it('refuses conditional idle stop when an old process just accepted a delivery and has no first token yet (reconnect counterexample)', async () => {
    const h = makeHarness(10_000);
    const child = await h.spawnReady();

    // Advance 45 minutes past spawn, then deliver a new message to the live process.
    h.advance(45 * 60_000);
    const deliverResult = await h.supervisor.deliver(
      {
        conversation_id: h.scope.conversation_id,
        agent_id: h.scope.agent_id,
        runtime_generation: 1,
        target: { conversation_id: h.scope.conversation_id, workspace: null },
        delivery_ids: [101],
        deliveries: [
          {
            delivery_id: 101,
            seq: 2,
            presentation: { body: 'second task', instruction: 'user_for_recipient' },
          },
        ],
        kind: 'message',
        text: 'second task',
        spawn_options: testStartOptions({
          runtime: 'claude',
          agentId: h.scope.agent_id,
          agentName: 'idle-tester',
          conversationId: h.scope.conversation_id,
        }),
      },
      { owner: 'conn-1' },
    );
    expect(deliverResult.disposition).toBe('admitted');
    // Wait for stdin write and echo Claude's lifecycle-start admission proof.
    await waitUntil(() => child.written.length === 1);
    const writtenPayload = child.written[0] as { uuid?: string };
    child.sendStdout({
      type: 'command_lifecycle',
      command_uuid: writtenPayload.uuid,
      state: 'started',
    });
    await waitUntil(() => h.emitted.some((e) => e.event === 'runtime_delivery_consumed'));

    // Confirm the exact snapshot Cindy reproduced: ready + run_state=null + started_at=10_000 (45m ago).
    const status = h.supervisor.status({ agent_id: h.scope.agent_id });
    expect(status.runtimes).toHaveLength(1);
    const runtimeRow = status.runtimes[0]!;
    expect(runtimeRow.phase).toBe('ready');
    expect(runtimeRow.run_state).toBeNull();
    expect(runtimeRow.started_at).toBe(10_000);

    // Conditional idle stop 1s later MUST refuse because inputTurnActive is true (and activity is fresh).
    h.advance(1_000);
    const stop1 = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(stop1).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Even if the model stays silent for 35m mid-turn (no turn_end yet), conditional idle stop MUST STILL refuse.
    h.advance(35 * 60_000);
    const stop2 = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(stop2).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);
  });

  it('refuses conditional idle stop when same generation is thinking, running a tool, or compacting, while unconditional hard stop still stops it', async () => {
    const h = makeHarness(10_000);
    const child = await h.spawnReady();

    // Advance 45m so startedAt is well past 30m, then enter thinking on the SAME generation.
    h.advance(45 * 60_000);
    child.sendStdout({
      type: 'assistant',
      message: {
        content: [{ type: 'thinking', thinking: 'analyzing codebase...' }],
      },
    });
    await waitUntil(() => h.supervisor.status({}).runtimes[0]?.run_state?.status === 'thinking');

    const stopThinking = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(stopThinking).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Even if thinking stays quiet for 40m, it is still active and MUST NOT be reaped.
    h.advance(40 * 60_000);
    const stopLongThinking = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(stopLongThinking).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Compaction in progress MUST also block conditional idle stop.
    child.sendStdout({ type: 'system', subtype: 'status', status: 'compacting' });
    await waitUntil(() => h.supervisor.status({}).runtimes[0]?.run_state?.compacting === true);
    h.advance(40 * 60_000);
    const stopCompacting = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(stopCompacting).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Unconditional manual hard stop (no if_idle_ms) STILL stops the active process.
    const manualStop = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
    });
    expect(manualStop).toEqual({ mode: 'hard', stopped: true, exit_code: 0 });
    expect(child.fake.killed).toBe(true);
  });

  it('resets idle clock at turn_end (even though run_state becomes null) and stops once continuously idle > if_idle_ms', async () => {
    const h = makeHarness(10_000);
    const child = await h.spawnReady();

    // Run a turn at t = +45m and end it via result (turn_end -> runState cleared to null).
    h.advance(45 * 60_000);
    child.sendStdout({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'done' }],
      },
    });
    child.sendStdout({
      type: 'result',
      subtype: 'success',
      session_id: 'sess-idle-1',
    });
    await waitUntil(() =>
      h.emitted.some(
        (e) =>
          e.event === 'runtime_state' &&
          (e.state as { terminalReason?: string } | undefined)?.terminalReason === 'turn_ended',
      ),
    );
    expect(h.supervisor.status({}).runtimes[0]?.run_state).toBeNull();

    // 29m59s after turn_end: MUST NOT reap even though startedAt was 75m ago and run_state is null.
    h.advance(IDLE_TTL_MS - 1_000);
    const tooEarly = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(tooEarly).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Exact 30m boundary: strictly greater required -> MUST NOT reap.
    h.advance(1_000);
    const exactBoundary = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(exactBoundary).toEqual({ mode: 'hard', stopped: false, exit_code: null });
    expect(child.fake.killed).toBe(false);

    // Strictly past 30m continuously idle with no active turn/input/compaction -> MUST reap.
    h.advance(1);
    const reaped = await h.supervisor.stop({
      runtime_scope: h.scope,
      runtime_generation: 1,
      mode: 'hard',
      if_idle_ms: IDLE_TTL_MS,
    });
    expect(reaped).toEqual({ mode: 'hard', stopped: true, exit_code: 0 });
    expect(child.fake.killed).toBe(true);
    expect(h.emitted.some((e) => e.event === 'runtime_exit' && e.intentional === true)).toBe(true);
  });
});
