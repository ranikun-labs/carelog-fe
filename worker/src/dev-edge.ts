// Same-origin edge for the Carelog DEV frontend (docs/adr/0002-same-origin-dev-worker.md).
// The browser talks only to this origin. Requests under /api/ are forwarded to the
// shared Gateway; everything else is served from the built SPA assets.
// Nothing here logs request or response content: tokens and passwords never leave memory.

export interface DevEdgeEnv {
  /** Exact HTTP origin for the private Gateway VPC service, no path. */
  GATEWAY_ORIGIN?: string;
  /** Exact origin the browser sees for this Worker. Must be in the Gateway's registration allowlist. */
  PUBLIC_ORIGIN?: string;
  /** Upstream timeout in milliseconds: a whole number from 1 to 60000. Unset means 10000. */
  UPSTREAM_TIMEOUT_MS?: string;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  DEV_GATEWAY?: { fetch: (request: Request) => Promise<Response> };
  /**
   * Cloudflare Rate Limiting binding for the four POST auth paths. Required for those paths
   * only; a missing binding fails closed with JSON 500 before the Gateway is contacted.
   */
  AUTH_RATE_LIMITER?: AuthRateLimiter;
}

export interface AuthRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

/** Fixed window of the `simple` binding in wrangler.jsonc. Also sent as Retry-After on 429. */
const AUTH_RATE_LIMIT_PERIOD_SECONDS = 60;

const REGISTRATION_PATH = '/api/v1/auth/carelog/registration';
// The complete auth route set the FE calls (src/integrations/carelog/authPort.ts).
// Every one of them is POST. Any other method or path under /api/v1/auth is a 405.
const AUTH_POST_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/refresh',
  '/api/v1/auth/logout',
  REGISTRATION_PATH,
]);
const ALLOWED_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
// Allowlists: anything not listed here (cookies, Gateway-internal headers, hop-by-hop
// headers, client-supplied X-Forwarded-For) is dropped in both directions.
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'idempotency-key',
] as const;
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'retry-after', 'www-authenticate'] as const;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;

export class DevEdgeConfigError extends Error {}

/** Canonical API namespace. Matching is exact and case-sensitive, like the Gateway. */
export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** Any casing of the API namespace. These are answered by the edge, never by assets. */
function isApiNamespace(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return lower === '/api' || lower.startsWith('/api/');
}

function isAuthPath(pathname: string): boolean {
  return pathname === '/api/v1/auth' || pathname.startsWith('/api/v1/auth/');
}

/** Accepts an exact origin: HTTPS, or HTTP only for a loopback host. No path, query, or credentials. */
export function parseExactOrigin(value: string | undefined, label: string): string {
  if (!value || !value.trim()) throw new DevEdgeConfigError(`${label} is not set.`);
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new DevEdgeConfigError(`${label} is not a URL.`);
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new DevEdgeConfigError(`${label} must be HTTPS.`);
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new DevEdgeConfigError(`${label} must be an origin without path or credentials.`);
  }
  return url.origin;
}

export function parseUpstreamTimeout(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_UPSTREAM_TIMEOUT_MS;
  const trimmed = value.trim();
  const ms = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || ms < 1 || ms > MAX_UPSTREAM_TIMEOUT_MS) {
    throw new DevEdgeConfigError(
      `UPSTREAM_TIMEOUT_MS must be a whole number from 1 to ${MAX_UPSTREAM_TIMEOUT_MS}.`,
    );
  }
  return ms;
}

/**
 * The path portion of the raw request URL string, taken before URL normalization.
 * `new URL()` and `new Request()` already resolve `..` and turn `\` into `/`, so the
 * forbidden-sequence check has to read the string as the client sent it.
 */
export function rawPathOf(rawUrl: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(rawUrl);
  return match?.[1] ?? '';
}

function isUnreservedByte(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x5f || // _
    code === 0x7e // ~
  );
}

/**
 * True when the raw path must be rejected: encoded slash, backslash or dot, `;`, `\`,
 * an empty `//` segment, a `..` segment, or a percent-encoded unreserved character.
 * The last rule also closes `%61uth` style spellings of `/auth/*` that the Gateway
 * might decode while the edge's exact-path checks would not see them.
 */
