/**
 * `silverhand artifact` — push, pull, list, read, settle (#task:3383).
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  ARTIFACT_MAX_FILE_BYTES,
  ARTIFACT_MAX_FILES,
  ARTIFACT_MAX_TOTAL_BYTES,
  type ArtifactCommentsPageDto,
  type ArtifactCommentStatus,
  type ArtifactDetailDto,
  type ArtifactStatus,
} from '@silverhand/shared';
import type { BackendClient } from '../client.js';
import { CliError } from '../errors.js';
import { flagBool, flagString, flagStringArray, type ParsedArgs } from '../parse.js';
import { decodeStdinUtf8, readAllStdin } from '../stdin.js';
import type { Command } from './index.js';

const ARTIFACT_COMMENT_MAX_BYTES = 32 * 1024;

const ARTIFACT_META_FILENAME = '.silverhand-artifact.json';
const IGNORED_NAMES = new Set(['.git', 'node_modules', '.DS_Store', ARTIFACT_META_FILENAME]);

interface LocalArtifactMeta {
  artifact_id: string;
  artifact_number: number;
  home_conversation_id?: string;
  target?: string;
  version: number;
  files?: Record<string, string>;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function parseArtifactRef(raw: string): { id?: string; artifactNumber?: number } {
  const trimmed = raw.trim();
  const numMatch = /^(?:(?:artifact=)?#|#artifact:)([1-9]\d*)$/i.exec(trimmed);
  if (numMatch) {
    return { artifactNumber: Number(numMatch[1]) };
  }
  if (/^[1-9]\d*$/.test(trimmed)) {
    return { artifactNumber: Number(trimmed) };
  }
  return { id: trimmed };
}

function operandOrFlag(args: ParsedArgs, verb: string, flag: string): string | undefined {
  const fromFlag = flagString(args, flag);
  const tokens = args.positional;
  if (tokens.length === 0) return fromFlag;
  if (tokens.length > 1 || fromFlag !== undefined) {
    throw new CliError({
      code: 'validation_error',
      subkind: 'unexpected_arguments',
      message:
        `silverhand artifact ${verb} takes ONE <${flag}>, either as --${flag} or as the ` +
        `positional operand.`,
      retriable: false,
      details: { command: `artifact ${verb}`, flag, positional: tokens.slice() },
    });
  }
  return tokens[0];
}

function parsePositiveIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(raw.trim())) {
    throw new CliError({
      code: 'validation_error',
      message: `--${name} must be a positive integer`,
      retriable: false,
    });
  }
  return Number(raw.trim());
}

function parseStatusFlag(raw: string | undefined): ArtifactStatus | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed !== 'working' && trimmed !== 'settled') {
    throw new CliError({
      code: 'validation_error',
      message: '--status must be "working" or "settled"',
      retriable: false,
    });
  }
  return trimmed;
}

function wrapFsError(action: string, targetPath: string, err: unknown): CliError {
  if (err instanceof CliError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const detail = err instanceof Error ? err.message : String(err);
  if (code === 'ENOENT') {
    return new CliError({
      code: 'not_found',
      message: `cannot ${action} ${targetPath}: ${detail}`,
      retriable: false,
    });
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new CliError({
      code: 'forbidden',
      message: `cannot ${action} ${targetPath}: ${detail}`,
      retriable: false,
    });
  }
  return new CliError({
    code: 'internal',
    message: `cannot ${action} ${targetPath}: ${detail}`,
    retriable: false,
  });
}

class SyncConflictError extends Error {
  constructor(
    public readonly blocking: string[],
    public readonly dirtyEdits: string[],
  ) {
    super([...dirtyEdits, ...blocking].join(', '));
  }
}

function resolveSafeDest(baseDir: string, relPath: string): string {
  const root = resolve(baseDir);
  const prefix = root.endsWith(sep) ? root : root + sep;
  const dest = resolve(root, relPath);
  if (!dest.startsWith(prefix)) {
    throw new CliError({
      code: 'validation_error',
      message: `refusing unsafe artifact path: ${relPath}`,
      retriable: false,
    });
  }
  return dest;
}

function metaMatchesArtifactRef(
  meta: LocalArtifactMeta,
  ref: { id?: string; artifactNumber?: number } | null,
): boolean {
  if (!ref) return true;
  if (ref.id !== undefined) return meta.artifact_id === ref.id;
  if (ref.artifactNumber !== undefined) return meta.artifact_number === ref.artifactNumber;
  return false;
}

async function readLocalMeta(dir: string): Promise<LocalArtifactMeta | null> {
  const metaPath = join(dir, ARTIFACT_META_FILENAME);
  let rawMeta: string;
  try {
    rawMeta = await readFile(metaPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return null;
    }
    throw wrapFsError('read', metaPath, err);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawMeta);
  } catch {
    throw new CliError({
      code: 'validation_error',
      message: `corrupted ${ARTIFACT_META_FILENAME} in ${dir}: remove it or run \`silverhand artifact pull\` into a clean directory`,
      retriable: false,
    });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError({
      code: 'validation_error',
      message: `corrupted ${ARTIFACT_META_FILENAME} in ${dir}: remove it or run \`silverhand artifact pull\` into a clean directory`,
      retriable: false,
    });
  }
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.artifact_id !== 'string' ||
    obj.artifact_id.trim().length === 0 ||
    typeof obj.version !== 'number' ||
    !Number.isInteger(obj.version) ||
    obj.version < 1
  ) {
    throw new CliError({
      code: 'validation_error',
      message: `corrupted ${ARTIFACT_META_FILENAME} in ${dir}: remove it or run \`silverhand artifact pull\` into a clean directory`,
      retriable: false,
    });
  }
  let files: Record<string, string> | undefined;
  if (obj.files !== undefined) {
    if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) {
      throw new CliError({
        code: 'validation_error',
        message: `corrupted ${ARTIFACT_META_FILENAME} in ${dir}: remove it or run \`silverhand artifact pull\` into a clean directory`,
        retriable: false,
      });
    }
    const rawFiles = obj.files as Record<string, unknown>;
    files = {};
    for (const [k, v] of Object.entries(rawFiles)) {
      if (typeof v !== 'string') {
        throw new CliError({
          code: 'validation_error',
          message: `corrupted ${ARTIFACT_META_FILENAME} in ${dir}: remove it or run \`silverhand artifact pull\` into a clean directory`,
          retriable: false,
        });
      }
      files[k] = v;
    }
  }
  return {
    artifact_id: obj.artifact_id,
    artifact_number:
      typeof obj.artifact_number === 'number' && Number.isInteger(obj.artifact_number)
        ? obj.artifact_number
        : 0,
    ...(typeof obj.home_conversation_id === 'string' && obj.home_conversation_id.trim().length > 0
      ? { home_conversation_id: obj.home_conversation_id }
      : {}),
    ...(typeof obj.target === 'string' && obj.target.trim().length > 0
      ? { target: obj.target }
      : {}),
    version: obj.version,
    files,
  };
}

/**
 * Inspect every segment of `relPath` under `rootDir` using `lstat` without
 * modifying disk. Used by both push collection and sync preflight so tracking
 * and write safety share one definition.
 */
