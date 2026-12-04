import {
  copyFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyDesktopServerApiCompatibility,
  DESKTOP_SERVER_API_EPOCH,
  MINIMUM_CLIENT_API_EPOCH,
  MINIMUM_SERVER_API_EPOCH,
  UpgradeRequiredBodySchema,
} from '../src/index.js';

const REPO_ROOT = join(__dirname, '..', '..', '..');

describe('desktop-server-api-epoch contract root', () => {
  it('classifies compatible / client_too_old / server_too_old, client arm wins', () => {
    expect(
      classifyDesktopServerApiCompatibility({
        clientEpoch: 1,
        minimumClientEpoch: 1,
        serverEpoch: 1,
        minimumServerEpoch: 1,
      }),
    ).toBe('compatible');
    expect(
      classifyDesktopServerApiCompatibility({
        clientEpoch: 0,
        minimumClientEpoch: 1,
        serverEpoch: 1,
        minimumServerEpoch: 0,
      }),
    ).toBe('client_too_old');
    expect(
      classifyDesktopServerApiCompatibility({
        clientEpoch: 1,
        minimumClientEpoch: 0,
        serverEpoch: 0,
        minimumServerEpoch: 1,
      }),
    ).toBe('server_too_old');
    // Both sides behind: the actionable remedy (upgrade the app) wins.
    expect(
      classifyDesktopServerApiCompatibility({
        clientEpoch: 0,
        minimumClientEpoch: 1,
        serverEpoch: 0,
        minimumServerEpoch: 1,
      }),
    ).toBe('client_too_old');
  });

  it('plan-A lockstep: both minima equal the current epoch (the bootstrap window is closed)', () => {
    // Cindy round-2/3 P1: default plan A rejects incompatible pairs by
    // DEFINITION of "same generation". A minimum of 0 was legal ONLY during the
    // axis's first introduction — the named observation-bootstrap window. A
    // later atomic-triple bump (required workspace DTO fields and
    // `/api/workspaces/local-paths` removed) CLOSED that window for good: a
    // pre-epoch peer cannot decode this generation's workspace payloads, so
    // admitting it would only move the failure from admission into a deep parse.
    // From here on the invariant is unconditional — a leftover low minimum fails
    // RED here. A deliberate plan-B bridge must change this test together with
    // its adapter + §11 exit conditions.
    expect(MINIMUM_CLIENT_API_EPOCH).toBe(DESKTOP_SERVER_API_EPOCH);
    expect(MINIMUM_SERVER_API_EPOCH).toBe(DESKTOP_SERVER_API_EPOCH);
  });

  it('refuses deployed epoch 3 in both directions and accepts epoch 4 peers', () => {
    const classify = (clientEpoch: number, serverEpoch: number) =>
      classifyDesktopServerApiCompatibility({
        clientEpoch,
        serverEpoch,
        minimumClientEpoch: MINIMUM_CLIENT_API_EPOCH,
        minimumServerEpoch: MINIMUM_SERVER_API_EPOCH,
      });
    expect(classify(3, DESKTOP_SERVER_API_EPOCH)).toBe('client_too_old');
    expect(classify(DESKTOP_SERVER_API_EPOCH, 3)).toBe('server_too_old');
    expect(classify(4, 4)).toBe('compatible');
  });

  it('426 body schema round-trips', () => {
    const body = {
      error: 'upgrade_required',
      reason: 'client_too_old',
      server_api_epoch: DESKTOP_SERVER_API_EPOCH,
      minimum_client_epoch: MINIMUM_CLIENT_API_EPOCH,
    };
    expect(UpgradeRequiredBodySchema.parse(body)).toEqual(body);
  });

  it('executable wire-epoch step gate validates lockstep and tag step delta in package.sh', () => {
    const scriptRel = 'scripts/check-wire-epoch-step.mjs';
    expect(existsSync(join(REPO_ROOT, scriptRel))).toBe(true);
    const artifactRoot = join(REPO_ROOT, '.cache', 'test-artifacts', 'epoch-step-gate');
    mkdirSync(artifactRoot, { recursive: true });
    const root = mkdtempSync(join(artifactRoot, 'case-'));
    try {
      mkdirSync(join(root, 'scripts'), { recursive: true });
      mkdirSync(join(root, 'packages/shared/src'), { recursive: true });
      copyFileSync(join(REPO_ROOT, scriptRel), join(root, scriptRel));

      const writeAdmissions = (desktopApi: number, minClient = desktopApi, host = 12) => {
        writeFileSync(
          join(root, 'packages/shared/src/backend-admission.json'),
          JSON.stringify({
            desktopApi,
            desktopMinClient: minClient,
            desktopMinServer: desktopApi,
          }),
        );
        writeFileSync(
          join(root, 'packages/shared/src/daemon-admission.json'),
          JSON.stringify({ hostProtocolVersion: host, outboundProtocolVersion: 11 }),
        );
      };
      const git = (...args: string[]) =>
        spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5_000 });
      const run = () =>
        spawnSync(process.execPath, [scriptRel, root], {
          cwd: root,
          encoding: 'utf8',
          timeout: 5_000,
        });

      git('init');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      writeAdmissions(4);
      git('add', '.');
      git('commit', '-m', 'baseline');
      git('tag', 'desktop-v0.5.4');

      // Delta 0 and +1 pass.
      expect(run().status).toBe(0);
      writeAdmissions(5);
      expect(run().status).toBe(0);

      // Delta +2 within one unreleased generation fails closed.
      writeAdmissions(6);
      const jumped = run();
      expect(jumped.status).toBe(1);
      expect(jumped.stderr).toContain('delta=2');

      // Broken Plan-A lockstep fails closed.
      writeAdmissions(5, 4);
      const skewed = run();
      expect(skewed.status).toBe(1);
      expect(skewed.stderr).toContain('Plan-A lockstep violated');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(readFileSync(join(REPO_ROOT, 'scripts/package.sh'), 'utf8')).toContain(
      'check-wire-epoch-step.mjs',
    );
  });
});
