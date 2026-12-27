/**
 * `silverhand artifact` — push, pull, list, read, settle (#task:3383).
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ArtifactCommentStatus, ArtifactDetailDto, ArtifactStatus } from '@silverhand/shared';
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
  version: number;
  files?: Record<string, string>;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function parseArtifactRef(raw: string): { id?: string; artifactNumber?: number } {
  const trimmed = raw.trim();
  const hashMatch = /^#artifact:([1-9]\d*)$/i.exec(trimmed);
  if (hashMatch) {
    return { artifactNumber: Number(hashMatch[1]) };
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

async function collectFiles(rootPath: string): Promise<{
  isDirectory: boolean;
  files: { relPath: string; buffer: Buffer; sha256: string }[];
  localMeta: LocalArtifactMeta | null;
}> {
  let st;
  try {
    st = await stat(rootPath);
  } catch (err) {
    throw new CliError({
      code: 'not_found',
      message: `cannot read ${rootPath}: ${err instanceof Error ? err.message : String(err)}`,
      retriable: false,
    });
  }

  if (st.isFile()) {
    const buffer = await readFile(rootPath);
    return {
      isDirectory: false,
      files: [{ relPath: basename(rootPath), buffer, sha256: sha256Hex(buffer) }],
      localMeta: null,
    };
  }
  if (!st.isDirectory()) {
    throw new CliError({
      code: 'validation_error',
      message: `path must be a file or directory: ${rootPath}`,
      retriable: false,
    });
  }

  let localMeta: LocalArtifactMeta | null = null;
  try {
    const rawMeta = await readFile(join(rootPath, ARTIFACT_META_FILENAME), 'utf8');
    const parsed = JSON.parse(rawMeta) as Partial<LocalArtifactMeta>;
    if (typeof parsed.artifact_id === 'string' && typeof parsed.version === 'number') {
      localMeta = {
        artifact_id: parsed.artifact_id,
        artifact_number: typeof parsed.artifact_number === 'number' ? parsed.artifact_number : 0,
        version: parsed.version,
        files: parsed.files,
      };
    }
  } catch {
    // No local metadata file yet.
  }

  const collected: { relPath: string; buffer: Buffer; sha256: string }[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const rel = relative(rootPath, full).split(sep).join('/');
        const buffer = await readFile(full);
        collected.push({ relPath: rel, buffer, sha256: sha256Hex(buffer) });
      }
    }
  }
  await walk(rootPath);

  if (collected.length === 0) {
    throw new CliError({
      code: 'validation_error',
      message: `directory contains no publishable files: ${rootPath}`,
      retriable: false,
    });
  }

  return { isDirectory: true, files: collected, localMeta };
}

async function writeLocalMeta(dir: string, detail: ArtifactDetailDto): Promise<void> {
  const filesMap: Record<string, string> = {};
  for (const f of detail.files) {
    filesMap[f.rel_path] = f.sha256;
  }
  const meta: LocalArtifactMeta = {
    artifact_id: detail.id,
    artifact_number: detail.artifact_number,
    version: detail.current_version,
    files: filesMap,
  };
  await writeFile(join(dir, ARTIFACT_META_FILENAME), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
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
versioned Artifact. When pushing a directory pulled earlier (containing
.silverhand-artifact.json), artifact identity and base_version are detected
automatically and unchanged files reuse existing blobs by sha256.

Flags:
  --path          Required. Local file or directory path; may also be given as
                  the positional operand.
  --target        Conversation address when creating a new artifact or resolving
                  #artifact:<n>, e.g. \`#conv:<conversation_id>\`,
                  \`dm:@<handle>\`, or \`#<workspace>/<title>\`.
  --artifact      Existing artifact to update (\`#artifact:<n>\`, number, or id).
  --title         Optional display title (defaults to entry filename on create).
  --entry         Optional relative entry file path (defaults to index.html or sole file).
  --note          Optional version note describing what changed.
  --base-version  Optional optimistic-concurrency version check when updating.
  --delete        Optional relative file path(s) intentionally removed (repeatable).

stdout: ArtifactDetailDto JSON.`,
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
    const absPath = isAbsolute(rawPath) ? rawPath : resolve(rawPath);
    const { isDirectory, files, localMeta } = await collectFiles(absPath);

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

    let artifactId: string | undefined;
    let artifactNumber: number | undefined;
    if (artifactFlag) {
      const ref = parseArtifactRef(artifactFlag);
      artifactId = ref.id;
      artifactNumber = ref.artifactNumber;
    } else if (localMeta) {
      artifactId = localMeta.artifact_id;
    }

    const baseVersion =
      explicitBaseVersion ?? (artifactId && localMeta ? localMeta.version : undefined);
    const knownShas = new Set<string>(
      artifactId && localMeta?.files ? Object.values(localMeta.files) : [],
    );

    const presentPaths = new Set(files.map((f) => f.relPath));
    const deletedSet = new Set<string>(explicitDeleted.map((p) => p.trim()).filter(Boolean));
    if (isDirectory && artifactId && localMeta?.files) {
      for (const prevPath of Object.keys(localMeta.files)) {
        if (!presentPaths.has(prevPath)) {
          deletedSet.add(prevPath);
        }
      }
    }
    const deletedPaths = [...deletedSet];

    const reusedManifest: { rel_path: string; sha256: string }[] = [];
    const uploadFiles: { relPath: string; buffer: Buffer }[] = [];
    for (const f of files) {
      if (artifactId && knownShas.has(f.sha256)) {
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
      reusedManifest,
      deletedPaths,
      files: uploadFiles,
    });

    if (isDirectory) {
      await writeLocalMeta(absPath, detail);
    }
    return detail;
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
  --artifact   Required. Artifact reference (\`#artifact:<n>\`, number, or id);
               may also be given as the positional operand.
  --dir        Required. Destination local directory.
  --version    Optional version number (defaults to current_version).
  --target     Optional conversation address when resolving \`#artifact:<n>\`,
               e.g. \`#conv:<conversation_id>\`, \`dm:@<handle>\`, or
               \`#<workspace>/<title>\`.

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

    const outDir = isAbsolute(dirFlag) ? dirFlag : resolve(dirFlag);
    await mkdir(outDir, { recursive: true });

    const written: string[] = [];
    for (const file of detail.files) {
      const dest = resolve(outDir, file.rel_path);
      if (dest !== outDir && !dest.startsWith(outDir + sep)) {
        throw new CliError({
          code: 'validation_error',
          message: `refusing unsafe artifact path: ${file.rel_path}`,
          retriable: false,
        });
      }
      const bytes = await client.downloadArtifactFile({
        artifactId: detail.id,
        version: detail.files_version,
        path: file.rel_path,
      });
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes);
      written.push(file.rel_path);
    }

    await writeLocalMeta(outDir, detail);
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
    return client.listArtifactComments({
      id: ref.id,
      artifactNumber: ref.artifactNumber,
      target,
      status,
    });
  },
};

const commentCommand: Command = {
  verb: 'comment',
  summary: 'Post a comment or reply on an artifact (body read from STDIN).',
  help: `silverhand artifact comment (--artifact <ref> | <ref>)
                            [--reply-to <comment_id>] [--version <n>]
                            [--attachment-id <id> ...] [--target <address>]

Reads the comment body from STDIN and posts a comment (or thread reply when
\`--reply-to\` is given) on the artifact.

  printf "%s" "Fixed in v2" | silverhand artifact comment #artifact:1 --reply-to cmt_123

Flags:
  --artifact       Required. Artifact reference (\`#artifact:<n>\`, number, or id);
                   may also be given as the positional operand.
  --reply-to       Optional parent comment id to reply in its thread.
  --version        Optional artifact version this comment targets (defaults to latest).
  --attachment-id  Optional attachment id(s) to reference (repeatable).
  --target         Optional conversation address when resolving \`#artifact:<n>\`.

stdout: ArtifactCommentDto JSON.`,
  flags: ['artifact', 'reply-to', 'version', 'attachment-id', 'target'] as const,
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
    const body = decodeStdinUtf8(rawBuf, 'comment body').trim();
    if (!body) {
      throw new CliError({
        code: 'validation_error',
        message: 'comment body from STDIN must not be empty',
        retriable: false,
      });
    }
    const parentCommentId = flagString(args, 'reply-to');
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
    });
  },
};

const resolveCommand: Command = {
  verb: 'resolve',
  summary: 'Mark an artifact comment thread as resolved or reopen it.',
  help: `silverhand artifact resolve (--artifact <ref> | <ref>)
                            --comment <comment_id> [--reopen]
                            [--target <address>]

Marks a root comment thread as \`resolved\` (or reopens it with \`--reopen\`).

Flags:
  --artifact  Required. Artifact reference (\`#artifact:<n>\`, number, or id);
              may also be given as the positional operand.
  --comment   Required. Comment id to resolve or reopen.
  --reopen    Reopen a resolved comment thread instead of resolving it.
  --target    Optional conversation address when resolving \`#artifact:<n>\`.

stdout: ArtifactCommentDto JSON.`,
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
    const commentId = flagString(args, 'comment');
    if (!commentId) {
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
      commentId,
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