async function inspectPathChain(
  rootDir: string,
  relPath: string,
): Promise<
  | { kind: 'missing' }
  | { kind: 'symlink'; at: string }
  | { kind: 'blocked_ancestor'; at: string }
  | { kind: 'file'; size: number }
  | { kind: 'other' }
> {
  const root = resolve(rootDir);
  const segments = relPath.split('/').filter(Boolean);
  let cur = root;
  for (let i = 0; i < segments.length; i++) {
    cur = join(cur, segments[i]!);
    const isLeaf = i === segments.length - 1;
    let lst;
    try {
      lst = await lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        return { kind: 'missing' };
      }
      throw wrapFsError('inspect', cur, err);
    }
    if (lst.isSymbolicLink()) {
      return { kind: 'symlink', at: segments.slice(0, i + 1).join('/') };
    }
    if (!isLeaf) {
      if (!lst.isDirectory()) {
        return { kind: 'blocked_ancestor', at: segments.slice(0, i + 1).join('/') };
      }
    } else if (lst.isFile()) {
      return { kind: 'file', size: lst.size };
    } else {
      return { kind: 'other' };
    }
  }
  return { kind: 'missing' };
}

/**
 * Preflight a full batch of writes and deletions before touching disk.
 * Rejects the entire batch if any target traverses a symbolic link, would
 * overwrite an untracked local file whose contents differ from remote, or
 * would overwrite/delete a tracked file with unpushed local edits.
 *
 * Returns the subset of `writePaths` whose on-disk contents already match the
 * remote sha256 so callers can skip redundant downloads/writes.
 */
async function preflightSyncPlan(input: {
  rootDir: string;
  writePaths: readonly string[];
  deletePaths: readonly string[];
  trackedFiles: Readonly<Record<string, string>>;
  remoteFiles: ReadonlyMap<string, string>;
}): Promise<{ unchangedPaths: Set<string> }> {
  const blocking: string[] = [];
  const dirtyEdits: string[] = [];
  const unchangedPaths = new Set<string>();

  for (const relPath of input.writePaths) {
    const dest = resolveSafeDest(input.rootDir, relPath);
    const state = await inspectPathChain(input.rootDir, relPath);
    if (state.kind === 'symlink') {
      blocking.push(`${relPath} (symbolic link at ${state.at})`);
    } else if (state.kind === 'blocked_ancestor') {
      blocking.push(`${relPath} (blocked by non-directory at ${state.at})`);
    } else if (state.kind === 'other') {
      blocking.push(`${relPath} (non-file exists at target path)`);
    } else if (state.kind === 'file') {
      let localBuf: Buffer;
      try {
        localBuf = await readFile(dest);
      } catch (err) {
        throw wrapFsError('read', dest, err);
      }
      const localSha = sha256Hex(localBuf);
      const remoteSha = input.remoteFiles.get(relPath);
      if (remoteSha !== undefined && localSha === remoteSha) {
        unchangedPaths.add(relPath);
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(input.trackedFiles, relPath)) {
        if (localSha !== input.trackedFiles[relPath]) {
          dirtyEdits.push(relPath);
        }
      } else {
        blocking.push(`${relPath} (untracked local file)`);
      }
    }
  }

  for (const relPath of input.deletePaths) {
    const dest = resolveSafeDest(input.rootDir, relPath);
    const state = await inspectPathChain(input.rootDir, relPath);
    if (state.kind === 'symlink') {
      blocking.push(`${relPath} (symbolic link at ${state.at})`);
    } else if (state.kind === 'blocked_ancestor') {
      blocking.push(`${relPath} (blocked by non-directory at ${state.at})`);
    } else if (state.kind === 'other') {
      blocking.push(`${relPath} (non-file exists at delete path)`);
    } else if (state.kind === 'file') {
      let localBuf: Buffer;
      try {
        localBuf = await readFile(dest);
      } catch (err) {
        throw wrapFsError('read', dest, err);
      }
      const localSha = sha256Hex(localBuf);
      if (Object.prototype.hasOwnProperty.call(input.trackedFiles, relPath)) {
        if (localSha !== input.trackedFiles[relPath]) {
          dirtyEdits.push(relPath);
        }
      } else {
        blocking.push(`${relPath} (untracked local file)`);
      }
    }
  }

  if (blocking.length > 0 || dirtyEdits.length > 0) {
    throw new SyncConflictError(blocking, dirtyEdits);
  }
  return { unchangedPaths };
}

