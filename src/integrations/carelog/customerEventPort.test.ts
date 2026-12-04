import { describe, expect, it, vi } from 'vitest';

import type { CustomerEvent } from '@/domain/customerEvent';
import { CarelogHttpError } from '@/integrations/carelog/errors';
import { createSaveAttempt } from '@/integrations/carelog/idempotency';
import {
  createCarelogCustomerEventPort,
  createCustomerHistoryQuery,
  createCustomerUpcomingQuery,
  createScheduleQuery,
} from '@/integrations/carelog/customerEventPort';

const customerId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const eventId = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const planned: CustomerEvent = {
  id: eventId,
  customerId,
  status: 'PLANNED',
  scheduledAt: '2026-08-20T10:00:00+09:00',
  descriptor: '상담',
};

describe('Carelog CustomerEvent port', () => {
  it('builds bounded schedule and customer queries', () => {
    expect(
      createScheduleQuery({ from: '2026-08-17T00:00:00+09:00', to: '2026-08-24T00:00:00+09:00' }),
    ).toEqual({
      from: '2026-08-17T00:00:00+09:00',
      to: '2026-08-24T00:00:00+09:00',
      limit: 100,
    });
    expect(
      createCustomerUpcomingQuery(customerId, {
        from: '2026-08-17T00:00:00+09:00',
        to: '2026-11-17T00:00:00+09:00',
      }),
    ).toMatchObject({ customerId, limit: 100 });
    expect(createCustomerHistoryQuery(customerId)).toEqual({ customerId, limit: 50 });
  });

  it('uses a mocked HTTP client to check bounded URLs, wire mapping, and lifecycle requests', async () => {
    const client = {
      get: vi
        .fn()
        .mockResolvedValue([
          { ...planned, scheduledAt: planned.scheduledAt, occurredAt: null, note: null },
        ]),
      post: vi
        .fn()
        .mockResolvedValueOnce({
          ...planned,
          status: 'OCCURRED',
          occurredAt: '2026-08-20T10:30:00+09:00',
          note: null,
        })
        .mockResolvedValueOnce({ ...planned, status: 'CANCELLED', occurredAt: null, note: null }),
      patch: vi
        .fn()
        .mockResolvedValue({ ...planned, descriptor: null, occurredAt: null, note: null }),
    };
    const port = createCarelogCustomerEventPort(client);
    const range = { from: '2026-08-17T00:00:00+09:00', to: '2026-08-24T00:00:00+09:00' };

    await port.list(createCustomerUpcomingQuery(customerId, range));
    await port.edit(planned, { descriptor: '   ' });
    await port.occur(eventId, '2026-08-20T10:30:00+09:00');
    await port.cancel(eventId);

    expect(client.get).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/customer-events?limit=100&customerId='),
    );
    expect(client.patch).toHaveBeenCalledWith(`/api/v1/customer-events/${eventId}`, {
      descriptor: null,
    });
    expect(client.post).toHaveBeenNthCalledWith(
      1,
      '/api/v1/customer-events/6ba7b811-9dad-11d1-80b4-00c04fd430c8/occur',
      {
        occurredAt: '2026-08-20T10:30:00+09:00',
      },
    );
    expect(client.post).toHaveBeenNthCalledWith(
      2,
      '/api/v1/customer-events/6ba7b811-9dad-11d1-80b4-00c04fd430c8/cancel',
    );
  });

  it('binds event management to mocked HTTP requests using canonical time fields', async () => {
    const rescheduled: CustomerEvent = {
      ...planned,
      scheduledAt: '2026-08-22T11:30:00+09:00',
    };
    const occurred: CustomerEvent = {
      ...planned,
      status: 'OCCURRED',
      occurredAt: '2026-08-22T11:45:00+09:00',
    };
    const editedOccurrence: CustomerEvent = {
      ...occurred,
      occurredAt: '2026-08-22T11:50:00+09:00',
    };
    const cancelled: CustomerEvent = { ...planned, status: 'CANCELLED' };
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValueOnce(occurred).mockResolvedValueOnce(cancelled),
      patch: vi.fn().mockResolvedValueOnce(rescheduled).mockResolvedValueOnce(editedOccurrence),
    };
    const port = createCarelogCustomerEventPort(client);

    await port.edit(planned, { scheduledAt: rescheduled.scheduledAt });
    await port.edit(occurred, { occurredAt: editedOccurrence.occurredAt });
    await port.occur(eventId, occurred.occurredAt);
    await port.cancel(eventId);

    expect(client.patch).toHaveBeenNthCalledWith(1, `/api/v1/customer-events/${eventId}`, {
      scheduledAt: rescheduled.scheduledAt,
    });
    expect(client.patch).toHaveBeenNthCalledWith(2, `/api/v1/customer-events/${eventId}`, {
      occurredAt: editedOccurrence.occurredAt,
    });
    expect(client.post).toHaveBeenNthCalledWith(1, `/api/v1/customer-events/${eventId}/occur`, {
      occurredAt: occurred.occurredAt,
    });
    expect(client.post).toHaveBeenNthCalledWith(2, `/api/v1/customer-events/${eventId}/cancel`);
  });

  it('does not send a reschedule when a local-offset edit preserves the server instant', async () => {
    const serverEvent: CustomerEvent = {
      ...planned,
      scheduledAt: '2026-08-20T01:00:00Z',
    };
    const client = {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn().mockResolvedValue({ ...serverEvent, note: '수정 메모' }),
    };
    const port = createCarelogCustomerEventPort(client);

    await port.edit(serverEvent, {
      scheduledAt: '2026-08-20T10:00:00+09:00',
      note: '수정 메모',
    });

    expect(client.patch).toHaveBeenCalledWith(`/api/v1/customer-events/${eventId}`, {
      note: '수정 메모',
    });
  });

  it('rejects unbounded or partial ranges before making an HTTP request', async () => {
    const client = { get: vi.fn(), post: vi.fn(), patch: vi.fn() };
    const port = createCarelogCustomerEventPort(client);

    await expect(port.list({ limit: 100 })).rejects.toThrow(/bounded|customer-scoped/);
    await expect(port.list({ from: '2026-08-17T00:00:00+09:00', limit: 100 })).rejects.toThrow(
      /both from and to/,
    );
    expect(client.get).not.toHaveBeenCalled();
  });
});

