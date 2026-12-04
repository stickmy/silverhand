#!/usr/bin/env node
// Executable wire-epoch admission & git-tag step gate (replaces prose runbook reminder).
// 1. Verifies Plan-A lockstep (`desktopApi === desktopMinClient === desktopMinServer`).
// 2. When published `desktop-v*` / `daemon-v*` git tags exist locally, verifies each wire
//    axis stepped by `{0, +1}` relative to the latest published tag (never backwards and
//    never incremented more than once within a single unreleased generation).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(relPath) {
  return JSON.parse(readFileSync(join(repoRoot, relPath), 'utf8'));
}

function latestSemverTag(prefix) {
  const res = spawnSync('git', ['tag', '--merged', 'HEAD', '--list', `${prefix}*`], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (res.status !== 0 || !res.stdout) return null;
  const parsed = res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((tag) => {
      const m = new RegExp(`^${prefix}(\\d+)\\.(\\d+)\\.(\\d+)$`).exec(tag);
      return m ? { tag, parts: [Number(m[1]), Number(m[2]), Number(m[3])] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2]);
  return parsed.at(-1)?.tag ?? null;
}

function readGitShowJson(tag, relPath) {
  const res = spawnSync('git', ['show', `${tag}:${relPath}`], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (res.status !== 0 || !res.stdout) return null;
  return JSON.parse(res.stdout);
}

function assertStepZeroOrOne(axisName, current, baseline, tag) {
  const delta = current - baseline;
  if (delta !== 0 && delta !== 1) {
    console.error(
      `[epoch] ERROR: ${axisName} changed from ${baseline} (${tag}) to ${current} (delta=${delta}; expected 0 or +1)`,
    );
    process.exit(1);
  }
}

const backend = readJson('packages/shared/src/backend-admission.json');
const daemon = readJson('packages/shared/src/daemon-admission.json');
const { desktopApi, desktopMinClient, desktopMinServer } = backend;
const host = daemon.hostProtocolVersion;
const outbound = daemon.outboundProtocolVersion;

if (
  !Number.isInteger(desktopApi) ||
  desktopMinClient !== desktopApi ||
  desktopMinServer !== desktopApi
) {
  console.error(
    `[epoch] ERROR: Plan-A lockstep violated in backend-admission.json (desktopApi=${desktopApi}, minClient=${desktopMinClient}, minServer=${desktopMinServer})`,
  );
  process.exit(1);
}
if (!Number.isInteger(host) || !Number.isInteger(outbound)) {
  console.error('[epoch] ERROR: invalid daemon-admission.json protocol versions');
  process.exit(1);
}

const desktopTag = latestSemverTag('desktop-v');
if (desktopTag) {
  const prior = readGitShowJson(desktopTag, 'packages/shared/src/backend-admission.json');
  const priorApi = prior?.desktopApi;
  if (Number.isInteger(priorApi)) {
    assertStepZeroOrOne('desktopApi', desktopApi, priorApi, desktopTag);
  }
}

const daemonTag = latestSemverTag('daemon-v');
if (daemonTag) {
  const prior = readGitShowJson(daemonTag, 'packages/shared/src/daemon-admission.json');
  const priorHost = prior?.hostProtocolVersion;
  const priorOutbound = prior?.outboundProtocolVersion;
  if (Number.isInteger(priorHost)) {
    assertStepZeroOrOne('daemon.hostProtocolVersion', host, priorHost, daemonTag);
  }
  if (Number.isInteger(priorOutbound)) {
    assertStepZeroOrOne('daemon.outboundProtocolVersion', outbound, priorOutbound, daemonTag);
  }
}

console.log(
  `[epoch] Verified wire epochs (desktopApi=${desktopApi}, host=${host}, outbound=${outbound})`,
);