async function applySyncPlan(input: {
  client: BackendClient;
  detail: ArtifactDetailDto;
  target?: string;
  rootDir: string;
  writePaths: readonly string[];
  deletePaths: readonly string[];
  trackedFiles: Readonly<Record<string, string>>;
}): Promise<string[]> {
  const remoteFiles = new Map<string, string>(
    input.detail.files.map((f) => [f.rel_path, f.sha256] as const),
  );
  const { unchangedPaths } = await preflightSyncPlan({
    rootDir: input.rootDir,
    writePaths: input.writePaths,
    deletePaths: input.deletePaths,
    trackedFiles: input.trackedFiles,
    remoteFiles,
  });

  // Download all changed files before modifying disk so network failures leave local files untouched.
  const downloaded: { relPath: string; dest: string; bytes: Buffer }[] = [];
  for (const relPath of input.writePaths) {
    if (unchangedPaths.has(relPath)) continue;
    const dest = resolveSafeDest(input.rootDir, relPath);
    const bytes = await input.client.downloadArtifactFile({
      artifactId: input.detail.id,
      version: input.detail.files_version,
      path: relPath,
      target: input.target,
    });
    downloaded.push({ relPath, dest, bytes });
  }

  try {
    await mkdir(input.rootDir, { recursive: true });
  } catch (err) {
    throw wrapFsError('create directory', input.rootDir, err);
  }

  for (const item of downloaded) {
    try {
      await mkdir(dirname(item.dest), { recursive: true });
      await writeFile(item.dest, item.bytes);
    } catch (err) {
      throw wrapFsError('write', item.dest, err);
    }
  }

  for (const relPath of input.deletePaths) {
    const dest = resolveSafeDest(input.rootDir, relPath);
    const state = await inspectPathChain(input.rootDir, relPath);
    if (state.kind === 'file') {
      try {
        await rm(dest, { force: true });
      } catch (err) {
        throw wrapFsError('remove', dest, err);
      }
    }
  }

  await writeLocalMeta(input.rootDir, input.detail, input.target);
  return [...input.writePaths];
}

async function collectFiles(
  rootPath: string,
  isDirectory: boolean,
  fileSize: number,
  effectiveMeta: LocalArtifactMeta | null,
): Promise<{
  files: { relPath: string; buffer: Buffer; sha256: string }[];
  preservedTracked: { rel_path: string; sha256: string }[];
  deletedTracked: string[];
  skippedSymlinks: string[];
  skippedDotfiles: string[];
}> {
  if (!isDirectory) {
    if (fileSize > ARTIFACT_MAX_FILE_BYTES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_file_too_large',
        message: `file '${basename(rootPath)}' (${fileSize} bytes) exceeds maximum size of ${ARTIFACT_MAX_FILE_BYTES} bytes`,
        retriable: false,
      });
    }
    let buffer: Buffer;
    try {
      buffer = await readFile(rootPath);
    } catch (err) {
      throw wrapFsError('read', rootPath, err);
    }
    return {
      files: [{ relPath: basename(rootPath), buffer, sha256: sha256Hex(buffer) }],
      preservedTracked: [],
      deletedTracked: [],
      skippedSymlinks: [],
      skippedDotfiles: [],
    };
  }

  const trackedFiles = effectiveMeta?.files ?? {};
  const trackedSet = new Set<string>(Object.keys(trackedFiles));
  const trackedDirPrefixes = new Set<string>();
  for (const p of trackedSet) {
    let idx = p.indexOf('/');
    while (idx !== -1) {
      trackedDirPrefixes.add(p.slice(0, idx));
      idx = p.indexOf('/', idx + 1);
    }
  }
  const collected: { relPath: string; buffer: Buffer; sha256: string }[] = [];
  const preservedTracked: { rel_path: string; sha256: string }[] = [];
  const deletedTracked: string[] = [];
  const skippedSymlinks: string[] = [];
  const skippedDotfiles: string[] = [];
  let totalBytes = 0;

  // 1. Meta is the sole tracking manifest: every tracked path stays in the
  //    submitted manifest unless genuinely deleted (`ENOENT`). If a tracked path
  //    was replaced by a symlink or is unreadable, preserve its meta sha256 so
  //    the server never silently drops it.
  for (const relPath of Object.keys(trackedFiles).sort((a, b) => a.localeCompare(b))) {
    const trackedSha = trackedFiles[relPath]!;
    const full = resolveSafeDest(rootPath, relPath);
    const state = await inspectPathChain(rootPath, relPath);
    if (state.kind === 'missing') {
      deletedTracked.push(relPath);
      continue;
    }
    if (state.kind === 'symlink') {
      skippedSymlinks.push(relPath);
      preservedTracked.push({ rel_path: relPath, sha256: trackedSha });
      continue;
    }
    if (state.kind !== 'file') {
      preservedTracked.push({ rel_path: relPath, sha256: trackedSha });
      continue;
    }
    if (collected.length + preservedTracked.length >= ARTIFACT_MAX_FILES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_too_many_files',
        message: `directory exceeds maximum of ${ARTIFACT_MAX_FILES} files`,
        retriable: false,
      });
    }
    if (state.size > ARTIFACT_MAX_FILE_BYTES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_file_too_large',
        message: `file '${relPath}' (${state.size} bytes) exceeds maximum size of ${ARTIFACT_MAX_FILE_BYTES} bytes`,
        retriable: false,
      });
    }
    if (totalBytes + state.size > ARTIFACT_MAX_TOTAL_BYTES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_too_large',
        message: `directory exceeds maximum total size of ${ARTIFACT_MAX_TOTAL_BYTES} bytes`,
        retriable: false,
      });
    }
    let buffer: Buffer;
    try {
      buffer = await readFile(full);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        preservedTracked.push({ rel_path: relPath, sha256: trackedSha });
        continue;
      }
      throw wrapFsError('read', full, err);
    }
    if (buffer.length > ARTIFACT_MAX_FILE_BYTES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_file_too_large',
        message: `file '${relPath}' (${buffer.length} bytes) exceeds maximum size of ${ARTIFACT_MAX_FILE_BYTES} bytes`,
        retriable: false,
      });
    }
    totalBytes += buffer.length;
    if (totalBytes > ARTIFACT_MAX_TOTAL_BYTES) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_too_large',
        message: `directory exceeds maximum total size of ${ARTIFACT_MAX_TOTAL_BYTES} bytes`,
        retriable: false,
      });
    }
    collected.push({ relPath, buffer, sha256: sha256Hex(buffer) });
  }

  // 2. Walk untracked entries only; dotfiles/dotdirs and symlinks are skipped
  //    for untracked paths so local secrets and link targets are never uploaded.
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      throw wrapFsError('list directory', dir, err);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = relative(rootPath, full).split(sep).join('/');
      if (trackedSet.has(rel)) continue;
      if (entry.isSymbolicLink()) {
        skippedSymlinks.push(rel);
        continue;
      }
      if (entry.name.startsWith('.')) {
        if (!(entry.isDirectory() && trackedDirPrefixes.has(rel))) {
          skippedDotfiles.push(rel);
        }
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        if (collected.length + preservedTracked.length >= ARTIFACT_MAX_FILES) {
          throw new CliError({
            code: 'validation_error',
            subkind: 'artifact_too_many_files',
            message: `directory exceeds maximum of ${ARTIFACT_MAX_FILES} files`,
            retriable: false,
          });
        }
        let fst;
        try {
          fst = await stat(full);
        } catch (err) {
          throw wrapFsError('stat', full, err);
        }
        if (fst.size > ARTIFACT_MAX_FILE_BYTES) {
          throw new CliError({
            code: 'validation_error',
            subkind: 'artifact_file_too_large',
            message: `file '${rel}' (${fst.size} bytes) exceeds maximum size of ${ARTIFACT_MAX_FILE_BYTES} bytes`,
            retriable: false,
          });
        }
        if (totalBytes + fst.size > ARTIFACT_MAX_TOTAL_BYTES) {
          throw new CliError({
            code: 'validation_error',
            subkind: 'artifact_too_large',
            message: `directory exceeds maximum total size of ${ARTIFACT_MAX_TOTAL_BYTES} bytes`,
            retriable: false,
          });
        }
        let buffer: Buffer;
        try {
          buffer = await readFile(full);
        } catch (err) {
          throw wrapFsError('read', full, err);
        }
        if (buffer.length > ARTIFACT_MAX_FILE_BYTES) {
          throw new CliError({
            code: 'validation_error',
            subkind: 'artifact_file_too_large',
            message: `file '${rel}' (${buffer.length} bytes) exceeds maximum size of ${ARTIFACT_MAX_FILE_BYTES} bytes`,
            retriable: false,
          });
        }
        totalBytes += buffer.length;
        if (totalBytes > ARTIFACT_MAX_TOTAL_BYTES) {
          throw new CliError({
            code: 'validation_error',
            subkind: 'artifact_too_large',
            message: `directory exceeds maximum total size of ${ARTIFACT_MAX_TOTAL_BYTES} bytes`,
            retriable: false,
          });
        }
        collected.push({ relPath: rel, buffer, sha256: sha256Hex(buffer) });
      }
    }
  }
  await walk(rootPath);

  if (collected.length + preservedTracked.length === 0) {
    throw new CliError({
      code: 'validation_error',
      message: `directory contains no publishable files: ${rootPath}`,
      retriable: false,
    });
  }

  collected.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files: collected, preservedTracked, deletedTracked, skippedSymlinks, skippedDotfiles };
}