export function isForbiddenRawPath(rawPath: string): boolean {
  if (/%2f|%5c|%2e|;|\\|\/\//i.test(rawPath)) return true;
  if (rawPath.split('/').includes('..')) return true;
  for (const match of rawPath.matchAll(/%([0-9a-f]{2})/gi)) {
    if (isUnreservedByte(Number.parseInt(match[1] ?? '', 16))) return true;
  }
  return false;
}

function jsonResponse(status: number, message: string, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('content-type', 'application/json; charset=utf-8');
  responseHeaders.set('cache-control', 'no-store');
  responseHeaders.set('x-content-type-options', 'nosniff');
  return new Response(JSON.stringify({ status, message }), { status, headers: responseHeaders });
}

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function messageForStatus(status: number): string {
  if (status === 401) return 'Unauthorized.';
  if (status === 403) return 'Forbidden.';
  if (status === 404) return 'Not found.';
  if (status === 409) return 'Conflict.';
  if (status === 429) return 'Too many requests.';
  if (status >= 500) return 'The Carelog API is unavailable.';
  return 'The Carelog API request failed.';
}

function isJsonContentType(value: string): boolean {
  return /^application\/json(\s*;|$)/i.test(value.trim());
}

function isTimeoutError(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === 'TimeoutError';
}

/**
 * Reads the request body up to `maxBytes`. The declared Content-Length is checked first;
 * the stream is then counted so a chunked body without a length is capped too.
 */
async function readRequestBody(
  request: Request,
  maxBytes: number,
): Promise<ArrayBuffer | 'too-large' | 'unreadable'> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) return 'too-large';
  if (!request.body) return new ArrayBuffer(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return 'too-large';
      }
      chunks.push(value);
    }
  } catch {
    return 'unreadable';
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

function toEdgeResponse(upstream: Response): Response {
  const status = upstream.status;
  if (status >= 300 && status < 400) {
    // The FE never follows redirects. Do not expose the upstream Location either.
    void upstream.body?.cancel();
    return jsonResponse(502, 'The Carelog API returned an unexpected redirect.');
  }
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  if (status === 204 || status === 205) {
    void upstream.body?.cancel();
    return new Response(null, { status, headers });
  }
  const contentType = upstream.headers.get('content-type') ?? '';
  if (!isJsonContentType(contentType)) {
    // Proxies and tunnels answer with HTML error pages. Replace them so the FE API
    // client always receives the JSON status it expects, never an SPA or proxy page.
    void upstream.body?.cancel();
    // A non-JSON success is a broken upstream, not a usable answer: report it as 502.
    if (isSuccessStatus(status)) {
      return jsonResponse(502, 'The Carelog API returned an unexpected response.');
    }
    return jsonResponse(status, messageForStatus(status));
  }
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(upstream.body, { status, headers });
}

/**
 * Per-client limit for the four POST auth paths, counted at the edge before any upstream call.
 * Key: verified client address plus path, so each path has its own budget. Fails closed:
 * a missing binding or a limiter error answers JSON 500 or 503 and nothing is forwarded.
 * Returns a Response when the request must not proceed, otherwise null.
 */
async function checkAuthRateLimit(
  request: Request,
  pathname: string,
  limiter: AuthRateLimiter | undefined,
): Promise<Response | null> {
  if (!limiter || typeof limiter.limit !== 'function') {
    return jsonResponse(500, 'The DEV edge is not configured.');
  }
  const clientAddress = request.headers.get('cf-connecting-ip') ?? 'unknown';
  let outcome: { success: boolean };
  try {
    outcome = await limiter.limit({ key: `${clientAddress}|${pathname}` });
  } catch {
    return jsonResponse(503, 'The rate limiter is unavailable.');
  }
  if (outcome.success) return null;
  return jsonResponse(429, 'Too many requests.', {
    'retry-after': String(AUTH_RATE_LIMIT_PERIOD_SECONDS),
  });
}

/**
 * Routes one request. API traffic can only use the DEV_GATEWAY VPC service binding.
 */
export async function handleDevEdgeRequest(request: Request, env: DevEdgeEnv): Promise<Response> {
  // Checked on the raw string, before any URL normalization, for every path.
  if (isForbiddenRawPath(rawPathOf(request.url))) {
    return jsonResponse(400, 'Invalid request path.');
  }

  const url = new URL(request.url);
  let publicOrigin: string;
  try {
    publicOrigin = parseExactOrigin(env.PUBLIC_ORIGIN, 'PUBLIC_ORIGIN');
  } catch {
    return jsonResponse(500, 'The DEV edge is not configured.');
  }
  if (url.origin !== publicOrigin) return jsonResponse(403, 'Forbidden.');
  if (!isApiNamespace(url.pathname)) {
    if (!env.ASSETS) return jsonResponse(404, messageForStatus(404));
    return env.ASSETS.fetch(request);
  }
  // `/API/...` and other casings are API paths. They never reach the SPA fallback and
  // never reach the Gateway, whose routes are case-sensitive.
  if (!isApiPath(url.pathname)) return jsonResponse(404, messageForStatus(404));

  let gatewayOrigin: string;
  let timeoutMs: number;
  try {
    const gateway = new URL(env.GATEWAY_ORIGIN ?? '');
    if (
      gateway.protocol !== 'http:' ||
      gateway.pathname !== '/' ||
      gateway.search ||
      gateway.hash ||
      gateway.username ||
      gateway.password
    ) {
      throw new DevEdgeConfigError('GATEWAY_ORIGIN must be a private HTTP origin.');
    }
    gatewayOrigin = gateway.origin;
    if (!env.DEV_GATEWAY || typeof env.DEV_GATEWAY.fetch !== 'function') {
      throw new DevEdgeConfigError('DEV_GATEWAY is not bound.');
    }
    timeoutMs = parseUpstreamTimeout(env.UPSTREAM_TIMEOUT_MS);
  } catch {
    // Fail closed without naming the setting values in the response.
    return jsonResponse(500, 'The DEV edge is not configured.');
  }

  if (!(ALLOWED_METHODS as readonly string[]).includes(request.method)) {
    return jsonResponse(405, 'Method not allowed.', { allow: ALLOWED_METHODS.join(', ') });
  }
  if (
    isAuthPath(url.pathname) &&
    !(request.method === 'POST' && AUTH_POST_PATHS.has(url.pathname))
  ) {
    return jsonResponse(405, 'Method not allowed.', { allow: 'POST' });
  }

  const incomingOrigin = request.headers.get('origin');
  if (
    (incomingOrigin !== null && incomingOrigin !== publicOrigin) ||
    (request.method !== 'GET' && request.method !== 'HEAD' && incomingOrigin !== publicOrigin)
  ) {
    return jsonResponse(403, 'Forbidden.');
  }

  if (AUTH_POST_PATHS.has(url.pathname)) {
    const limited = await checkAuthRateLimit(request, url.pathname, env.AUTH_RATE_LIMITER);
    if (limited) return limited;
  }

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // The client address Cloudflare verified (cf-connecting-ip) is the only address the Gateway
  // receives. A client-supplied X-Forwarded-For is never forwarded.
  const clientAddress = request.headers.get('cf-connecting-ip');
  if (clientAddress) headers.set('x-forwarded-for', clientAddress);
  // The Gateway's registration CORS check compares Origin against its allowlist on
  // every request to this path, including non-preflight POST. Send the public origin.
  if (request.method === 'POST' && url.pathname === REGISTRATION_PATH) {
    headers.set('origin', publicOrigin);
  }

  let body: ArrayBuffer | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const read = await readRequestBody(request, MAX_REQUEST_BODY_BYTES);
    if (read === 'too-large') return jsonResponse(413, 'Request body is too large.');
    if (read === 'unreadable') return jsonResponse(400, 'The request body could not be read.');
    body = read;
  }

  let upstream: Response;
  try {
    upstream = await env.DEV_GATEWAY!.fetch(
      new Request(`${gatewayOrigin}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        redirect: 'manual',
        body,
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      return jsonResponse(504, 'The Carelog API did not respond in time.');
    }
    return jsonResponse(502, 'The Carelog API is unavailable.');
  }
  return toEdgeResponse(upstream);
}
