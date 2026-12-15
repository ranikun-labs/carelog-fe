// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  handleDevEdgeRequest as handleRequest,
  resetWakeThrottleForTests,
  parseExactOrigin,
  rateLimitClientKey,
  type AuthRateLimiter,
  type DevEdgeEnv,
} from './dev-edge';

function handleDevEdgeRequest(
  request: Request,
  env: DevEdgeEnv,
  upstream: (url: string, init: RequestInit) => Promise<Response>,
) {
  return handleRequest(request, {
    ...env,
    DEV_GATEWAY: {
      fetch: async (r) =>
        upstream(r.url, {
          method: r.method,
          headers: r.headers,
          redirect: r.redirect,
          body: r.body ? await r.arrayBuffer() : undefined,
          signal: r.signal,
        }),
    },
  });
}

const PUBLIC = 'https://carelog-dev.example.test';
const GATEWAY = 'http://gateway.internal:8080';
/** A limiter that always allows. Tests that need a denial build their own. */
const allowAllLimiter = { limit: async () => ({ success: true }) };
const env: DevEdgeEnv = {
  GATEWAY_ORIGIN: GATEWAY,
  PUBLIC_ORIGIN: PUBLIC,
  AUTH_RATE_LIMITER: allowAllLimiter,
  AUTH_LOGIN_RATE_LIMITER: allowAllLimiter,
  AUTH_SIGNUP_RATE_LIMITER: allowAllLimiter,
};

type AuthLimiterBinding =
  | 'AUTH_RATE_LIMITER'
  | 'AUTH_LOGIN_RATE_LIMITER'
  | 'AUTH_SIGNUP_RATE_LIMITER';

/** The binding that owns each POST auth path (worker/src/dev-edge.ts `authLimiterFor`). */
const BINDING_FOR_PATH: Record<string, AuthLimiterBinding> = {
  '/api/v1/auth/login': 'AUTH_LOGIN_RATE_LIMITER',
  '/api/v1/auth/refresh': 'AUTH_RATE_LIMITER',
  '/api/v1/auth/logout': 'AUTH_RATE_LIMITER',
  '/api/v1/auth/carelog/registration': 'AUTH_SIGNUP_RATE_LIMITER',
};

/** The env with only the binding that owns `path` set to `limiter`; the others allow. */
function withLimiter(path: string, limiter: AuthRateLimiter | undefined): DevEdgeEnv {
  return { ...env, [BINDING_FOR_PATH[path]!]: limiter };
}