async function writeRawLocalMeta(dir: string, meta: LocalArtifactMeta): Promise<void> {
  const metaPath = join(dir, ARTIFACT_META_FILENAME);
  try {
    await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  } catch (err) {
    throw wrapFsError('write', metaPath, err);
  }
}

async function writeLocalMeta(
  dir: string,
  detail: ArtifactDetailDto,
  target?: string,
): Promise<void> {
  const filesMap: Record<string, string> = {};
  for (const f of detail.files) {
    filesMap[f.rel_path] = f.sha256;
  }
  const meta: LocalArtifactMeta = {
    artifact_id: detail.id,
    artifact_number: detail.artifact_number,
    home_conversation_id: detail.home_conversation_id,
    ...(target ? { target } : {}),
    // Record the version of the files actually on disk (`files_version`),
    // not `current_version` (which differs after `pull --version <older>`).
    version: detail.files_version,
    files: filesMap,
  };
  await writeRawLocalMeta(dir, meta);
}

function metaMatchesTarget(meta: LocalArtifactMeta, target: string): boolean {
  if (meta.target && meta.target === target) return true;
  if (meta.home_conversation_id && target === `#conv:${meta.home_conversation_id}`) return true;
  return false;
}

const pushCommand: Command = {
  verb: 'push',
  summary: 'Create a new artifact or push a new version from a local file or directory.',
  help: `silverhand artifact push (--path <path> | <path>)
                         [--target <address>] [--artifact <ref>]
                         [--title <title>] [--entry <rel_path>]
                         [--note <note>] [--base-version <n>]
                         [--delete <rel_path> ...]

Publishes a local file (e.g. .md, .html, .pdf) or multi-file directory as a
versioned Artifact. Directory pushes (including without .silverhand-artifact.json)
replace the full manifest: files absent from the local directory are deleted.
Pushing a single file onto a multi-file bundle is refused — pull the bundle
directory first. Untracked dotfiles and symlinks are skipped (tracked dotfiles
from .silverhand-artifact.json are preserved; skipped entries are reported in
\`skipped_dotfiles\` and \`skipped_symlinks\`). When pushing a directory pulled
earlier (containing .silverhand-artifact.json), artifact identity and
base_version are detected automatically and unchanged files reuse existing blobs
by sha256.

Flags:
  --path          Required. Local file or directory path; may also be given as
                  the positional operand.
  --target        Conversation address when creating a new artifact or resolving
                  #artifact:<n>, e.g. \`#conv:<conversation_id>\`,
                  \`dm:@<handle>\`, or \`#<workspace>/<title>\`.
  --artifact      Existing artifact to update (\`#artifact:<n>\`, \`#<n>\`, number, or id).
  --title         Optional display title (defaults to entry filename on create).
  --entry         Optional relative entry file path (defaults to index.html or sole file).
  --note          Optional version note describing what changed.
  --base-version  Required when updating without local .silverhand-artifact.json;
                  pass the version your edit started from (\`silverhand artifact read\`
                  shows \`current_version\`).
  --delete        Optional relative file path(s) intentionally removed (repeatable).

Errors:
  artifact_base_required   Updating without local metadata requires \`--base-version <n>\`:
                           pass the version this edit started from (\`silverhand artifact read\`
                           shows \`current_version\`).
  artifact_stale           Unread review comments exist; run \`silverhand artifact comments\`
                           before pushing again.
  artifact_conflict        Version has advanced since \`--base-version\`; move local edits aside
                           or pull into a clean directory (\`silverhand artifact pull\`), then
                           reapply before pushing again.
  artifact_settled         Artifact is locked; reopen with \`silverhand artifact settle --status working\`.
  artifact_blob_missing    Local .silverhand-artifact.json references a blob missing on the server;
                           run \`silverhand artifact pull\` to refresh local metadata before pushing.
  artifact_sync_failed     Server version was created, but local directory sync failed or was blocked
                           by untracked files, symlinks, or local edits. Do not retry the push; it
                           would create another version. Move blocking files aside and run the
                           \`silverhand artifact pull\` command shown in the error.
  artifact_too_many_files  Exceeds ${ARTIFACT_MAX_FILES} files per artifact; trim files before pushing.
  artifact_file_too_large  Single file exceeds ${ARTIFACT_MAX_FILE_BYTES} bytes; reduce file size.
  artifact_too_large       Total bundle size exceeds ${ARTIFACT_MAX_TOTAL_BYTES} bytes; reduce bundle size.
  slot_out_of_scope        Pass \`--target <home>\` for cross-conversation access or run from the home conversation.
  validation_error         Directory .silverhand-artifact.json tracks an artifact in a different
                           conversation than \`--target\`; pass \`--artifact <id>\` to update it or
                           remove .silverhand-artifact.json to create a new artifact in \`--target\`.

stdout: ArtifactDetailDto JSON (with optional \`skipped_symlinks\` / \`skipped_dotfiles\` arrays and \`local_sync: "skipped"\` when directory metadata belongs to a different artifact).`,
  flags: [
    'path',
    'target',
    'artifact',
    'title',
    'entry',
    'note',
    'base-version',
    'delete',
  ] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawPath = operandOrFlag(args, 'push', 'path');
    if (!rawPath) {
      throw new CliError({
        code: 'validation_error',
        message: '--path is required',
        retriable: false,
      });
    }
    const absPath = resolve(rawPath);
    let rootStat;
    try {
      rootStat = await stat(absPath);
    } catch (err) {
      throw wrapFsError('read', absPath, err);
    }
    const isDirectory = rootStat.isDirectory();
    if (!isDirectory && !rootStat.isFile()) {
      throw new CliError({
        code: 'validation_error',
        message: `path must be a file or directory: ${absPath}`,
        retriable: false,
      });
    }

    const target = flagString(args, 'target');
    const artifactFlag = flagString(args, 'artifact');
    const title = flagString(args, 'title');
    const entryPath = flagString(args, 'entry');
    const note = flagString(args, 'note');
    const explicitBaseVersion = parsePositiveIntFlag(
      flagString(args, 'base-version'),
      'base-version',
    );
    const explicitDeleted = flagStringArray(args, 'delete') ?? [];

    const localMeta = isDirectory ? await readLocalMeta(absPath) : null;
    const ref = artifactFlag ? parseArtifactRef(artifactFlag) : null;
    if (localMeta && !ref && target && !metaMatchesTarget(localMeta, target)) {
      throw new CliError({
        code: 'validation_error',
        message:
          `directory already tracks #artifact:${localMeta.artifact_number} (${localMeta.artifact_id}); ` +
          `pass --artifact '${localMeta.artifact_id}' to update it, or remove ${ARTIFACT_META_FILENAME} ` +
          `to create a new artifact in '${target}'.`,
        retriable: false,
      });
    }
    const effectiveMeta = localMeta && metaMatchesArtifactRef(localMeta, ref) ? localMeta : null;
    const ownsDirectoryMeta = !localMeta || effectiveMeta !== null;

    // When `--artifact '#artifact:N'` matches the local checkout's meta, use
    // `effectiveMeta.artifact_id` directly so global sessions without `--target`
    // do not fail with `target_required`.
    const artifactId = effectiveMeta ? effectiveMeta.artifact_id : ref?.id;
    const artifactNumber = effectiveMeta ? undefined : ref?.artifactNumber;

    const baseVersion = explicitBaseVersion ?? effectiveMeta?.version;
    if ((artifactId !== undefined || artifactNumber !== undefined) && baseVersion === undefined) {
      throw new CliError({
        code: 'validation_error',
        subkind: 'artifact_base_required',
        message:
          'pass `--base-version <n>`: the version this edit started from (`silverhand artifact read` shows `current_version`).',
        retriable: false,
      });
    }

    const { files, preservedTracked, deletedTracked, skippedSymlinks, skippedDotfiles } =
      await collectFiles(absPath, isDirectory, rootStat.size, effectiveMeta);

    const knownShas = new Set<string>(
      effectiveMeta?.files ? Object.values(effectiveMeta.files) : [],
    );

    const deletedSet = new Set<string>(explicitDeleted.map((p) => p.trim()).filter(Boolean));
    for (const prevPath of deletedTracked) {
      deletedSet.add(prevPath);
    }
    const deletedPaths = [...deletedSet];

    const reusedManifest: { rel_path: string; sha256: string }[] = [...preservedTracked];
    const uploadFiles: { relPath: string; buffer: Buffer }[] = [];
    for (const f of files) {
      if (effectiveMeta && knownShas.has(f.sha256)) {
        reusedManifest.push({ rel_path: f.relPath, sha256: f.sha256 });
      } else {
        uploadFiles.push({ relPath: f.relPath, buffer: f.buffer });
      }
    }

    const detail = await client.pushArtifact({
      target,
      artifactId,
      artifactNumber,
      baseVersion,
      title,
      entryPath,
      note,
      singleFile: !isDirectory,
      reusedManifest,
      deletedPaths,
      files: uploadFiles,
    });

    if (isDirectory && ownsDirectoryMeta) {
      const merged = detail.merged_files ?? [];
      const finalFilePaths = new Set(detail.files.map((f) => f.rel_path));
      const writePaths = merged.filter((p) => finalFilePaths.has(p));
      const deletePaths = merged.filter((p) => !finalFilePaths.has(p));
      const trackedFiles: Record<string, string> = { ...(effectiveMeta?.files ?? {}) };
      for (const f of files) {
        trackedFiles[f.relPath] = f.sha256;
      }
      const resyncTarget = target ? ` --target '${target}'` : '';
      try {
        await applySyncPlan({
          client,
          detail,
          target,
          rootDir: absPath,
          writePaths,
          deletePaths,
          trackedFiles,
        });
      } catch (err) {
        // Record uploaded/deleted paths at the pre-sync version so a subsequent
        // `pull` does not mistake already-pushed edits for unpushed local changes.
        const mergedSet = new Set(merged);
        const partialFiles: Record<string, string> = { ...(effectiveMeta?.files ?? {}) };
        for (const del of deletedPaths) {
          if (!mergedSet.has(del)) {
            delete partialFiles[del];
          }
        }
        for (const f of files) {
          if (!mergedSet.has(f.relPath)) {
            partialFiles[f.relPath] = f.sha256;
          }
        }
        try {
          await writeRawLocalMeta(absPath, {
            artifact_id: detail.id,
            artifact_number: detail.artifact_number,
            home_conversation_id: detail.home_conversation_id,
            ...(target
              ? { target }
              : effectiveMeta?.target
                ? { target: effectiveMeta.target }
                : {}),
            version: effectiveMeta?.version ?? baseVersion ?? detail.files_version,
            files: partialFiles,
          });
        } catch {
          // Preserve the original sync failure error even if meta write fails.
        }
        if (err instanceof SyncConflictError) {
          const parts: string[] = [];
          if (err.dirtyEdits.length > 0) {
            parts.push(`local edits to ${err.dirtyEdits.join(', ')} would be overwritten`);
          }
          if (err.blocking.length > 0) {
            parts.push(`local files block sync: ${err.blocking.join(', ')}`);
          }
          const suffix =
            err.dirtyEdits.length > 0
              ? `Move them aside, then run \`silverhand artifact pull ${detail.id} --dir '${absPath}'${resyncTarget}\` and reapply.`
              : `Move them aside, then run \`silverhand artifact pull ${detail.id} --dir '${absPath}'${resyncTarget}\` to resync.`;
          throw new CliError({
            code: 'conflict',
            subkind: 'artifact_sync_failed',
            message: `pushed as v${detail.files_version}; ${parts.join('; ')}. ${suffix}`,
            retriable: false,
            details: {
              artifact_id: detail.id,
              artifact_number: detail.artifact_number,
              pushed_version: detail.files_version,
              conflicts: [...err.dirtyEdits, ...err.blocking],
            },
          });
        }
        const mapped = err instanceof CliError ? err : wrapFsError('sync', absPath, err);
        throw new CliError({
          code: 'conflict',
          subkind: 'artifact_sync_failed',
          message:
            `pushed as v${detail.files_version}; local sync failed (${mapped.message}): ` +
            `run \`silverhand artifact pull ${detail.id} --dir '${absPath}'${resyncTarget}\` to resync.`,
          retriable: false,
          details: {
            artifact_id: detail.id,
            artifact_number: detail.artifact_number,
            pushed_version: detail.files_version,
          },
        });
      }
    }
    const localSyncSkipped = isDirectory && !ownsDirectoryMeta;
    return {
      ...detail,
      ...(localSyncSkipped ? { local_sync: 'skipped' as const } : {}),
      ...(skippedSymlinks.length > 0 ? { skipped_symlinks: skippedSymlinks } : {}),
      ...(skippedDotfiles.length > 0 ? { skipped_dotfiles: skippedDotfiles } : {}),
    };
  },
};

