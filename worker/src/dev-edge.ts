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
   * Cloudflare Rate Limiting bindings, one per budget (a binding has a single limit).
   * Each is required only for its own path; a missing binding fails closed with JSON 500
   * before the Gateway is contacted, and leaves the other auth paths unaffected.
   * AUTH_RATE_LIMITER: refresh and logout (20 per 60 s).
   */
  AUTH_RATE_LIMITER?: AuthRateLimiter;
  /** Login (10 per 60 s). */
  AUTH_LOGIN_RATE_LIMITER?: AuthRateLimiter;
  /** Carelog registration (6 per 60 s). */
  AUTH_SIGNUP_RATE_LIMITER?: AuthRateLimiter;
  /**
   * DEV wake Function URL (platform-infra environments/dev/ecs-wake). Secret. Optional: unset or
   * malformed means no wake, and the edge answers as it did before wake support existed.
   */
  WAKE_URL?: string;
  /** HMAC key shared with the wake Lambda (Secrets Manager ranikun/dev/ecs-wake/hmac). Secret. */
  WAKE_HMAC_SECRET?: string;
  /** The one service this Worker wakes, from the wake allow-list (here: carelog). */
  WAKE_SERVICE?: string;
}

export interface AuthRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

/**
 * Fixed window of every auth `simple` binding in wrangler.jsonc (all 60 s). Also sent as
 * Retry-After on 429. A binding with a different period must not reuse this constant.
 */
const AUTH_RATE_LIMIT_PERIOD_SECONDS = 60;
/** IPv6 clients are limited per /64: one subscriber commonly controls the whole /64. */
const IPV6_LIMIT_PREFIX_GROUPS = 4;

