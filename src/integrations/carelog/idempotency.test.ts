import { describe, expect, it, vi } from 'vitest';
import { CarelogHttpError, CarelogNetworkError } from '@/integrations/carelog/errors';
import { createIdempotencySlot, postWithIdempotencyKey } from '@/integrations/carelog/idempotency';

// 같은 본문 동시 요청(겹침) 시 키 생애주기 회귀 테스트 (RPL-255 독립 검수 2회차 MAJOR).
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const keyOf = (call: unknown[]) =>
  (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

describe('Idempotency-Key with overlapping same-body requests', () => {
  const body = { customerId: 'c1', scheduledAt: '2026-12-05T10:00:00Z', descriptor: '상담' };

  function setup() {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const post = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue({ ok: true });
    const client = { get: vi.fn(), post, patch: vi.fn() };
    const slot = createIdempotencySlot();
    const send = () => postWithIdempotencyKey(client, '/events', body, slot);
    return { first, second, post, send };
  }

  it('keeps the shared key when the first succeeds and the overlapping second loses its response', async () => {
    const { first, second, post, send } = setup();
    const a = send();
    const b = send();
    first.resolve({ ok: true });
    await a;
    second.reject(new CarelogNetworkError('network'));
    await expect(b).rejects.toThrow();

    await send();

    const keys = post.mock.calls.map(keyOf);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('issues a new key when the last overlapping result is a confirmed success on the same key', async () => {
    const { first, second, post, send } = setup();
    const a = send();
    const b = send();
    second.reject(new CarelogHttpError(503, {}));
    await expect(b).rejects.toThrow();
    first.resolve({ ok: true });
    await a;

    await send();

    const keys = post.mock.calls.map(keyOf);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('issues a new key after both overlapping same-body requests succeed', async () => {
    const { first, second, post, send } = setup();
    const a = send();
    const b = send();
    first.resolve({ ok: true });
    second.resolve({ ok: true });
    await Promise.all([a, b]);

    await send();

    const keys = post.mock.calls.map(keyOf);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('keeps the key after 404 (unchanged behavior)', async () => {
    const post = vi
      .fn()
      .mockRejectedValueOnce(new CarelogHttpError(404, {}))
      .mockResolvedValue({ ok: true });
    const client = { get: vi.fn(), post, patch: vi.fn() };
    const slot = createIdempotencySlot();
    await expect(postWithIdempotencyKey(client, '/e', body, slot)).rejects.toThrow();
    await postWithIdempotencyKey(client, '/e', body, slot);
    expect(keyOf(post.mock.calls[1])).toBe(keyOf(post.mock.calls[0]));
  });
});
