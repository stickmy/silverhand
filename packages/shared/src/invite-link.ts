import { classifyServerUrl } from './server-url.js';

const INVITE_CODE_RE = /^[A-Za-z0-9_-]{8,128}$/;

export interface ParsedInviteLink {
  /** Normalized server origin (e.g. `https://chat.example.com`) or `null` for raw invite codes. */
  serverUrl: string | null;
  code: string;
}

export type ParsedSilverhandDeepLink = {
  kind: 'invite';
  serverUrl: string | null;
  code: string;
};

/**
 * Validate raw opaque invite code syntax (URL-safe base64 / token alphabet).
 */
export function isValidInviteCode(raw: string): boolean {
  return INVITE_CODE_RE.test(raw.trim());
}

/**
 * Normalize an origin string by stripping trailing slashes.
 */
function normalizeOrigin(serverUrl: string): string {
  const parsed = new URL(serverUrl);
  return parsed.origin;
}

/**
 * Build the shareable HTTPS landing URL: `https://<server>/invite/<code>`.
 */
export function buildInviteUrl(serverUrl: string, code: string): string {
  return `${normalizeOrigin(serverUrl)}/invite/${encodeURIComponent(code)}`;
}

/**
 * Build the native OS deep link URI: `silverhand://invite?server=<encoded>&code=<code>`.
 */
export function buildInviteDeepLink(serverUrl: string, code: string): string {
  const origin = normalizeOrigin(serverUrl);
  return `silverhand://invite?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(code)}`;
}

/**
 * Parse a `silverhand://...` OS deep link URI.
 * Currently handles `silverhand://invite?server=<origin>&code=<code>`.
 */
export function parseSilverhandDeepLink(
  raw: string,
  opts?: { allowInsecureRemote?: boolean },
): ParsedSilverhandDeepLink | null {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('silverhand://')) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'silverhand:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'invite') return null;

  const rawCode = (url.searchParams.get('code') ?? url.pathname.replace(/^\/+/, '')).trim();
  if (!isValidInviteCode(rawCode)) return null;

  const rawServer = url.searchParams.get('server')?.trim() ?? '';
  if (!rawServer) {
    return { kind: 'invite', serverUrl: null, code: rawCode };
  }
  const classified = classifyServerUrl(rawServer, {
    allowInsecureRemote: opts?.allowInsecureRemote ?? false,
  });
  if (!classified.ok) return null;
  return {
    kind: 'invite',
    serverUrl: classified.url.origin,
    code: rawCode,
  };
}

/**
 * Parse any user-pasted invite input:
 *   1. `https://<server>/invite/<code>` (or `http://...` when allowed)
 *   2. `silverhand://invite?server=<server>&code=<code>`
 *   3. raw invite code (uses current server)
 */
export function parseInviteInput(
  raw: string,
  opts?: { allowInsecureRemote?: boolean },
): ParsedInviteLink | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.toLowerCase().startsWith('silverhand://')) {
    const deep = parseSilverhandDeepLink(trimmed, opts);
    return deep ? { serverUrl: deep.serverUrl, code: deep.code } : null;
  }

  if (isValidInviteCode(trimmed)) {
    return { serverUrl: null, code: trimmed };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    const match = url.pathname.match(/^\/invite\/([^/]+)\/?$/);
    if (!match?.[1]) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
    if (!isValidInviteCode(decoded)) return null;
    const classified = classifyServerUrl(url.origin, {
      allowInsecureRemote: opts?.allowInsecureRemote ?? false,
    });
    if (!classified.ok) return null;
    return { serverUrl: classified.url.origin, code: decoded };
  }

  return null;
}
