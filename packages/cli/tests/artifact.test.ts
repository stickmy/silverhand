import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_MAX_FILES,
  ARTIFACT_REFUSAL_CODES,
  type ArtifactCommentsPageDto,
  type ArtifactDetailDto,
} from '@silverhand/shared';
import { parseArtifactRef } from '../src/commands/artifact.js';
import { findCommand } from '../src/commands/index.js';
import type { BackendClient } from '../src/client.js';
import type { CliEnv } from '../src/env.js';
import { CliError, mapHttpError } from '../src/errors.js';
import { parseArgs } from '../src/parse.js';

const dummyEnv = {} as CliEnv;

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeDetail(overrides: Partial<ArtifactDetailDto> = {}): ArtifactDetailDto {
  return {
    id: 'art_1',
    workspace_id: 'ws_1',
    artifact_number: 1,
    home_conversation_id: 'conv_1',
    thread_root_id: null,
    title: 'Spec',
    status: 'working',
    current_version: 2,
    entry_path: 'spec.md',
    kind: 'bundle',
    file_count: 2,
    total_bytes: 20,
    creator: { kind: 'agent', id: 'ag_1', name: 'Shannon' },
    settled_at: null,
    settled_version: null,
    open_comment_count: 0,
    created_at: 1000,
    updated_at: 2000,
    versions: [],
    files_version: 2,
    files: [
      { rel_path: 'spec.md', content_type: 'text/markdown', size: 10, sha256: 'sha_spec_v2' },
      {
        rel_path: 'app.js',
        content_type: 'application/javascript',
        size: 10,
        sha256: 'sha_app_v2',
      },
    ],
    followers: [],
    ...overrides,
  };
}

/**
 * Minimal stateful in-memory artifact server implementing full-manifest push,
 * blob reuse by sha256, and disjoint 3-way auto-merge (raising `artifact_conflict`
 * on overlapping edits) so round-trip CLI tests assert against the server's
 * actual final file set.
 */