const pullCommand: Command = {
  verb: 'pull',
  summary:
    'Download an artifact version into a local directory with metadata for incremental push.',
  help: `silverhand artifact pull (--artifact <ref> | <ref>) --dir <dir>
                         [--version <n>] [--target <address>]

Downloads all files of an artifact version into --dir and writes
.silverhand-artifact.json so subsequent \`silverhand artifact push <dir>\`
updates the same artifact incrementally.

Flags:
  --artifact   Required. Artifact reference (\`#artifact:<n>\`, \`#<n>\`, number, or id);
               may also be given as the positional operand.
  --dir        Required. Destination local directory.
  --version    Optional version number (defaults to current_version).
  --target     Optional conversation address when resolving \`#artifact:<n>\`,
               e.g. \`#conv:<conversation_id>\`, \`dm:@<handle>\`, or
               \`#<workspace>/<title>\`.

Errors:
  not_found             Artifact or version not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope     Pass \`--target <home>\` for cross-conversation access or run from the home conversation.
  artifact_sync_failed  Local edits, untracked files, symlinks, or another artifact's metadata block
                        writing into \`--dir\`; move blocking files aside or pull into a clean directory,
                        then reapply local edits.

stdout: Pull summary JSON with local directory and written files.`,
  flags: ['artifact', 'dir', 'version', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'pull', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const dirFlag = flagString(args, 'dir');
    if (!dirFlag) {
      throw new CliError({
        code: 'validation_error',
        message: '--dir is required',
        retriable: false,
      });
    }
    const version = parsePositiveIntFlag(flagString(args, 'version'), 'version');
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);

    const detail = await client.readArtifact({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      version,
    });

    const outDir = resolve(dirFlag);
    const existingMeta = await readLocalMeta(outDir);
    if (existingMeta && existingMeta.artifact_id !== detail.id) {
      throw new CliError({
        code: 'conflict',
        subkind: 'artifact_sync_failed',
        message:
          `directory ${outDir} is already tracked by artifact ${existingMeta.artifact_id} ` +
          `(#artifact:${existingMeta.artifact_number}); pull ${detail.id} into a clean --dir.`,
        retriable: false,
        details: {
          existing_artifact_id: existingMeta.artifact_id,
          requested_artifact_id: detail.id,
        },
      });
    }
    const trackedFiles = existingMeta?.files ?? {};
    const finalFilePaths = new Set(detail.files.map((f) => f.rel_path));
    const writePaths = detail.files.map((f) => f.rel_path);
    const deletePaths = Object.keys(trackedFiles).filter((p) => !finalFilePaths.has(p));

    let written: string[];
    try {
      written = await applySyncPlan({
        client,
        detail,
        target,
        rootDir: outDir,
        writePaths,
        deletePaths,
        trackedFiles,
      });
    } catch (err) {
      if (err instanceof SyncConflictError) {
        let message: string;
        if (err.dirtyEdits.length > 0 && err.blocking.length > 0) {
          message =
            `Local edits to ${err.dirtyEdits.join(', ')} would be overwritten; ` +
            `local files block pull: ${err.blocking.join(', ')}. ` +
            `Move them aside or pull into a clean directory, then reapply.`;
        } else if (err.dirtyEdits.length > 0) {
          message =
            `Local edits to ${err.dirtyEdits.join(', ')} would be overwritten. ` +
            `Move them aside or pull into a clean directory, then reapply.`;
        } else {
          message = `local files block pull: ${err.blocking.join(', ')}. Move them aside or pull into a clean --dir.`;
        }
        throw new CliError({
          code: 'conflict',
          subkind: 'artifact_sync_failed',
          message,
          retriable: false,
          details: { conflicts: [...err.dirtyEdits, ...err.blocking] },
        });
      }
      throw err;
    }

    return {
      artifact_id: detail.id,
      artifact_number: detail.artifact_number,
      version: detail.files_version,
      dir: outDir,
      files: written,
    };
  },
};