describe('Carelog CustomerEvent create Idempotency-Key (RPL-255)', () => {
  it('sends an Idempotency-Key header on create and keeps it for a same-body retry', async () => {
    const client = {
      get: vi.fn(),
      post: vi
        .fn()
        .mockRejectedValueOnce(new CarelogHttpError(500, {}))
        .mockResolvedValueOnce(planned),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerEventPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));
    const input = {
      status: 'PLANNED' as const,
      customerId,
      scheduledAt: '2026-08-20T10:00:00+09:00',
    };

    await expect(submit(input)).rejects.toThrow();
    await submit(input);

    const keyOf = (call: unknown[]) =>
      (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    expect(keyOf(client.post.mock.calls[0])).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(client.post.mock.calls[1])).toBe(keyOf(client.post.mock.calls[0]));
  });

  // 지문 Map 대신 폼(저장 시도)별 키: 두 폼 중 A 성공이 B의 미확정 키를 지우지 않는다(중복 방지 의도 유지).
  it('keeps each form attempt key separate: A success does not drop B pending key', async () => {
    const pending: Array<{ resolve: (v: CustomerEvent) => void; reject: (e: unknown) => void }> =
      [];
    const client = {
      get: vi.fn(),
      post: vi.fn().mockImplementation(
        () =>
          new Promise<CustomerEvent>((resolve, reject) => {
            pending.push({ resolve, reject });
          }),
      ),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerEventPort(client);
    const submitWith =
      (attempt: ReturnType<typeof createSaveAttempt>) =>
      (input: Parameters<typeof port.create>[0]) =>
        attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));
    const submitA = submitWith(createSaveAttempt());
    const submitB = submitWith(createSaveAttempt());
    const inputA = {
      status: 'PLANNED' as const,
      customerId,
      scheduledAt: '2026-08-20T10:00:00+09:00',
    };
    const inputB = {
      status: 'PLANNED' as const,
      customerId,
      scheduledAt: '2026-08-21T10:00:00+09:00',
    };
    const keyOf = (call: unknown[]) =>
      (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

    const promiseB = submitB(inputB);
    const promiseA = submitA(inputA);
    expect(client.post).toHaveBeenCalledTimes(2);
    const keyB = keyOf(client.post.mock.calls[0]);
    const keyA = keyOf(client.post.mock.calls[1]);
    expect(keyA).not.toBe(keyB);

    // A succeeds first, then B's network attempt fails.
    pending[1].resolve(planned);
    await promiseA;
    pending[0].reject(new TypeError('network error'));
    await expect(promiseB).rejects.toThrow('network error');

    // B's same-body retry must reuse its original key, not mint a new one.
    const retryB = submitB(inputB);
    expect(client.post).toHaveBeenCalledTimes(3);
    expect(keyOf(client.post.mock.calls[2])).toBe(keyB);
    expect(client.post.mock.calls[2][0]).toBe('/api/v1/customer-events');
    pending[2].resolve(planned);
    await retryB;
  });

  it('issues a new key when the body changes after a failed attempt', async () => {
    const client = { get: vi.fn(), patch: vi.fn(), post: vi.fn() };
    const port = createCarelogCustomerEventPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));
    const inputX = {
      status: 'PLANNED' as const,
      customerId,
      scheduledAt: '2026-08-20T10:00:00+09:00',
    };
    const inputY = { ...inputX, scheduledAt: '2026-08-22T10:00:00+09:00' };
    const keyOf = (call: unknown[]) =>
      (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

    client.post.mockRejectedValueOnce(new CarelogHttpError(500, {}));
    await expect(submit(inputX)).rejects.toThrow();
    client.post.mockResolvedValueOnce(planned);
    await submit(inputY);

    expect(client.post.mock.calls[1][0]).toBe('/api/v1/customer-events');
    expect(client.post.mock.calls[1][1]).toMatchObject({ customerId, status: 'PLANNED' });
    expect(keyOf(client.post.mock.calls[1])).not.toBe(keyOf(client.post.mock.calls[0]));
  });

  it.each([
    ['성공', 'success'],
    ['400', 400],
    ['409', 409],
  ] as const)('issues a new key on the next submit after %s', async (_label, outcome) => {
    const client = { get: vi.fn(), patch: vi.fn(), post: vi.fn() };
    const port = createCarelogCustomerEventPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));
    const input = {
      status: 'PLANNED' as const,
      customerId,
      scheduledAt: '2026-08-20T10:00:00+09:00',
    };
    const keyOf = (call: unknown[]) =>
      (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

    if (outcome === 'success') {
      client.post.mockResolvedValueOnce(planned);
      await submit(input);
    } else {
      client.post.mockRejectedValueOnce(new CarelogHttpError(outcome, {}));
      await expect(submit(input)).rejects.toThrow();
    }
    client.post.mockResolvedValueOnce(planned);
    await submit(input);

    expect(client.post).toHaveBeenCalledTimes(2);
    expect(client.post.mock.calls[1][0]).toBe('/api/v1/customer-events');
    expect(client.post.mock.calls[1][1]).toMatchObject({ customerId, status: 'PLANNED' });
    expect(keyOf(client.post.mock.calls[1])).not.toBe(keyOf(client.post.mock.calls[0]));
  });
});