/** The env with every auth binding set to the same limiter. */
function allBindings(limiter: AuthRateLimiter): Partial<DevEdgeEnv> {
  return {
    AUTH_RATE_LIMITER: limiter,
    AUTH_LOGIN_RATE_LIMITER: limiter,
    AUTH_SIGNUP_RATE_LIMITER: limiter,
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function html(status: number, body = '<!doctype html><html><body>SPA</body></html>'): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/** Cloudflare always sets cf-connecting-ip in production. Tests send it unless they opt out. */
const DEFAULT_CLIENT_ADDRESS = '203.0.113.10';

function browser(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== 'GET' && init.method !== 'HEAD' && !headers.has('origin'))
    headers.set('origin', PUBLIC);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', DEFAULT_CLIENT_ADDRESS);
  return new Request(`${PUBLIC}${path}`, { ...init, headers });
}

/**
 * A request whose URL string is kept exactly as written. `new Request()` would already
 * resolve `..` and turn `\` into `/`, which is what the raw-path guard must see first.
 */
function rawRequest(rawUrl: string, method = 'GET'): Request {
  return {
    url: rawUrl,
    method,
    headers: new Headers({ 'cf-connecting-ip': DEFAULT_CLIENT_ADDRESS }),
  } as unknown as Request;
}

describe('DEV same-origin edge routing', () => {
  it('serves non-API paths from assets and never calls the Gateway', async () => {
    const assets = vi.fn(async () => html(200));
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser('/app/customers'),
      { ...env, ASSETS: { fetch: assets } },
      upstream,
    );

    expect(response.status).toBe(200);
    expect(assets).toHaveBeenCalledTimes(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('never hands an /api path to assets, even an unknown one', async () => {
    const assets = vi.fn(async () => html(200));
    const upstream = vi.fn(async () => json(404, { status: 404, message: 'Not found' }));
    await handleDevEdgeRequest(
      browser('/api/v1/unknown'),
      { ...env, ASSETS: { fetch: assets } },
      upstream,
    );

    expect(assets).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe('DEV same-origin edge API proxy', () => {
  it('forwards method, path, query, body and bearer to the Gateway and returns the JSON envelope', async () => {
    const upstream = vi.fn(async () =>
      json(200, { status: 200, message: 'ok', data: { accessToken: 'a', refreshToken: 'r' } }),
    );
    const response = await handleDevEdgeRequest(
      browser('/api/v1/customer-events?limit=100&customerId=c1', {
        method: 'GET',
        headers: { authorization: 'Bearer a-token', accept: 'application/json' },
      }),
      env,
      upstream,
    );

    const [url, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${GATEWAY}/api/v1/customer-events?limit=100&customerId=c1`);
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('manual');
    expect((init.headers as Headers).get('authorization')).toBe('Bearer a-token');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toMatchObject({ status: 200, message: 'ok' });
  });

  it('sends the public origin on registration so the Gateway allowlist matches', async () => {
    const upstream = vi.fn(async () =>
      json(201, { status: 201, message: 'Registration completed.' }),
    );
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/carelog/registration', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: PUBLIC,
          'idempotency-key': '6ba7b810-9dad-41d1-80b4-00c04fd430c8',
        },
        body: JSON.stringify({ userId: 'u', email: 'u@example.test', password: 'p', name: 'n' }),
      }),
      env,
      upstream,
    );

    const init = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = init.headers as Headers;
    expect(headers.get('origin')).toBe(PUBLIC);
    expect(headers.get('idempotency-key')).toBe('6ba7b810-9dad-41d1-80b4-00c04fd430c8');
    expect(init.body).toBeInstanceOf(ArrayBuffer);
    expect(response.status).toBe(201);
  });

  it('does not send an Origin header on other product routes', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok', data: [] }));
    await handleDevEdgeRequest(
      browser('/api/v1/users/customers', { method: 'GET', headers: { origin: PUBLIC } }),
      env,
      upstream,
    );

    const init = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Headers).get('origin')).toBeNull();
  });

  it('replaces a client-supplied X-Forwarded-For with the edge-verified address', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok', data: {} }));
    await handleDevEdgeRequest(
      browser('/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'x-forwarded-for': '10.0.0.66',
          'cf-connecting-ip': '203.0.113.10',
          cookie: 'session=secret',
          connection: 'keep-alive',
          'x-internal-trusted': 'spoofed',
        },
        body: '{}',
      }),
      env,
      upstream,
    );

    const headers = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Headers;
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.10');
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('connection')).toBeNull();
    expect(headers.get('x-internal-trusted')).toBeNull();
  });
});

describe('DEV same-origin edge error responses', () => {
  it.each([
    [401, { status: 401, message: 'Invalid credentials.' }],
    [409, { status: 409, message: 'Registration conflict.' }],
    [503, { status: 503, message: 'Registration pending. Retry with the same key.' }],
  ])('passes upstream JSON status %i through unchanged', async (status, body) => {
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      env,
      async () => json(status, body),
    );

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);
  });

  it('returns JSON 404 for an unknown /api path even when the upstream answers with HTML', async () => {
    const response = await handleDevEdgeRequest(browser('/api/v1/does-not-exist'), env, async () =>
      html(404),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    const text = await response.text();
    expect(text).not.toContain('<');
    expect(JSON.parse(text)).toEqual({ status: 404, message: 'Not found.' });
  });

  it('replaces an upstream HTML error page with a JSON envelope of the same status', async () => {
    const response = await handleDevEdgeRequest(browser('/api/v1/users/customers'), env, async () =>
      html(530),
    );

    expect(response.status).toBe(530);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.text()).not.toContain('SPA');
  });

  it.each([
    ['200', 200],
    ['201', 201],
  ])('answers 502 JSON for a non-JSON %s from the Gateway', async (_label, status) => {
    const upstream = vi.fn(async () => html(status));
    const response = await handleDevEdgeRequest(browser('/api/v1/users/customers'), env, upstream);

    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toContain('application/json');
    const text = await response.text();
    expect(text).not.toContain('SPA');
    expect(JSON.parse(text)).toEqual({
      status: 502,
      message: 'The Carelog API returned an unexpected response.',
    });
  });

  it('answers 502 JSON when the Gateway cannot be reached', async () => {
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      env,
      async () => {
        throw new TypeError('socket closed');
      },
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      status: 502,
      message: 'The Carelog API is unavailable.',
    });
  });

  it('does not expose an upstream redirect location', async () => {
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      env,
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://internal.example/x' } }),
    );

    expect(response.status).toBe(502);
    expect(response.headers.get('location')).toBeNull();
  });

  it('returns 204 with no body', async () => {
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/logout', { method: 'POST', headers: { authorization: 'Bearer a' } }),
      env,
      async () => new Response(null, { status: 204 }),
    );

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it('rejects disallowed methods before contacting the Gateway', async () => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'OPTIONS' }),
      env,
      upstream,
    );

    expect(response.status).toBe(405);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('DEV same-origin edge caching and headers', () => {
  it('forces no-store on API responses even when the upstream asks for caching', async () => {
    const response = await handleDevEdgeRequest(browser('/api/v1/users/customers'), env, async () =>
      json(
        200,
        { status: 200, message: 'ok', data: [] },
        { 'cache-control': 'public, max-age=600' },
      ),
    );

    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('forwards only the allowlisted response headers', async () => {
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      env,
      async () =>
        json(
          401,
          { status: 401, message: 'no' },
          {
            'retry-after': '3',
            'set-cookie': 'gateway=secret',
            'x-gateway-internal': 'leak',
          },
        ),
    );

    expect(response.headers.get('retry-after')).toBe('3');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-gateway-internal')).toBeNull();
  });
});

describe('DEV same-origin edge configuration', () => {
  it.each([
    ['missing gateway', { GATEWAY_ORIGIN: undefined, PUBLIC_ORIGIN: PUBLIC }],
    ['gateway with a path', { GATEWAY_ORIGIN: `${GATEWAY}/api`, PUBLIC_ORIGIN: PUBLIC }],
    [
      'plain http gateway',
      { GATEWAY_ORIGIN: 'https://gateway.example.test', PUBLIC_ORIGIN: PUBLIC },
    ],
    ['missing public origin', { GATEWAY_ORIGIN: GATEWAY, PUBLIC_ORIGIN: '' }],
    [
      'public origin with a trailing slash path',
      { GATEWAY_ORIGIN: GATEWAY, PUBLIC_ORIGIN: `${PUBLIC}/` + 'x' },
    ],
  ])('fails closed with JSON 500 for %s and never calls the Gateway', async (_label, config) => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(browser('/api/v1/auth/login'), config, upstream);

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('gateway.example.test');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('accepts a loopback HTTP origin only for local development', () => {
    expect(parseExactOrigin('http://127.0.0.1:8080', 'GATEWAY_ORIGIN')).toBe(
      'http://127.0.0.1:8080',
    );
    expect(() => parseExactOrigin('http://gateway.example.test', 'GATEWAY_ORIGIN')).toThrow();
  });
});

describe('DEV same-origin edge raw path guard', () => {
  it.each([
    ['encoded slash', '/api/v1/customer-events/a%2fb'],
    ['encoded backslash', '/api/v1/customer-events/a%5Cb'],
    ['encoded dot', '/api/v1/customer-events/%2e%2E/x'],
    ['semicolon', '/api/v1/customer-events;x/1'],
    ['raw backslash', '/api/v1/customer-events\\x'],
    ['empty segment', '/api/v1//customer-events'],
    ['dot-dot segment', '/api/v1/users/../auth/login'],
    ['encoded unreserved letter in an auth path', '/api/v1/%61uth/login'],
    ['dot-dot on a non-API path', '/app/%2e%2e/secret'],
  ])('rejects %s with JSON 400 before routing or contacting the Gateway', async (_label, path) => {
    const assets = vi.fn(async () => html(200));
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      rawRequest(`${PUBLIC}${path}`),
      { ...env, ASSETS: { fetch: assets } },
      upstream,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 400, message: 'Invalid request path.' });
    expect(assets).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it('does not inspect the query string', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok', data: [] }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/customer-events?cursor=a%2Fb;c&q=..'),
      env,
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe('DEV same-origin edge upstream timeout', () => {
  it('bounds the upstream call with a 10 second AbortSignal by default', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    try {
      await handleDevEdgeRequest(browser('/api/v1/users/customers'), env, async () =>
        json(200, { status: 200, message: 'ok', data: [] }),
      );
      expect(spy).toHaveBeenCalledWith(10_000);
    } finally {
      spy.mockRestore();
    }
  });

  it(
    'answers 504 JSON when the Gateway does not respond in time',
    async () => {
      // Real AbortSignal.timeout(50), no spy. The stub rejects only when the signal the handler
      // passed to fetch fires abort. Removing that wiring leaves the stub pending, so this test
      // fails at its 2 s limit instead of passing.
      // Under vitest, the unref'd AbortSignal.timeout expiry did not fire unless a ref'd timer
      // was pending, so the stub holds one (1 s). It is created here, inside the stub, because a
      // timer created before the call did not keep the expiry alive in the probe.
      const started = Date.now();
      const response = await handleRequest(
        browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
        {
          ...env,
          UPSTREAM_TIMEOUT_MS: '50',
          DEV_GATEWAY: {
            fetch: (request) =>
              new Promise<Response>((_resolve, reject) => {
                const signal = request.signal;
                if (signal.aborted) return reject(signal.reason);
                signal.addEventListener('abort', () => reject(signal.reason));
                setTimeout(() => undefined, 1_000);
              }),
          },
        },
      );

      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({
        status: 504,
        message: 'The Carelog API did not respond in time.',
      });
    },
    2_000,
  );

  it.each(['0', '-5', 'ten', '1.5', '60001'])(
    'fails closed with JSON 500 for UPSTREAM_TIMEOUT_MS=%s',
    async (value) => {
      const upstream = vi.fn();
      const response = await handleDevEdgeRequest(
        browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
        { ...env, UPSTREAM_TIMEOUT_MS: value },
        upstream,
      );

      expect(response.status).toBe(500);
      expect(upstream).not.toHaveBeenCalled();
    },
  );
});

describe('DEV same-origin edge auth route allowlist', () => {
  it.each([
    '/api/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auth/carelog/registration',
  ])('forwards POST %s to the Gateway', async (path) => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    const response = await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}' }),
      env,
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['GET login', 'GET', '/api/v1/auth/login'],
    ['PUT refresh', 'PUT', '/api/v1/auth/refresh'],
    ['DELETE logout', 'DELETE', '/api/v1/auth/logout'],
    ['GET registration', 'GET', '/api/v1/auth/carelog/registration'],
    ['POST an unlisted auth path', 'POST', '/api/v1/auth/password/reset'],
    ['POST below the registration path', 'POST', '/api/v1/auth/carelog/registration/extra'],
    ['POST the auth root', 'POST', '/api/v1/auth'],
  ])('answers 405 JSON for %s without contacting the Gateway', async (_label, method, path) => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser(path, { method, body: method === 'GET' ? undefined : '{}' }),
      env,
      upstream,
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(await response.json()).toEqual({ status: 405, message: 'Method not allowed.' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('sends the public origin only on POST to the registration path', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    await handleDevEdgeRequest(
      browser('/api/v1/auth/login', {
        method: 'POST',
        body: '{}',
        headers: { origin: PUBLIC },
      }),
      env,
      upstream,
    );

    const init = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Headers).get('origin')).toBeNull();
  });
});

describe('DEV same-origin edge API namespace casing', () => {
  it.each(['/API/v1/users/customers', '/Api/v1/users/customers', '/aPI', '/API/v1/auth/login'])(
    'answers JSON 404 for %s without assets or the Gateway',
    async (path) => {
      const assets = vi.fn(async () => html(200));
      const upstream = vi.fn();
      const response = await handleDevEdgeRequest(
        browser(path, { method: 'POST', body: '{}' }),
        { ...env, ASSETS: { fetch: assets } },
        upstream,
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ status: 404, message: 'Not found.' });
      expect(assets).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    },
  );
});

describe('DEV same-origin edge request body cap', () => {
  it('answers 413 JSON when the declared Content-Length is over 64 KiB', async () => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', {
        method: 'POST',
        body: '{}',
        headers: { 'content-length': String(64 * 1024 + 1) },
      }),
      env,
      upstream,
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ status: 413, message: 'Request body is too large.' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 413 when a chunked body without a length exceeds the cap', async () => {
    const chunk = new Uint8Array(40 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      new Request(`${PUBLIC}/api/v1/auth/login`, {
        method: 'POST',
        headers: { origin: PUBLIC, 'cf-connecting-ip': DEFAULT_CLIENT_ADDRESS },
        body: stream,
        duplex: 'half',
      } as RequestInit),
      env,
      upstream,
    );

    expect(response.status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards a body of exactly 64 KiB', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: 'a'.repeat(64 * 1024) }),
      env,
      upstream,
    );

    expect(response.status).toBe(200);
    const init = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.body as ArrayBuffer).byteLength).toBe(64 * 1024);
  });
});

describe('VPC binding and public origin enforcement', () => {
  it('fails closed without the VPC binding', async () => {
    const response = await handleRequest(browser('/api/v1/users/customers'), env);
    expect(response.status).toBe(500);
  });
  it.each(['https://other.workers.dev', 'https://evil.example.test'])(
    'rejects API and asset requests to %s',
    async (origin) => {
      const assets = vi.fn();
      const upstream = vi.fn();
      for (const path of ['/api/v1/users/customers', '/app']) {
        const response = await handleRequest(new Request(`${origin}${path}`), {
          ...env,
          ASSETS: { fetch: assets },
          DEV_GATEWAY: { fetch: upstream },
        });
        expect(response.status).toBe(403);
      }
      expect(assets).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, 'null', 'https://evil.example.test'])(
    'rejects POST with missing or foreign Origin %s',
    async (origin) => {
      const upstream = vi.fn();
      const headers = new Headers();
      if (origin !== undefined) headers.set('origin', origin);
      const response = await handleRequest(
        new Request(`${PUBLIC}/api/v1/auth/carelog/registration`, { method: 'POST', headers }),
        { ...env, DEV_GATEWAY: { fetch: upstream } },
      );
      expect(response.status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    },
  );
});

describe('DEV same-origin edge auth POST rate limit', () => {
  const AUTH_PATHS = [
    '/api/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auth/carelog/registration',
  ];

  it.each(AUTH_PATHS)('answers 429 JSON with Retry-After before the Gateway for %s', async (path) => {
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}' }),
      withLimiter(path, limiter),
      upstream,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 429, message: 'Too many requests.' });
    expect(limiter.limit).toHaveBeenCalledTimes(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('keys the limit by the verified client address and the path', async () => {
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    await handleDevEdgeRequest(
      browser('/api/v1/auth/login', {
        method: 'POST',
        body: '{}',
        headers: { 'cf-connecting-ip': '203.0.113.10', 'x-forwarded-for': '10.0.0.66' },
      }),
      { ...env, AUTH_LOGIN_RATE_LIMITER: limiter },
      async () => json(200, { status: 200, message: 'ok' }),
    );

    expect(limiter.limit).toHaveBeenCalledWith({ key: '203.0.113.10|/api/v1/auth/login' });
  });

  it.each(AUTH_PATHS)('invokes the limiter exactly once before forwarding %s', async (path) => {
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': '203.0.113.10' } }),
      withLimiter(path, limiter),
      upstream,
    );

    expect(limiter.limit).toHaveBeenCalledTimes(1);
    expect(limiter.limit).toHaveBeenCalledWith({ key: `203.0.113.10|${path}` });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('shares one budget for two IPv6 addresses in the same /64', async () => {
    const keys: string[] = [];
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: true };
      },
    };
    for (const address of ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:0db8:0001:0002::1']) {
      await handleDevEdgeRequest(
        browser('/api/v1/auth/login', {
          method: 'POST',
          body: '{}',
          headers: { 'cf-connecting-ip': address },
        }),
        { ...env, AUTH_LOGIN_RATE_LIMITER: limiter },
        async () => json(200, { status: 200, message: 'ok' }),
      );
    }

    expect(keys).toEqual([
      '2001:db8:1:2::/64|/api/v1/auth/login',
      '2001:db8:1:2::/64|/api/v1/auth/login',
    ]);
  });

  it('fails closed with JSON 503 and no upstream call for a missing or invalid client address', async () => {
    for (const address of [undefined, 'not-an-ip', '2001:db8::1::2']) {
      const limiter = { limit: vi.fn(async () => ({ success: true })) };
      const upstream = vi.fn();
      // A missing header must be sent without the helper's default, so build that request directly.
      const request =
        address === undefined
          ? new Request(`${PUBLIC}/api/v1/auth/login`, {
              method: 'POST',
              headers: { origin: PUBLIC },
              body: '{}',
            })
          : browser('/api/v1/auth/login', {
              method: 'POST',
              body: '{}',
              headers: { 'cf-connecting-ip': address },
            });
      const response = await handleDevEdgeRequest(
        request,
        { ...env, AUTH_LOGIN_RATE_LIMITER: limiter },
        upstream,
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: 503,
        message: 'The rate limiter is unavailable.',
      });
      expect(limiter.limit).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    }
  });

  it('does not consult the limiter for non-auth API paths or for rejected methods', async () => {
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok', data: [] }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/users/customers'),
      { ...env, ...allBindings(limiter) },
      upstream,
    );
    const rejected = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'GET' }),
      { ...env, ...allBindings(limiter) },
      upstream,
    );

    expect(response.status).toBe(200);
    expect(rejected.status).toBe(405);
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('does not count a cross-origin POST against the budget', async () => {
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    const response = await handleDevEdgeRequest(
      new Request(`${PUBLIC}/api/v1/auth/login`, {
        method: 'POST',
        headers: { origin: 'https://evil.example.test' },
        body: '{}',
      }),
      { ...env, AUTH_LOGIN_RATE_LIMITER: limiter },
      vi.fn(),
    );

    expect(response.status).toBe(403);
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it.each(AUTH_PATHS)('fails closed with JSON 500 for %s when the binding is missing', async (path) => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}' }),
      withLimiter(path, undefined),
      upstream,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      status: 500,
      message: 'The DEV edge is not configured.',
    });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('leaves non-auth API paths working when the auth limiter bindings are missing', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok', data: [] }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/users/customers'),
      {
        ...env,
        AUTH_RATE_LIMITER: undefined,
        AUTH_LOGIN_RATE_LIMITER: undefined,
        AUTH_SIGNUP_RATE_LIMITER: undefined,
      },
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('fails closed with JSON 503 when the limiter throws, without contacting the Gateway', async () => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      {
        ...env,
        AUTH_LOGIN_RATE_LIMITER: {
          limit: async () => {
            throw new Error('binding unavailable');
          },
        },
      },
      upstream,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: 503,
      message: 'The rate limiter is unavailable.',
    });
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('DEV same-origin edge auth POST rate limit budgets', () => {
  const AUTH_PATHS = Object.keys(BINDING_FOR_PATH);

  it.each(AUTH_PATHS)('consults only the binding that owns %s', async (path) => {
    const bindings = {
      AUTH_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
      AUTH_LOGIN_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
      AUTH_SIGNUP_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    };
    await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}' }),
      { ...env, ...bindings },
      async () => json(200, { status: 200, message: 'ok' }),
    );

    const owner = BINDING_FOR_PATH[path]!;
    for (const name of Object.keys(bindings) as AuthLimiterBinding[]) {
      expect(bindings[name].limit).toHaveBeenCalledTimes(name === owner ? 1 : 0);
    }
  });

  it('keeps budgets independent: an exhausted login budget does not limit signup', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/carelog/registration', { method: 'POST', body: '{}' }),
      withLimiter('/api/v1/auth/login', { limit: async () => ({ success: false }) }),
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('keeps budgets independent: an exhausted signup budget does not limit login', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/login', { method: 'POST', body: '{}' }),
      withLimiter('/api/v1/auth/carelog/registration', {
        limit: async () => ({ success: false }),
      }),
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('fails closed only for the path whose binding is missing', async () => {
    const upstream = vi.fn(async () => json(200, { status: 200, message: 'ok' }));
    const response = await handleDevEdgeRequest(
      browser('/api/v1/auth/refresh', { method: 'POST', body: '{}' }),
      { ...env, AUTH_LOGIN_RATE_LIMITER: undefined, AUTH_SIGNUP_RATE_LIMITER: undefined },
      upstream,
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each(AUTH_PATHS)('fails closed with JSON 503 for %s when its limiter throws', async (path) => {
    const upstream = vi.fn();
    const response = await handleDevEdgeRequest(
      browser(path, { method: 'POST', body: '{}' }),
      withLimiter(path, {
        limit: async () => {
          throw new Error('binding unavailable');
        },
      }),
      upstream,
    );

    expect(response.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('wrangler.jsonc upstream timeout', () => {
  it('sets the DEV upstream timeout to 30 s so a cold-wake first signup is not cut', () => {
    const source = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
    const json = source
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n')
      .replace(/,(\s*[}\]])/g, '$1');
    const config = JSON.parse(json) as { vars: Record<string, string> };

    expect(config.vars.UPSTREAM_TIMEOUT_MS).toBe('30000');
  });
});

describe('wrangler.jsonc auth rate limit bindings', () => {
  it('declares the per-path limits the edge expects, all on a 60 s period', async () => {
    const source = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
    // wrangler.jsonc uses full-line // comments and trailing commas; strip both before parsing.
    const json = source
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n')
      .replace(/,(\s*[}\]])/g, '$1');
    const config = JSON.parse(json) as {
      ratelimits: { name: string; simple: { limit: number; period: number } }[];
    };
    const limits = Object.fromEntries(
      config.ratelimits.map((binding) => [binding.name, binding.simple]),
    );

    expect(limits).toEqual({
      AUTH_RATE_LIMITER: { limit: 20, period: 60 },
      AUTH_LOGIN_RATE_LIMITER: { limit: 10, period: 60 },
      AUTH_SIGNUP_RATE_LIMITER: { limit: 6, period: 60 },
    });
  });
});

describe('rateLimitClientKey', () => {
  it.each([
    ['203.0.113.10', '203.0.113.10'],
    ['203.000.113.010', '203.0.113.10'],
    ['::ffff:203.0.113.10', '203.0.113.10'],
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002:0000:0000:0000:0001', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:3::1', '2001:db8:1:3::/64'],
    ['::1', '0:0:0:0::/64'],
    ['64:ff9b::198.51.100.7', '64:ff9b:0:0::/64'],
  ])('maps %s to %s', (address, key) => {
    expect(rateLimitClientKey(address)).toBe(key);
  });

  it.each([
    '',
    'not-an-ip',
    '203.0.113',
    '256.1.1.1',
    'fe80::1%eth0',
    '2001:db8::1::2',
    '2001:db8:1:2:3:4:5:6:7',
    '2001:db8:g::1',
    '::ffff:256.1.1.1',
  ])('returns null for malformed address %j', (address) => {
    expect(rateLimitClientKey(address)).toBeNull();
  });
});

describe('DEV same-origin edge wake of the stopped services', () => {
  const WAKE_URL = 'https://wake.example.test/';
  const WAKE_SECRET = 'test-only-wake-key';
  const SERVICE = 'carelog';
  const wakeEnv: DevEdgeEnv = {
    ...env,
    WAKE_URL,
    WAKE_HMAC_SECRET: WAKE_SECRET,
    WAKE_SERVICE: SERVICE,
  };
  const NOW = 1_800_000_000_000;
  const timeoutError = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const transportError = () => new TypeError('socket closed');
  const readRequest = () => browser('/api/v1/users/customers');
  const writeRequest = () => browser('/api/v1/auth/login', { method: 'POST', body: '{}' });
  const UNKNOWN_MESSAGE_PART = 'Its outcome is unknown';

  beforeEach(() => {
    resetWakeThrottleForTests();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Replaces global fetch for the wake call only. */
  function stubWake(impl: () => Promise<Response> = async () => new Response('{}', { status: 202 })) {
    const wake = vi.fn(impl);
    vi.stubGlobal('fetch', wake);
    return wake;
  }

  function logged(): string {
    return (console.info as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0])).join('\n');
  }

  describe('reads (GET) while the product is down', () => {
    it('wakes with an HMAC the wake Lambda accepts, then answers 503 with Retry-After', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => {
        throw transportError();
      });

      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('30');
      expect(await response.json()).toEqual({
        status: 503,
        message: 'The Carelog DEV server is not available right now. Retry shortly.',
      });

      expect(wake).toHaveBeenCalledTimes(1);
      const [url, init] = wake.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(WAKE_URL);
      expect(init.method).toBe('POST');
      const body = init.body as string;
      expect(JSON.parse(body)).toEqual({ service: SERVICE });
      const headers = init.headers as Record<string, string>;
      const timestamp = headers['x-wake-timestamp']!;
      expect(Math.abs(Math.floor(NOW / 1000) - Number(timestamp))).toBe(0);
      // Same construction as wake.py: HMAC-SHA256 over "<timestamp>.<raw body>", lowercase hex.
      const expected = createHmac('sha256', WAKE_SECRET).update(`${timestamp}.${body}`).digest('hex');
      expect(headers['x-wake-signature']).toBe(expected);
    });

    it('answers 503 with Retry-After for a timed-out read and still wakes', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => {
        throw timeoutError();
      });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('30');
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('wakes on a non-JSON proxy 503 and answers 503 with Retry-After', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => html(503));
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('30');
      expect(wake).toHaveBeenCalledTimes(1);
    });
  });

  describe('writes (POST) while the product is down', () => {
    it('wakes on a transport error and answers 502 with an unknown outcome and no Retry-After', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, async () => {
        throw transportError();
      });

      expect(response.status).toBe(502);
      expect(response.headers.get('retry-after')).toBeNull();
      const text = await response.text();
      expect(text).toContain(UNKNOWN_MESSAGE_PART);
      expect(text).not.toMatch(/retry|again/i);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('wakes on a timed-out POST and answers 504 with an unknown result and no Retry-After', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, async () => {
        throw timeoutError();
      });
      expect(response.status).toBe(504);
      expect(response.headers.get('retry-after')).toBeNull();
      const text = await response.text();
      expect(text).toContain('result is unknown');
      expect(text).toContain('check the current state before resubmitting');
      expect(text).not.toMatch(/retry|again/i);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('answers 504 with an unknown result for a non-JSON 504 proxy page on a write', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, async () => html(504));
      expect(response.status).toBe(504);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(await response.text()).toContain('result is unknown');
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('a timed-out POST during the throttle window still answers 504 and sends no second wake', async () => {
      const wake = stubWake();
      const failing = async () => {
        throw timeoutError();
      };
      await handleDevEdgeRequest(readRequest(), wakeEnv, failing);
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, failing);
      expect(response.status).toBe(504);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('wakes on a non-JSON 503 proxy page and gives the unknown-outcome answer', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, async () => html(503));
      expect(response.status).toBe(502);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(wake).toHaveBeenCalledTimes(1);
    });
  });

  describe('Gateway product marker', () => {
    it('a JSON 503 naming this product wakes, and a read gets the retry answer', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () =>
        json(503, { status: 503, message: 'x' }, { 'x-ranikun-upstream-unavailable': SERVICE }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('30');
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('a JSON 503 naming this product wakes on a write and gives the unknown-outcome answer', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(writeRequest(), wakeEnv, async () =>
        json(503, { status: 503, message: 'x' }, { 'x-ranikun-upstream-unavailable': SERVICE }),
      );
      expect(response.status).toBe(502);
      expect(await response.text()).toContain(UNKNOWN_MESSAGE_PART);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('a JSON 503 naming another product passes through unchanged and does not wake', async () => {
      const wake = stubWake();
      const body = { status: 503, message: 'other' };
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () =>
        json(503, body, { 'x-ranikun-upstream-unavailable': 'finance' }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(await response.json()).toEqual(body);
      expect(wake).not.toHaveBeenCalled();
    });

    it('a plain JSON 503 without the marker passes through unchanged and does not wake', async () => {
      const wake = stubWake();
      const body = { status: 503, message: 'Service busy. Retry later.' };
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => json(503, body));
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(await response.json()).toEqual(body);
      expect(wake).not.toHaveBeenCalled();
    });
  });

  describe('another product marker on a non-JSON 503', () => {
    it('does not wake this product and does not treat the page as a proxy fallback', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () =>
        new Response('<html>down</html>', {
          status: 503,
          headers: { 'content-type': 'text/html', 'x-ranikun-upstream-unavailable': 'finance' },
        }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(wake).not.toHaveBeenCalled();
    });
  });

  describe('throttle', () => {
    it('sends at most one wake per 30 s and wakes again after the window', async () => {
      const wake = stubWake();
      const failing = async () => {
        throw transportError();
      };
      await handleDevEdgeRequest(readRequest(), wakeEnv, failing);
      await handleDevEdgeRequest(readRequest(), wakeEnv, failing);
      await handleDevEdgeRequest(writeRequest(), wakeEnv, failing);
      expect(wake).toHaveBeenCalledTimes(1);

      vi.spyOn(Date, 'now').mockReturnValue(NOW + 29_999);
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, failing);
      expect(response.status).toBe(503);
      expect(wake).toHaveBeenCalledTimes(1);

      vi.spyOn(Date, 'now').mockReturnValue(NOW + 30_000);
      await handleDevEdgeRequest(readRequest(), wakeEnv, failing);
      expect(wake).toHaveBeenCalledTimes(2);
    });
  });

  describe('wake outcome observation', () => {
    it.each([
      [202, 'accepted'],
      [401, 'rejected'],
      [500, 'failed'],
    ])('logs wake HTTP %i as %s without the URL or key, and does not claim the service started', async (status, outcome) => {
      stubWake(async () => new Response('{}', { status }));
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => {
        throw transportError();
      });

      const text = await response.text();
      expect(text).not.toMatch(/started|starting/i);
      const log = logged();
      expect(log).toContain(`"outcome":"${outcome}"`);
      expect(log).toContain(`"status":${status}`);
      expect(log).not.toContain(WAKE_URL);
      expect(log).not.toContain(WAKE_SECRET);
    });

    it('logs failed when the wake call throws, without the secret or error text', async () => {
      stubWake(async () => {
        throw new Error(`connect failed for ${WAKE_SECRET}`);
      });
      const response = await handleDevEdgeRequest(readRequest(), wakeEnv, async () => {
        throw transportError();
      });
      expect(response.status).toBe(503);
      expect(logged()).toContain('"outcome":"failed"');
      expect(logged()).not.toContain(WAKE_SECRET);
      expect(await response.text()).not.toContain(WAKE_SECRET);
    });
  });

  describe('wake not configured', () => {
    it('keeps the previous 502 answer and makes no wake call', async () => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), env, async () => {
        throw transportError();
      });
      expect(response.status).toBe(502);
      expect(wake).not.toHaveBeenCalled();
    });

    it.each([
      ['a plain HTTP URL', 'http://wake.example.test/'],
      ['a URL with credentials', 'https://user:pw@wake.example.test/'],
      ['a value that is not a URL', 'not a url'],
    ])('makes no wake call for %s and keeps the 502 answer', async (_label, wakeUrl) => {
      const wake = stubWake();
      const response = await handleDevEdgeRequest(readRequest(), { ...wakeEnv, WAKE_URL: wakeUrl }, async () => {
        throw transportError();
      });
      expect(response.status).toBe(502);
      expect(wake).not.toHaveBeenCalled();
    });
  });
});
