import { describe, expect, it, vi } from 'vitest';
import { CarelogHttpError, CarelogNetworkError } from '@/integrations/carelog/errors';
import { createSaveAttempt, postWithIdempotencyKey } from '@/integrations/carelog/idempotency';

// 키 소유자 = 저장 시도(폼) 회귀 테스트 (RPL-255 독립 검수 3회차 MAJOR).
// 이전 설계(포트 전역 본문 지문 Map)는 "재시도"와 "같은 본문의 새 등록"을 구분하지 못했다.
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

const body = { customerId: 'c1', scheduledAt: '2026-12-05T10:00:00Z', descriptor: '상담' };

function setup() {
  const post = vi.fn();
  const client = { get: vi.fn(), post, patch: vi.fn() };
  const send = (attempt: ReturnType<typeof createSaveAttempt>, payload: unknown = body) =>
    attempt.run(payload, (idempotencyKey) =>
      postWithIdempotencyKey(client, '/events', payload, { idempotencyKey }),
    );
  const keys = () => post.mock.calls.map(keyOf);
  return { client, post, send, keys };
}

describe('Idempotency-Key owned by a save attempt (form)', () => {
  it('① same form: resubmit after a network failure reuses the key', async () => {
    const { post, send, keys } = setup();
    post.mockRejectedValueOnce(new CarelogNetworkError('network')).mockResolvedValue({ ok: true });
    const form = createSaveAttempt();
    await expect(send(form)).rejects.toThrow();
    await send(form);
    expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('② same form: body change after 5xx issues a new key', async () => {
    const { post, send, keys } = setup();
    post.mockRejectedValueOnce(new CarelogHttpError(503, {})).mockResolvedValue({ ok: true });
    const form = createSaveAttempt();
    await expect(send(form)).rejects.toThrow();
    await send(form, { ...body, descriptor: '치료' });
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('③ success then the same body again is a new registration with a new key (3rd-review false success)', async () => {
    const hung = deferred<unknown>();
    const { post, send, keys } = setup();
    post.mockReturnValueOnce(hung.promise).mockResolvedValue({ ok: true });
    // A: 응답이 끝나지 않는 같은 본문 요청(다른 폼).
    const hungA = send(createSaveAttempt()).catch(() => undefined);
    // B 성공 후 같은 폼에서 같은 본문으로 새 일정 C 등록.
    const form = createSaveAttempt();
    await send(form);
    await send(form);
    const [keyA, keyB, keyC] = keys();
    expect(keyB).not.toBe(keyA);
    expect(keyC).not.toBe(keyB);
    expect(keyC).not.toBe(keyA);
    hung.reject(new CarelogNetworkError('late'));
    await hungA;
  });

  it.each([400, 409])('④ new key for the same body after HTTP %i', async (status) => {
    const { post, send, keys } = setup();
    post.mockRejectedValueOnce(new CarelogHttpError(status, {})).mockResolvedValue({ ok: true });
    const form = createSaveAttempt();
    await expect(send(form)).rejects.toThrow();
    await send(form);
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('⑤ two forms (customer-detail inline, schedule) with the same body never share a key', async () => {
    const { post, send, keys } = setup();
    post.mockRejectedValue(new CarelogNetworkError('network'));
    const inlineForm = createSaveAttempt();
    const scheduleForm = createSaveAttempt();
    await expect(send(inlineForm)).rejects.toThrow();
    await expect(send(scheduleForm)).rejects.toThrow();
    await expect(send(inlineForm)).rejects.toThrow();
    expect(keys()[1]).not.toBe(keys()[0]);
    expect(keys()[2]).toBe(keys()[0]);
  });

  it('⑥ keeps the key after 404 (unresolved, unchanged behavior)', async () => {
    const { post, send, keys } = setup();
    post.mockRejectedValueOnce(new CarelogHttpError(404, {})).mockResolvedValue({ ok: true });
    const form = createSaveAttempt();
    await expect(send(form)).rejects.toThrow();
    await send(form);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('reset() starts a new attempt (a new inline form was opened)', async () => {
    const { post, send, keys } = setup();
    post.mockRejectedValue(new CarelogHttpError(503, {}));
    const form = createSaveAttempt();
    await expect(send(form)).rejects.toThrow();
    form.reset();
    await expect(send(form)).rejects.toThrow();
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('a port call without a caller key gets a fresh key each time (no port-level state)', async () => {
    const { client, post, keys } = setup();
    post.mockResolvedValue({ ok: true });
    await postWithIdempotencyKey(client, '/events', body);
    await postWithIdempotencyKey(client, '/events', body);
    expect(keys()[1]).not.toBe(keys()[0]);
  });
});