const LOGIN_PATH = '/api/v1/auth/login';
const REGISTRATION_PATH = '/api/v1/auth/carelog/registration';
// The complete auth route set the FE calls (src/integrations/carelog/authPort.ts).
// Every one of them is POST. Any other method or path under /api/v1/auth is a 405.
const AUTH_POST_PATHS: ReadonlySet<string> = new Set([
  LOGIN_PATH,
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

/** Dotted-quad IPv4 into four octets, or null. Leading zeros are accepted and normalized away. */
function parseIPv4(value: string): number[] | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets;
}

/** IPv6 text (with optional `::` and embedded IPv4 tail) into eight 16-bit groups, or null. */
function parseIPv6(value: string): number[] | null {
  if (value.includes('%')) return null; // zone identifiers are not expected from Cloudflare
  let text = value;
  const lastColon = text.lastIndexOf(':');
  if (lastColon === -1) return null;
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const head = groupsOf(halves[0] ?? '');
  const rest = halves.length === 2 ? groupsOf(halves[1] ?? '') : [];
  const present = head.length + rest.length;
  if (halves.length === 1 ? present !== 8 : present > 7) return null;
  const toNumber = (group: string): number | null =>
    /^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : null;
  const headValues = head.map(toNumber);
  const restValues = rest.map(toNumber);
  if (headValues.some((v) => v === null) || restValues.some((v) => v === null)) return null;
  const zeros = new Array<number>(8 - present).fill(0);
  return [...(headValues as number[]), ...zeros, ...(restValues as number[])];
}

/**
 * The rate-limit identity for a verified client address. IPv4 keeps its canonical dotted form.
 * IPv4-mapped IPv6 (::ffff:a.b.c.d) is the same client as its IPv4 form. Other IPv6 is keyed by
 * its /64 prefix. Returns null for anything unparseable, so the caller fails closed.
 */
export function rateLimitClientKey(address: string): string | null {
  const v4 = parseIPv4(address);
  if (v4) return v4.join('.');
  const v6 = parseIPv6(address);
  if (!v6) return null;
  const mapped = v6.slice(0, 5).every((group) => group === 0) && v6[5] === 0xffff;
  if (mapped) {
    const hi = v6[6]!;
    const lo = v6[7]!;
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  const prefix = v6
    .slice(0, IPV6_LIMIT_PREFIX_GROUPS)
    .map((group) => group.toString(16))
    .join(':');
  return `${prefix}::/64`;
}

/** The limiter binding that owns one of the four POST auth paths. */
function authLimiterFor(pathname: string, env: DevEdgeEnv): AuthRateLimiter | undefined {
  if (pathname === REGISTRATION_PATH) return env.AUTH_SIGNUP_RATE_LIMITER;
  if (pathname === LOGIN_PATH) return env.AUTH_LOGIN_RATE_LIMITER;
  return env.AUTH_RATE_LIMITER;
}

/**
 * Per-client limit for the four POST auth paths, counted at the edge before any upstream call.
 * Key: normalized client identity plus path. Each path has its own binding, so its budget is
 * independent. Fails closed: a missing binding, an invalid client address or a limiter error
 * answers JSON 500 or 503 and nothing is forwarded. Returns a Response when the request must
 * not proceed, otherwise null.
 */
async function checkAuthRateLimit(
  request: Request,
  pathname: string,
  limiter: AuthRateLimiter | undefined,
): Promise<Response | null> {
  if (!limiter || typeof limiter.limit !== 'function') {
    return jsonResponse(500, 'The DEV edge is not configured.');
  }
  const clientKey = rateLimitClientKey(request.headers.get('cf-connecting-ip') ?? '');
  if (clientKey === null) {
    return jsonResponse(503, 'The rate limiter is unavailable.');
  }
  let outcome: { success: boolean };
  try {
    outcome = await limiter.limit({ key: `${clientKey}|${pathname}` });
  } catch {
    return jsonResponse(503, 'The rate limiter is unavailable.');
  }
  if (outcome.success) return null;
  return jsonResponse(429, 'Too many requests.', {
    'retry-after': String(AUTH_RATE_LIMIT_PERIOD_SECONDS),
  });
}

const WAKE_TIMEOUT_MS = 2_500;
/**
 * Minimum gap between two wake calls from this Worker isolate. Each Worker wakes only its own product,
 * so one timestamp is enough. A caller that keeps failing cannot turn every request into a wake call.
 */
const WAKE_THROTTLE_MS = 30_000;
const READ_RETRY_AFTER_SECONDS = 30;
/** Set by the platform Gateway on a 503 when the routed product has no reachable instance. Value: product name. */
const UPSTREAM_UNAVAILABLE_HEADER = 'x-ranikun-upstream-unavailable';

/** What the wake call did, for logs only. `accepted` (202) means ECS accepted the start, not that the service is up. */
type WakeOutcome = 'accepted' | 'rejected' | 'failed' | 'throttled';

interface WakeConfig {
  url: string;
  secret: string;
  service: string;
}

let lastWakeAttemptAt: number | undefined;

/** Test hook: clears the wake throttle between tests. Not used by the Worker at runtime. */
export function resetWakeThrottleForTests(): void {
  lastWakeAttemptAt = undefined;
}

/** The wake settings when all three are present and the URL is HTTPS without credentials, otherwise null. */
function wakeConfigOf(env: DevEdgeEnv): WakeConfig | null {
  if (!env.WAKE_URL || !env.WAKE_HMAC_SECRET || !env.WAKE_SERVICE) return null;
  let url: URL;
  try {
    url = new URL(env.WAKE_URL.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return { url: url.toString(), secret: env.WAKE_HMAC_SECRET, service: env.WAKE_SERVICE };
}

/** HMAC-SHA256 over "<timestamp>.<raw body>", lowercase hex. Same contract as wake.py. */
async function signWakeRequest(secret: string, timestamp: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Logs the wake result: product, outcome and HTTP status only. Never the URL, key or error text. */
function observeWake(service: string, outcome: WakeOutcome, status?: number): void {
  console.info(JSON.stringify({ event: 'dev-edge.wake', service, outcome, status: status ?? null }));
}

/**
 * Asks the wake Lambda to start this Worker's product. Best effort: it never throws and never changes the
 * browser answer. Throttled to one attempt per WAKE_THROTTLE_MS per isolate.
 */
async function requestWake(config: WakeConfig): Promise<WakeOutcome> {
  const now = Date.now();
  if (lastWakeAttemptAt !== undefined && now - lastWakeAttemptAt < WAKE_THROTTLE_MS) {
    observeWake(config.service, 'throttled');
    return 'throttled';
  }
  lastWakeAttemptAt = now;
  try {
    const body = JSON.stringify({ service: config.service });
    const timestamp = String(Math.floor(now / 1000));
    const signature = await signWakeRequest(config.secret, timestamp, body);
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-wake-timestamp': timestamp,
        'x-wake-signature': signature,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
    });
    void response.body?.cancel();
    const outcome: WakeOutcome =
      response.status === 202 ? 'accepted' : response.status === 401 ? 'rejected' : 'failed';
    observeWake(config.service, outcome, response.status);
    return outcome;
  } catch {
    observeWake(config.service, 'failed');
    return 'failed';
  }
}

function isRetrySafeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}

/**
 * True when the upstream answer means this Worker's product is down. A Gateway marker decides by product match
 * (another product's marker never triggers this wake). Without a marker, a non-JSON 503/504 is a proxy page.
 */
function isUpstreamDown(upstream: Response, product: string): boolean {
  if (upstream.status !== 503 && upstream.status !== 504) return false;
  const marker = upstream.headers.get(UPSTREAM_UNAVAILABLE_HEADER);
  if (marker !== null) return upstream.status === 503 && marker.trim().toLowerCase() === product;
  return !isJsonContentType(upstream.headers.get('content-type') ?? '');
}

/**
 * Browser answer when the product is down and wake is configured. A read may retry after Retry-After.
 * A write's outcome is unknown (it may have run before the failure), so it is never told to retry:
 * a timed-out write gets 504 and any other failed write gets 502, both with "check before resubmitting".
 */
function unavailableResponse(method: string, timedOut: boolean): Response {
  if (isRetrySafeMethod(method)) {
    return jsonResponse(503, 'The Carelog DEV server is not available right now. Retry shortly.', {
      'retry-after': String(READ_RETRY_AFTER_SECONDS),
    });
  }
  if (timedOut) {
    return jsonResponse(
      504,
      'The Carelog DEV server did not respond in time. The result is unknown: check the current state before resubmitting.',
    );
  }
  return jsonResponse(
    502,
    'The Carelog DEV server was unavailable while this request was sent. Its outcome is unknown: check the current state before resubmitting.',
  );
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
    const limited = await checkAuthRateLimit(
      request,
      url.pathname,
      authLimiterFor(url.pathname, env),
    );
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

  const wake = wakeConfigOf(env);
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
    const timedOut = isTimeoutError(error);
    if (wake) {
      await requestWake(wake);
      return unavailableResponse(request.method, timedOut);
    }
    if (isTimeoutError(error)) {
      return jsonResponse(504, 'The Carelog API did not respond in time.');
    }
    return jsonResponse(502, 'The Carelog API is unavailable.');
  }
  // A 503 with the Gateway's product marker, or a non-JSON 503/504 from a proxy, means this product is down.
  // A plain JSON 503 from the Gateway is an answer and passes through unchanged.
  if (wake && isUpstreamDown(upstream, wake.service)) {
    void upstream.body?.cancel();
    await requestWake(wake);
    return unavailableResponse(request.method, upstream.status === 504);
  }
  return toEdgeResponse(upstream);
}