function createStatefulMockServer(initialFiles: Record<string, string>) {
  const blobsBySha = new Map<string, Buffer>();
  const versions = new Map<number, Map<string, string>>();
  let currentVersion = 1;

  const v1 = new Map<string, string>();
  for (const [relPath, text] of Object.entries(initialFiles)) {
    const buf = Buffer.from(text, 'utf8');
    const sha = sha256Hex(buf);
    blobsBySha.set(sha, buf);
    v1.set(relPath, sha);
  }
  versions.set(1, v1);

  function toDetail(ver: number, mergedFiles?: string[]): ArtifactDetailDto {
    const manifest = versions.get(ver)!;
    const files = [...manifest.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rel_path, sha256]) => ({
        rel_path,
        content_type: 'text/plain',
        size: blobsBySha.get(sha256)!.length,
        sha256,
      }));
    return makeDetail({
      id: 'art_roundtrip',
      artifact_number: 7,
      current_version: currentVersion,
      files_version: ver,
      file_count: files.length,
      files,
      ...(mergedFiles && mergedFiles.length > 0 ? { merged_files: mergedFiles } : {}),
    });
  }

  function applyRemoteCommit(mutator: (next: Map<string, string>) => void): number {
    const prev = versions.get(currentVersion)!;
    const next = new Map(prev);
    mutator(next);
    currentVersion += 1;
    versions.set(currentVersion, next);
    return currentVersion;
  }

  function putRemoteFile(manifest: Map<string, string>, relPath: string, text: string): void {
    const buf = Buffer.from(text, 'utf8');
    const sha = sha256Hex(buf);
    blobsBySha.set(sha, buf);
    manifest.set(relPath, sha);
  }

  const client = {
    readArtifact: vi.fn(async (input: { version?: number }) => {
      return toDetail(input.version ?? currentVersion);
    }),
    downloadArtifactFile: vi.fn(async (input: { version: number; path: string }) => {
      const sha = versions.get(input.version)?.get(input.path);
      if (!sha) throw new Error(`missing ${input.path}@v${input.version}`);
      return blobsBySha.get(sha)!;
    }),
    pushArtifact: vi.fn(
      async (input: {
        baseVersion?: number;
        reusedManifest?: { rel_path: string; sha256: string }[];
        files: { relPath: string; buffer: Buffer }[];
      }) => {
        const incoming = new Map<string, string>();
        for (const r of input.reusedManifest ?? []) {
          if (!blobsBySha.has(r.sha256)) {
            throw new CliError({
              code: 'validation_error',
              subkind: 'artifact_blob_missing',
              message: `missing blob ${r.sha256}`,
              retriable: false,
            });
          }
          incoming.set(r.rel_path, r.sha256);
        }
        for (const f of input.files) {
          const sha = sha256Hex(f.buffer);
          blobsBySha.set(sha, f.buffer);
          incoming.set(f.relPath, sha);
        }

        const mergedFiles: string[] = [];
        let finalManifest = incoming;

        if (input.baseVersion !== undefined && input.baseVersion < currentVersion) {
          const base = versions.get(input.baseVersion)!;
          const head = versions.get(currentVersion)!;
          const allPaths = new Set([...base.keys(), ...head.keys(), ...incoming.keys()]);
          const conflicting: string[] = [];
          finalManifest = new Map<string, string>();
          for (const p of allPaths) {
            const b = base.get(p);
            const h = head.get(p);
            const inc = incoming.get(p);
            const remoteChanged = h !== b;
            const localChanged = inc !== b;
            if (remoteChanged && localChanged && h !== inc) {
              conflicting.push(p);
            } else if (remoteChanged && !localChanged) {
              mergedFiles.push(p);
              if (h !== undefined) finalManifest.set(p, h);
            } else if (inc !== undefined) {
              finalManifest.set(p, inc);
            }
          }
          if (conflicting.length > 0) {
            throw new CliError({
              code: 'conflict',
              subkind: 'artifact_conflict',
              message: `artifact has advanced to v${currentVersion}; conflicting files: ${conflicting.join(', ')}`,
              retriable: false,
              details: { conflicting_files: conflicting },
            });
          }
          mergedFiles.sort((a, b) => a.localeCompare(b));
        }

        currentVersion += 1;
        versions.set(currentVersion, finalManifest);
        return toDetail(currentVersion, mergedFiles);
      },
    ),
  } as unknown as BackendClient;

  return {
    client,
    applyRemoteCommit,
    putRemoteFile,
    getLatestFiles(): Record<string, string> {
      const out: Record<string, string> = {};
      for (const [p, sha] of versions.get(currentVersion)!.entries()) {
        out[p] = blobsBySha.get(sha)!.toString('utf8');
      }
      return out;
    },
    getCurrentVersion: () => currentVersion,
  };
}

describe('artifact CLI error subkind adoption', () => {
  it('adopts every ARTIFACT_REFUSAL_CODES entry verbatim as subkind', () => {
    for (const code of ARTIFACT_REFUSAL_CODES) {
      const status =
        code === 'artifact_stale' || code === 'artifact_conflict' || code === 'artifact_settled'
          ? 409
          : 400;
      const expectedClass = status === 409 ? 'conflict' : 'validation_error';
      const err = mapHttpError(status, JSON.stringify({ error: `msg for ${code}`, code }));
      expect(err.subkind, code).toBe(code);
      expect(err.code, code).toBe(expectedClass);
      expect(err.message, code).toBe(`msg for ${code}`);
      expect(err.retriable, code).toBe(false);
    }
  });
});

