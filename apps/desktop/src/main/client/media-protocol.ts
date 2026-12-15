import { apiPaths } from "@silverhand/shared";

export const MEDIA_PROTOCOL_SCHEME = "silverhand-media";

const ALLOWED_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "content-disposition",
  "cache-control",
] as const;

export function buildAttachmentMediaUrl(attachmentId: string, revision?: string): string {
  const base = `${MEDIA_PROTOCOL_SCHEME}://attachment/${encodeURIComponent(attachmentId)}`;
  return revision ? `${base}?rev=${encodeURIComponent(revision)}` : base;
}

/**
 * Parse `silverhand-media://attachment/<id>` into the exact backend API path
 * `/api/attachments/<id>`. Any other host, multi-segment path, traversal, or
 * malformed encoding is rejected so this protocol can never act as a generic
 * authenticated proxy.
 */
export function parseAttachmentMediaUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MEDIA_PROTOCOL_SCHEME}:` || parsed.hostname !== "attachment") {
    return null;
  }
  const match = /^\/([^/]+)$/.exec(parsed.pathname);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  if (
    id.length === 0 ||
    id === "." ||
    id === ".." ||
    id.includes("/") ||
    id.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(id)
  ) {
    return null;
  }
  return apiPaths.attachment(id);
}

export interface MediaProtocolDeps {
  getSession: () => {
    token: string | null;
    switchingServer: boolean;
    backendUrl: string | null;
    isCurrent: () => boolean;
  };
  baseHeaders: () => Headers;
  backendFetch: (url: string, init: RequestInit) => Promise<Response>;
  onUnauthorized?: () => void;
}

/**
 * Stream an attachment directly from the active backend with Bearer auth and
 * forwarded `Range` / `If-Range` headers. Never buffers the body in main RAM
 * and never exposes the session token to the renderer.
 */
export async function handleAttachmentMediaRequest(
  request: Request,
  deps: MediaProtocolDeps,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const apiPath = parseAttachmentMediaUrl(request.url);
  if (!apiPath) {
    return new Response("Invalid media URL", { status: 400 });
  }
  const session = deps.getSession();
  if (!session.token || session.switchingServer || !session.backendUrl) {
    return new Response("Unauthorized", { status: 401 });
  }

  const headers = deps.baseHeaders();
  headers.set("Authorization", `Bearer ${session.token}`);
  const range = request.headers.get("range");
  if (range) headers.set("Range", range);
  const ifRange = request.headers.get("if-range");
  if (ifRange) headers.set("If-Range", ifRange);

  let upstream: Response;
  try {
    upstream = await deps.backendFetch(new URL(apiPath, session.backendUrl).toString(), {
      method,
      headers,
    });
  } catch {
    return new Response("Backend unreachable", { status: 502 });
  }

  if (!session.isCurrent()) {
    try {
      await upstream.body?.cancel();
    } catch {
      // Best-effort cancellation on session switch.
    }
    return new Response("Session changed", { status: 409 });
  }

  if (upstream.status === 401) {
    deps.onUnauthorized?.();
  }

  const responseHeaders = new Headers();
  for (const name of ALLOWED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value != null) responseHeaders.set(name, value);
  }
  if (!responseHeaders.has("cache-control")) {
    responseHeaders.set("cache-control", "private, no-store");
  }

  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