const listCommand: Command = {
  verb: 'list',
  summary: 'List artifacts in a conversation.',
  help: `silverhand artifact list [--target <address>] [--status working|settled]

Lists artifacts belonging to the addressed conversation.

Flags:
  --target   Conversation address, e.g. \`#conv:<conversation_id>\`,
             \`dm:@<handle>\`, or \`#<workspace>/<title>\`.
  --status   Optional filter: \`working\` or \`settled\`.

Errors:
  target_unresolved  Conversation address not found or inaccessible; verify \`--target\` via \`silverhand channel list\`.
  slot_out_of_scope  Pass \`--target <address>\` or run from the target conversation.

stdout: ArtifactListResponse JSON.`,
  flags: ['target', 'status'] as const,
  async run({ client, args }) {
    const target = flagString(args, 'target');
    const status = parseStatusFlag(flagString(args, 'status'));
    return client.listArtifacts({ target, status });
  },
};

const readCommand: Command = {
  verb: 'read',
  summary: 'Inspect artifact metadata, version history, and file manifest.',
  help: `silverhand artifact read (--artifact <ref> | <ref>)
                         [--version <n>] [--target <address>]

Returns metadata, version history, and file manifest for an artifact.

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --version   Optional version whose file manifest should be returned.
  --target    Optional conversation address when resolving \`#artifact:<n>\`,
              e.g. \`#conv:<conversation_id>\`, \`dm:@<handle>\`, or
              \`#<workspace>/<title>\`.

Errors:
  not_found          Artifact or version not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactDetailDto JSON.`,
  flags: ['artifact', 'version', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'read', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const version = parsePositiveIntFlag(flagString(args, 'version'), 'version');
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.readArtifact({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      version,
    });
  },
};