describe('artifact push / pull unified sync model and safety', () => {
  const pushCmd = findCommand('artifact', 'push')!;
  const pullCmd = findCommand('artifact', 'pull')!;

  it('round-trips pull -> local edits (tracked dotfiles, symlink, untracked .env, new file) -> push -> remote merge conflict -> single-step pull recovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-rt-'));
    const outside = await mkdtemp(join(tmpdir(), 'sh-art-rt-out-'));
    try {
      const server = createStatefulMockServer({
        'index.html': '<h1>v1</h1>',
        '.nojekyll': '',
        '.well-known/info.txt': 'well-known-v1',
        'kept.txt': 'keep-me-via-meta-sha',
        'removed.txt': 'delete-me',
        'stale.txt': 'remote-will-delete-this',
      });

      // 1. Pull v1 with trailing slash and explicit --target
      await pullCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs(['#artifact:7', '--dir', `${dir}${sep}`, '--target', '#conv:conv_1']),
      });
      expect(await readFile(join(dir, '.nojekyll'), 'utf8')).toBe('');
      expect(await readFile(join(dir, '.well-known', 'info.txt'), 'utf8')).toBe('well-known-v1');

      // 2. Local edits:
      //    - update index.html
      //    - replace tracked kept.txt with a symlink (must stay on server via meta sha)
      //    - genuinely delete tracked removed.txt (must be deleted on server)
      //    - add untracked local .env (must NOT be uploaded and is reported in skipped_dotfiles)
      await writeFile(join(dir, 'index.html'), '<h1>v2</h1>', 'utf8');
      await writeFile(join(outside, 'target.txt'), 'outside-bytes', 'utf8');
      await rm(join(dir, 'kept.txt'));
      await symlink(join(outside, 'target.txt'), join(dir, 'kept.txt'));
      await rm(join(dir, 'removed.txt'));
      await writeFile(join(dir, '.env'), 'LOCAL_SECRET=stay-local', 'utf8');

      const v2Out = (await pushCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs([`${dir}${sep}`, '--target', '#conv:conv_1']),
      })) as ArtifactDetailDto & { skipped_symlinks?: string[]; skipped_dotfiles?: string[] };

      expect(v2Out.current_version).toBe(2);
      expect(v2Out.skipped_symlinks).toEqual(['kept.txt']);
      expect(v2Out.skipped_dotfiles).toEqual(['.env']);
      expect(server.getLatestFiles()).toEqual({
        'index.html': '<h1>v2</h1>',
        '.nojekyll': '',
        '.well-known/info.txt': 'well-known-v1',
        'kept.txt': 'keep-me-via-meta-sha',
        'stale.txt': 'remote-will-delete-this',
      });

      // 3. Another writer commits v3 remotely: adds `.env` and deletes `stale.txt`.
      server.applyRemoteCommit((next) => {
        server.putRemoteFile(next, '.env', 'REMOTE_ENV=from-server');
        next.delete('stale.txt');
      });
      expect(server.getCurrentVersion()).toBe(3);

      // 4. Local writer edits index.html AND creates a brand-new `new.html`, then pushes (based on v2).
      //    Server merges v3 + local into v4, but local untracked `.env` blocks sync.
      //    Preflight writes ZERO files, keeps `.env` intact, and reports `artifact_sync_failed`.
      await writeFile(join(dir, 'index.html'), '<h1>v4</h1>', 'utf8');
      await writeFile(join(dir, 'new.html'), '<p>newly created in v4</p>', 'utf8');
      let syncErr: unknown;
      try {
        await pushCmd.run({
          env: dummyEnv,
          client: server.client,
          args: parseArgs([dir, '--target', '#conv:conv_1']),
        });
      } catch (err) {
        syncErr = err;
      }
      expect(syncErr).toBeInstanceOf(CliError);
      expect((syncErr as CliError).subkind).toBe('artifact_sync_failed');
      expect((syncErr as CliError).message).toContain('pushed as v4');
      expect((syncErr as CliError).message).toContain('art_roundtrip');
      expect((syncErr as CliError).message).toContain('.env');
      expect(await readFile(join(dir, '.env'), 'utf8')).toBe('LOCAL_SECRET=stay-local');
      expect(await readFile(join(dir, 'stale.txt'), 'utf8')).toBe('remote-will-delete-this');

      // 5. Running `pull` BEFORE moving `.env` and symlink `kept.txt` aside is blocked by preflight,
      //    while `new.html` and `index.html` (whose local sha already matches v4) are NOT flagged as conflicts.
      let pullBlocked: unknown;
      try {
        await pullCmd.run({
          env: dummyEnv,
          client: server.client,
          args: parseArgs(['art_roundtrip', '--dir', dir, '--target', '#conv:conv_1']),
        });
      } catch (err) {
        pullBlocked = err;
      }
      expect(pullBlocked).toBeInstanceOf(CliError);
      expect((pullBlocked as CliError).subkind).toBe('artifact_sync_failed');
      expect((pullBlocked as CliError).message).toContain('.env');
      expect((pullBlocked as CliError).message).toContain('kept.txt');
      expect((pullBlocked as CliError).message).not.toContain('new.html');
      expect((pullBlocked as CliError).message).not.toContain('index.html');
      expect(await readFile(join(dir, '.env'), 'utf8')).toBe('LOCAL_SECRET=stay-local');

      // 6. Move blocking local `.env` and symlink `kept.txt` aside, then pull -> succeeds in one step
      //    without flagging newly pushed `new.html` or edited `index.html`, writes remote `.env` & `kept.txt`,
      //    and deletes stale tracked `stale.txt` via meta diff.
      await rename(join(dir, '.env'), join(outside, 'local.env.bak'));
      await rm(join(dir, 'kept.txt'));
      await pullCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs(['art_roundtrip', '--dir', dir, '--target', '#conv:conv_1']),
      });

      expect(await readFile(join(dir, '.env'), 'utf8')).toBe('REMOTE_ENV=from-server');
      expect(await readFile(join(dir, 'kept.txt'), 'utf8')).toBe('keep-me-via-meta-sha');
      expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe('<h1>v4</h1>');
      expect(await readFile(join(dir, 'new.html'), 'utf8')).toBe('<p>newly created in v4</p>');
      await expect(readFile(join(dir, 'stale.txt'), 'utf8')).rejects.toThrow();

      const finalMeta = JSON.parse(await readFile(join(dir, '.silverhand-artifact.json'), 'utf8'));
      expect(finalMeta.version).toBe(4);
      expect(Object.keys(finalMeta.files).sort()).toEqual(
        Object.keys(server.getLatestFiles()).sort(),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses pull when tracked files have unpushed local edits that would be overwritten or deleted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-dirty-pull-'));
    try {
      const server = createStatefulMockServer({
        'spec.md': '# Spec v1',
        'notes.md': 'v1 notes',
      });

      await pullCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs(['#artifact:7', '--dir', dir]),
      });

      // Remote modifies spec.md and deletes notes.md.
      server.applyRemoteCommit((next) => {
        server.putRemoteFile(next, 'spec.md', '# Spec v2 (remote)');
        next.delete('notes.md');
      });

      // Local writer has unpushed edits to BOTH spec.md and notes.md.
      await writeFile(join(dir, 'spec.md'), '# Spec v1 + local work', 'utf8');
      await writeFile(join(dir, 'notes.md'), 'local edited notes', 'utf8');

      // Overlapping push fails with `artifact_conflict`.
      let pushErr: unknown;
      try {
        await pushCmd.run({ env: dummyEnv, client: server.client, args: parseArgs([dir]) });
      } catch (err) {
        pushErr = err;
      }
      expect(pushErr).toBeInstanceOf(CliError);
      expect((pushErr as CliError).subkind).toBe('artifact_conflict');

      // Following pull MUST refuse instead of clobbering or deleting local edits!
      let pullErr: unknown;
      try {
        await pullCmd.run({
          env: dummyEnv,
          client: server.client,
          args: parseArgs(['art_roundtrip', '--dir', dir]),
        });
      } catch (err) {
        pullErr = err;
      }
      expect(pullErr).toBeInstanceOf(CliError);
      expect((pullErr as CliError).subkind).toBe('artifact_sync_failed');
      expect((pullErr as CliError).message).toContain(
        'Local edits to spec.md, notes.md would be overwritten',
      );
      expect((pullErr as CliError).message).toContain(
        'Move them aside or pull into a clean directory, then reapply.',
      );
      // Local edits remain completely intact.
      expect(await readFile(join(dir, 'spec.md'), 'utf8')).toBe('# Spec v1 + local work');
      expect(await readFile(join(dir, 'notes.md'), 'utf8')).toBe('local edited notes');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('uses local meta id directly when --artifact matches, preserves meta on mismatch, refuses pull into another artifact dir, and rejects corrupted meta', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-meta-match-'));
    try {
      await writeFile(join(dir, 'spec.md'), '# hello', 'utf8');
      const sha = sha256Hex('# hello');
      await writeFile(
        join(dir, '.silverhand-artifact.json'),
        JSON.stringify({
          artifact_id: 'art_1',
          artifact_number: 1,
          version: 3,
          files: { 'spec.md': sha },
        }),
        'utf8',
      );

      // Matching `--artifact '#artifact:1'` sends `artifactId: 'art_1'` directly (no artifactNumber)
      // and reuses meta version=3 + sha without requiring `--target` or `--base-version`.
      const pushMatching = vi
        .fn()
        .mockResolvedValue(
          makeDetail({ id: 'art_1', artifact_number: 1, current_version: 4, files_version: 4 }),
        );
      await pushCmd.run({
        env: dummyEnv,
        client: { pushArtifact: pushMatching } as unknown as BackendClient,
        args: parseArgs([dir, '--artifact', '#artifact:1']),
      });
      expect(pushMatching).toHaveBeenCalledWith(
        expect.objectContaining({
          artifactId: 'art_1',
          artifactNumber: undefined,
          baseVersion: 3,
          reusedManifest: [{ rel_path: 'spec.md', sha256: sha }],
        }),
      );

      // Mismatched `--artifact '#artifact:99'` without `--base-version` rejects pre-flight.
      const pushMismatchNoBase = vi.fn();
      let mismatchErr: unknown;
      try {
        await pushCmd.run({
          env: dummyEnv,
          client: { pushArtifact: pushMismatchNoBase } as unknown as BackendClient,
          args: parseArgs([dir, '--artifact', '#artifact:99']),
        });
      } catch (err) {
        mismatchErr = err;
      }
      expect(mismatchErr).toBeInstanceOf(CliError);
      expect((mismatchErr as CliError).subkind).toBe('artifact_base_required');
      expect(pushMismatchNoBase).not.toHaveBeenCalled();

      // Mismatched `--artifact '#artifact:99' --base-version 1` pushes without overwriting dir's meta for `art_1`
      // and reports `local_sync: "skipped"`.
      const pushMismatchWithBase = vi
        .fn()
        .mockResolvedValue(
          makeDetail({ id: 'art_99', artifact_number: 99, current_version: 2, files_version: 2 }),
        );
      const mismatchOut = (await pushCmd.run({
        env: dummyEnv,
        client: { pushArtifact: pushMismatchWithBase } as unknown as BackendClient,
        args: parseArgs([dir, '--artifact', '#artifact:99', '--base-version', '1']),
      })) as ArtifactDetailDto & { local_sync?: string };
      expect(mismatchOut.local_sync).toBe('skipped');
      const preservedMeta = JSON.parse(
        await readFile(join(dir, '.silverhand-artifact.json'), 'utf8'),
      );
      expect(preservedMeta.artifact_id).toBe('art_1');

      // Pushing with a different `--target` and no `--artifact` refuses instead of hijacking stale meta.
      const pushWrongTarget = vi.fn();
      await expect(
        pushCmd.run({
          env: dummyEnv,
          client: { pushArtifact: pushWrongTarget } as unknown as BackendClient,
          args: parseArgs([dir, '--target', '#conv:conv_other']),
        }),
      ).rejects.toThrow(/already tracks #artifact:1/);
      expect(pushWrongTarget).not.toHaveBeenCalled();

      // Pulling a different artifact (`art_99`) into a dir tracked by `art_1` is refused.
      const readOther = vi
        .fn()
        .mockResolvedValue(
          makeDetail({ id: 'art_99', artifact_number: 99, current_version: 2, files_version: 2 }),
        );
      let crossPullErr: unknown;
      try {
        await pullCmd.run({
          env: dummyEnv,
          client: {
            readArtifact: readOther,
            downloadArtifactFile: vi.fn(),
          } as unknown as BackendClient,
          args: parseArgs(['art_99', '--dir', dir]),
        });
      } catch (err) {
        crossPullErr = err;
      }
      expect(crossPullErr).toBeInstanceOf(CliError);
      expect((crossPullErr as CliError).subkind).toBe('artifact_sync_failed');
      expect((crossPullErr as CliError).message).toContain('art_1');

      // Corrupted `.silverhand-artifact.json` errors instead of silently creating a new artifact.
      await writeFile(join(dir, '.silverhand-artifact.json'), '{not valid json', 'utf8');
      await expect(
        pushCmd.run({
          env: dummyEnv,
          client: { pushArtifact: vi.fn() } as unknown as BackendClient,
          args: parseArgs([dir]),
        }),
      ).rejects.toThrow(/corrupted \.silverhand-artifact\.json/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects single-file update without --base-version pre-flight before uploading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-base-req-'));
    try {
      const file = join(dir, 'spec.md');
      await writeFile(file, '# Hello', 'utf8');
      const pushArtifact = vi.fn();
      const client = { pushArtifact } as unknown as BackendClient;

      let caught: unknown;
      try {
        await pushCmd.run({
          env: dummyEnv,
          client,
          args: parseArgs([file, '--artifact', '#artifact:1']),
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CliError);
      expect((caught as CliError).subkind).toBe('artifact_base_required');
      expect((caught as CliError).message).toContain('--base-version');
      expect(pushArtifact).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('single-file push sets singleFile=true and pull --version records files_version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-single-'));
    const pullDir = await mkdtemp(join(tmpdir(), 'sh-art-pull-ver-'));
    try {
      const file = join(dir, 'spec.md');
      await writeFile(file, '# Hello', 'utf8');
      const pushArtifact = vi
        .fn()
        .mockResolvedValue(makeDetail({ current_version: 2, files_version: 2 }));
      await pushCmd.run({
        env: dummyEnv,
        client: { pushArtifact } as unknown as BackendClient,
        args: parseArgs([file, '--artifact', '#artifact:1', '--base-version', '1']),
      });
      expect(pushArtifact).toHaveBeenCalledWith(expect.objectContaining({ singleFile: true }));

      const readArtifact = vi.fn().mockResolvedValue(
        makeDetail({
          current_version: 5,
          files_version: 2,
          files: [{ rel_path: 'spec.md', content_type: 'text/markdown', size: 5, sha256: 'sha_2' }],
        }),
      );
      const downloadArtifactFile = vi.fn().mockResolvedValue(Buffer.from('v2 ok', 'utf8'));
      await pullCmd.run({
        env: dummyEnv,
        client: { readArtifact, downloadArtifactFile } as unknown as BackendClient,
        args: parseArgs([
          '#artifact:1',
          '--dir',
          `${pullDir}${sep}`,
          '--version',
          '2',
          '--target',
          '#conv:conv_1',
        ]),
      });
      expect(downloadArtifactFile).toHaveBeenCalledWith({
        artifactId: 'art_1',
        version: 2,
        path: 'spec.md',
        target: '#conv:conv_1',
      });
      const meta = JSON.parse(await readFile(join(pullDir, '.silverhand-artifact.json'), 'utf8'));
      expect(meta.version).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(pullDir, { recursive: true, force: true });
    }
  });

  it('enforces file count limit before uploading and refuses path traversal during pull', async () => {
    const tooManyDir = await mkdtemp(join(tmpdir(), 'sh-art-limit-'));
    const pullDir = await mkdtemp(join(tmpdir(), 'sh-art-traversal-'));
    try {
      for (let i = 0; i <= ARTIFACT_MAX_FILES; i++) {
        await writeFile(join(tooManyDir, `f-${String(i).padStart(3, '0')}.txt`), 'x', 'utf8');
      }
      const pushArtifact = vi.fn();
      let caught: unknown;
      try {
        await pushCmd.run({
          env: dummyEnv,
          client: { pushArtifact } as unknown as BackendClient,
          args: parseArgs([tooManyDir]),
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CliError);
      expect((caught as CliError).subkind).toBe('artifact_too_many_files');
      expect(pushArtifact).not.toHaveBeenCalled();

      const readArtifact = vi.fn().mockResolvedValue(
        makeDetail({
          files: [{ rel_path: '../escape.txt', content_type: 'text/plain', size: 1, sha256: 'x' }],
        }),
      );
      await expect(
        pullCmd.run({
          env: dummyEnv,
          client: { readArtifact, downloadArtifactFile: vi.fn() } as unknown as BackendClient,
          args: parseArgs(['#artifact:1', '--dir', pullDir]),
        }),
      ).rejects.toThrow(/unsafe artifact path/);
    } finally {
      await rm(tooManyDir, { recursive: true, force: true });
      await rm(pullDir, { recursive: true, force: true });
    }
  });

  it('records uploaded shas at old version on sync failure so later remote edits pull cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sh-art-sync-fail-'));
    const outside = await mkdtemp(join(tmpdir(), 'sh-art-sync-bak-'));
    try {
      const server = createStatefulMockServer({
        'a.txt': 'v1-a',
        'b.txt': 'v1-b',
      });
      await pullCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs(['#artifact:7', '--dir', dir, '--target', '#conv:conv_1']),
      });

      // Remote commits v2 editing b.txt and adding .env.
      server.applyRemoteCommit((next) => {
        server.putRemoteFile(next, 'b.txt', 'v2-b');
        server.putRemoteFile(next, '.env', 'REMOTE_ENV=1');
      });

      // Local edits a.txt and has an untracked .env that blocks merge sync.
      await writeFile(join(dir, 'a.txt'), 'v3-a-from-local', 'utf8');
      await writeFile(join(dir, '.env'), 'LOCAL_ENV=1', 'utf8');
      await expect(
        pushCmd.run({
          env: dummyEnv,
          client: server.client,
          args: parseArgs([dir, '--target', '#conv:conv_1']),
        }),
      ).rejects.toMatchObject({ subkind: 'artifact_sync_failed' });

      // Meta keeps the pre-sync version (1) while recording the uploaded sha of a.txt.
      const partialMeta = JSON.parse(
        await readFile(join(dir, '.silverhand-artifact.json'), 'utf8'),
      );
      expect(partialMeta.version).toBe(1);
      expect(partialMeta.files['a.txt']).toBe(sha256Hex('v3-a-from-local'));
      expect(partialMeta.files['b.txt']).toBe(sha256Hex('v1-b'));

      // Another remote commit (v4) now edits a.txt on top of what we pushed.
      server.applyRemoteCommit((next) => {
        server.putRemoteFile(next, 'a.txt', 'v4-a-from-remote');
      });

      // Moving .env aside and pulling must succeed cleanly without falsely flagging a.txt as dirty.
      await rename(join(dir, '.env'), join(outside, 'local.env'));
      await pullCmd.run({
        env: dummyEnv,
        client: server.client,
        args: parseArgs(['art_roundtrip', '--dir', dir, '--target', '#conv:conv_1']),
      });
      expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('v4-a-from-remote');
      expect(await readFile(join(dir, 'b.txt'), 'utf8')).toBe('v2-b');
      expect(await readFile(join(dir, '.env'), 'utf8')).toBe('REMOTE_ENV=1');
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('parses notice header, hash, numeric, and raw-id artifact references', () => {
    expect(parseArtifactRef('#artifact:7')).toEqual({ artifactNumber: 7 });
    expect(parseArtifactRef('artifact=#7')).toEqual({ artifactNumber: 7 });
    expect(parseArtifactRef('#7')).toEqual({ artifactNumber: 7 });
    expect(parseArtifactRef('7')).toEqual({ artifactNumber: 7 });
    expect(parseArtifactRef('art_abc123')).toEqual({ id: 'art_abc123' });
  });

  it('paginates artifact comments until has_more is false', async () => {
    const commentsCmd = findCommand('artifact', 'comments')!;
    const makeComment = (seq: number) => ({
      id: `cmt_${seq}`,
      artifact_id: 'art_1',
      comment_seq: seq,
      version: 1,
      parent_comment_id: null,
      review_id: null,
      anchor: null,
      body: `comment ${seq}`,
      attachment_ids: [],
      state: 'published' as const,
      status: 'open' as const,
      author: { kind: 'user' as const, id: 'u1', name: 'shiki' },
      resolved_by: null,
      resolved_at: null,
      resolved_version: null,
      created_at: 1000 + seq,
      updated_at: 1000 + seq,
    });
    const listArtifactComments = vi
      .fn()
      .mockResolvedValueOnce({
        artifact_id: 'art_1',
        artifact_number: 1,
        current_version: 2,
        comments: [makeComment(1), makeComment(2)],
        drafts: [],
        open_comment_count: 3,
        following: true,
        has_more: true,
        next_after_seq: 2,
      } satisfies ArtifactCommentsPageDto)
      .mockResolvedValueOnce({
        artifact_id: 'art_1',
        artifact_number: 1,
        current_version: 2,
        comments: [makeComment(3)],
        drafts: [],
        open_comment_count: 3,
        following: true,
        has_more: false,
        next_after_seq: null,
      } satisfies ArtifactCommentsPageDto);

    const result = (await commentsCmd.run({
      env: dummyEnv,
      client: { listArtifactComments } as unknown as BackendClient,
      args: parseArgs(['#artifact:1', '--target', '#conv:conv_1']),
    })) as ArtifactCommentsPageDto;

    expect(listArtifactComments).toHaveBeenCalledTimes(2);
    expect(listArtifactComments).toHaveBeenNthCalledWith(1, {
      id: undefined,
      artifactNumber: 1,
      target: '#conv:conv_1',
      status: undefined,
      afterSeq: undefined,
    });
    expect(listArtifactComments).toHaveBeenNthCalledWith(2, {
      id: undefined,
      artifactNumber: 1,
      target: '#conv:conv_1',
      status: undefined,
      afterSeq: 2,
    });
    expect(result.comments.map((c) => c.comment_seq)).toEqual([1, 2, 3]);
    expect(result.has_more).toBe(false);
    expect(result.next_after_seq).toBeNull();
  });

  it('trims trailing heredoc newlines while preserving leading indentation in artifact comment', async () => {
    const commentCmd = findCommand('artifact', 'comment')!;
    const createArtifactComment = vi.fn().mockResolvedValue({ id: 'cmt_1' });
    const originalStdin = process.stdin;
    Object.defineProperty(process, 'stdin', {
      value: Readable.from([Buffer.from('    const x = 1;\n    return x;\n\n', 'utf8')]),
      configurable: true,
    });
    try {
      await commentCmd.run({
        env: dummyEnv,
        client: { createArtifactComment } as unknown as BackendClient,
        args: parseArgs(['#artifact:1']),
      });
    } finally {
      Object.defineProperty(process, 'stdin', {
        value: originalStdin,
        configurable: true,
      });
    }
    expect(createArtifactComment).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactNumber: 1,
        body: '    const x = 1;\n    return x;',
      }),
    );
  });

  it('passes repeatable --resolve ids on artifact comment', async () => {
    const commentCmd = findCommand('artifact', 'comment')!;
    const createArtifactComment = vi.fn().mockResolvedValue({ id: 'cmt_sum' });
    const originalStdin = process.stdin;
    Object.defineProperty(process, 'stdin', {
      value: Readable.from([Buffer.from('Addressed all comments in v2\n', 'utf8')]),
      configurable: true,
    });
    try {
      await commentCmd.run({
        env: dummyEnv,
        client: { createArtifactComment } as unknown as BackendClient,
        args: parseArgs(['#artifact:6', '--resolve', 'cmt_1', '--resolve', 'cmt_2']),
      });
    } finally {
      Object.defineProperty(process, 'stdin', {
        value: originalStdin,
        configurable: true,
      });
    }
    expect(createArtifactComment).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactNumber: 6,
        body: 'Addressed all comments in v2',
        resolveCommentIds: ['cmt_1', 'cmt_2'],
      }),
    );
  });

  it('passes repeatable --comment ids on artifact resolve', async () => {
    const resolveCmd = findCommand('artifact', 'resolve')!;
    const resolveArtifactComment = vi.fn().mockResolvedValue({ comments: [] });
    await resolveCmd.run({
      env: dummyEnv,
      client: { resolveArtifactComment } as unknown as BackendClient,
      args: parseArgs(['#artifact:6', '--comment', 'cmt_1', '--comment', 'cmt_2']),
    });
    expect(resolveArtifactComment).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactNumber: 6,
        commentIds: ['cmt_1', 'cmt_2'],
        status: 'resolved',
      }),
    );
  });
});