const settleCommand: Command = {
  verb: 'settle',
  summary: 'Mark an artifact as settled (finalized) or reopen it as working.',
  help: `silverhand artifact settle (--artifact <ref> | <ref>)
                           [--status settled|working] [--target <address>]

Toggles an artifact between \`settled\` (locked against accidental pushes) and
\`working\`. Defaults to \`settled\`.

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --status    Optional target status: \`settled\` (default) or \`working\`.
  --target    Optional conversation address when resolving \`#artifact:<n>\`,
              e.g. \`#conv:<conversation_id>\`, \`dm:@<handle>\`, or
              \`#<workspace>/<title>\`.

Errors:
  not_found          Artifact not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactDetailDto JSON.`,
  flags: ['artifact', 'status', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'settle', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const status = parseStatusFlag(flagString(args, 'status')) ?? 'settled';
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.settleArtifact({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      status,
    });
  },
};

function parseCommentStatusFilter(
  raw: string | undefined,
): ArtifactCommentStatus | 'all' | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed !== 'open' && trimmed !== 'resolved' && trimmed !== 'all') {
    throw new CliError({
      code: 'validation_error',
      message: '--status must be "open", "resolved", or "all"',
      retriable: false,
    });
  }
  return trimmed;
}

const commentsCommand: Command = {
  verb: 'comments',
  summary: 'List review comments on an artifact and advance your read cursor.',
  help: `silverhand artifact comments (--artifact <ref> | <ref>)
                             [--status open|resolved|all] [--target <address>]

Lists published review comments for an artifact and marks comments up to the
latest sequence as read (clearing any freshness hold before your next push).

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --status    Optional filter: \`open\`, \`resolved\`, or \`all\` (default: all).
  --target    Optional conversation address when resolving \`#artifact:<n>\`,
              e.g. \`#conv:<conversation_id>\`, \`dm:@<handle>\`, or
              \`#<workspace>/<title>\`.

Errors:
  not_found          Artifact not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactCommentsPageDto JSON.`,
  flags: ['artifact', 'status', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'comments', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const status = parseCommentStatusFilter(flagString(args, 'status'));
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    const allComments: ArtifactCommentsPageDto['comments'] = [];
    let afterSeq: number | undefined;
    let lastPage: ArtifactCommentsPageDto;
    while (true) {
      const page = await client.listArtifactComments({
        id: ref.id,
        artifactNumber: ref.artifactNumber,
        target,
        status,
        afterSeq,
      });
      allComments.push(...page.comments);
      lastPage = page;
      if (
        !page.has_more ||
        page.next_after_seq == null ||
        (afterSeq !== undefined && page.next_after_seq <= afterSeq)
      ) {
        break;
      }
      afterSeq = page.next_after_seq;
    }
    return {
      ...lastPage,
      comments: allComments,
      has_more: false,
      next_after_seq: null,
    };
  },
};

const commentCommand: Command = {
  verb: 'comment',
  summary: 'Post a comment or reply on an artifact (body read from STDIN).',
  help: `silverhand artifact comment (--artifact <ref> | <ref>)
                            [--reply-to <comment_id>] [--resolve <comment_id> ...]
                            [--version <n>] [--attachment-id <id> ...]
                            [--target <address>]

Reads the comment body from STDIN and posts a comment (or thread reply when
\`--reply-to\` is given) on the artifact. Pass \`--resolve <comment_id>\` (repeatable)
to resolve one or more comments atomically in the same request.

  printf "%s" "Fixed in v2" | silverhand artifact comment #artifact:1 --reply-to cmt_1 --resolve cmt_1
  printf "%s" "Updated to v2" | silverhand artifact comment #artifact:1 --resolve cmt_1 --resolve cmt_2

Flags:
  --artifact       Required. Artifact reference (\`#artifact:<n>\`, number, or id);
                   may also be given as the positional operand.
  --reply-to       Optional parent comment id to reply in its thread.
  --resolve        Optional comment id(s) to mark resolved atomically (repeatable).
  --version        Optional artifact version this comment targets (defaults to latest).
  --attachment-id  Optional attachment id(s) to reference (repeatable);
                   attachments must belong to the artifact's home conversation.
  --target         Optional conversation address when resolving \`#artifact:<n>\`.

Errors:
  not_found          Artifact or comment id not found; verify via \`silverhand artifact comments\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactCommentDto JSON (with optional \`resolved_comments\` when \`--resolve\` is used).`,
  flags: ['artifact', 'reply-to', 'resolve', 'version', 'attachment-id', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'comment', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const rawBuf = await readAllStdin(ARTIFACT_COMMENT_MAX_BYTES);
    const body = decodeStdinUtf8(rawBuf, 'comment body').trimEnd();
    if (!body.trim()) {
      throw new CliError({
        code: 'validation_error',
        message: 'comment body from STDIN must not be empty',
        retriable: false,
      });
    }
    const parentCommentId = flagString(args, 'reply-to');
    const resolveCommentIds = flagStringArray(args, 'resolve');
    const version = parsePositiveIntFlag(flagString(args, 'version'), 'version');
    const attachmentIds = flagStringArray(args, 'attachment-id');
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.createArtifactComment({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      body,
      version,
      parentCommentId,
      attachmentIds,
      resolveCommentIds,
    });
  },
};

const resolveCommand: Command = {
  verb: 'resolve',
  summary: 'Mark one or more artifact comment threads as resolved or reopen them.',
  help: `silverhand artifact resolve (--artifact <ref> | <ref>)
                            --comment <comment_id> [--comment <comment_id> ...]
                            [--reopen] [--target <address>]

Marks one or more root comment threads as \`resolved\` (or reopens them with \`--reopen\`).

  silverhand artifact resolve #artifact:1 --comment cmt_1 --comment cmt_2

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --comment   Required (repeatable). Comment id(s) to resolve or reopen.
  --reopen    Reopen resolved comment thread(s) instead of resolving them.
  --target    Optional conversation address when resolving \`#artifact:<n>\`.

Errors:
  not_found          Artifact or comment id not found; check ids via \`silverhand artifact comments\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactCommentDto JSON (single) or \`{ comments: ArtifactCommentDto[] }\` (batch).`,
  flags: ['artifact', 'comment', 'target'] as const,
  booleanFlags: ['reopen'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'resolve', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const commentIds = (flagStringArray(args, 'comment') ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    if (commentIds.length === 0) {
      throw new CliError({
        code: 'validation_error',
        message: '--comment is required',
        retriable: false,
      });
    }
    const reopen = flagBool(args, 'reopen') ?? false;
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.resolveArtifactComment({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      commentIds,
      status: reopen ? 'open' : 'resolved',
    });
  },
};

const followCommand: Command = {
  verb: 'follow',
  summary: 'Follow an artifact for out-of-channel review notifications.',
  help: `silverhand artifact follow (--artifact <ref> | <ref>) [--target <address>]

Subscribes to out-of-channel review notifications for an artifact.

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --target    Optional conversation address when resolving \`#artifact:<n>\`.

Errors:
  not_found          Artifact not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactFollowResponse JSON.`,
  flags: ['artifact', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'follow', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.followArtifact({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
    });
  },
};

const unfollowCommand: Command = {
  verb: 'unfollow',
  summary: 'Stop following an artifact for review notifications.',
  help: `silverhand artifact unfollow (--artifact <ref> | <ref>) [--target <address>]

Unsubscribes from out-of-channel review notifications for an artifact.
Direct @mentions in comments still wake you.

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --target    Optional conversation address when resolving \`#artifact:<n>\`.

Errors:
  not_found          Artifact not found; run \`silverhand artifact list\` or pass \`--target\`.
  slot_out_of_scope  Pass \`--target <home>\` for cross-conversation access or run from the home conversation.

stdout: ArtifactFollowResponse JSON.`,
  flags: ['artifact', 'target'] as const,
  allowPositional: true,
  async run({ client, args }) {
    const rawRef = operandOrFlag(args, 'unfollow', 'artifact');
    if (!rawRef) {
      throw new CliError({
        code: 'validation_error',
        message: '--artifact is required',
        retriable: false,
      });
    }
    const target = flagString(args, 'target');
    const ref = parseArtifactRef(rawRef);
    return client.unfollowArtifact({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
    });
  },
};

export const artifactCommands: readonly Command[] = [
  pushCommand,
  pullCommand,
  listCommand,
  readCommand,
  settleCommand,
  commentsCommand,
  commentCommand,
  resolveCommand,
  followCommand,
  unfollowCommand,
];
