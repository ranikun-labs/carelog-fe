import { describe, expect, it, vi } from 'vitest';

import { createSaveAttempt } from '@/integrations/carelog/idempotency';
import { createCarelogCustomerPort } from '@/integrations/carelog/customerPort';
import { CarelogHttpError, CarelogNetworkError } from '@/integrations/carelog/errors';
import { createCarelogHttpClient } from '@/integrations/carelog/httpClient';

describe('Carelog Customer port', () => {
  it('uses server publicId as the FE identity and keeps organization/workspace out of the DTO', async () => {
    const client = {
      get: vi.fn().mockResolvedValue([
        {
          publicId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
          displayName: ' 고객 ',
          customerMemo: null,
        },
      ]),
      post: vi.fn(),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerPort(client);

    await expect(port.list()).resolves.toEqual([
      { id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', displayName: '고객' },
    ]);
    expect(client.get).toHaveBeenCalledWith('/api/v1/users/customers');
  });

  it('reconciles create and edit from server responses, including explicit memo clear', async () => {
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue({
        publicId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
        displayName: '새 고객',
        customerMemo: null,
      }),
      patch: vi.fn().mockResolvedValue({
        publicId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
        displayName: '새 고객',
        customerMemo: '',
      }),
    };
    const port = createCarelogCustomerPort(client);
    const created = await port.create({ displayName: '새 고객' });
    const current = { ...created, customerMemo: '기존 메모' };
    const edited = await port.edit(created.id, current, {
      displayName: '새 고객',
      customerMemo: '   ',
    });

    expect(created.id).toBe('6ba7b810-9dad-11d1-80b4-00c04fd430c8');
    expect(edited).toEqual({ id: created.id, displayName: '새 고객' });
    expect(client.post).toHaveBeenCalledWith(
      '/api/v1/users/customers',
      { displayName: '새 고객', customerMemo: null },
      { headers: { 'Idempotency-Key': expect.any(String) } },
    );
    expect(client.patch).toHaveBeenCalledWith(
      '/api/v1/users/customers/6ba7b810-9dad-11d1-80b4-00c04fd430c8',
      {
        customerMemo: '',
      },
    );
  });

  it('reads back edited name and memo with mocked HTTP (no real server)', async () => {
    const customerId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
    const before = {
      publicId: customerId,
      displayName: '기존 고객',
      customerMemo: '기존 메모',
    };
    const after = {
      publicId: customerId,
      displayName: '수정 고객',
      customerMemo: '수정 메모',
    };
    const mockedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 200, message: 'ok', data: before }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 200, message: 'ok', data: after }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 200, message: 'ok', data: after }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const client = createCarelogHttpClient({
      baseUrl: 'https://carelog.example.test',
      fetchImpl: mockedFetch,
      sessionProvider: { getAccessToken: () => 'test-access-token' },
    });
    const port = createCarelogCustomerPort(client);

    const current = await port.get(customerId);
    const edited = await port.edit(customerId, current, {
      displayName: '수정 고객',
      customerMemo: '수정 메모',
    });
    const readBack = await port.get(customerId);

    expect(edited).toEqual({ id: customerId, displayName: '수정 고객', customerMemo: '수정 메모' });
    expect(readBack).toEqual(edited);
    expect(mockedFetch).toHaveBeenCalledTimes(3);
    expect(mockedFetch).toHaveBeenNthCalledWith(
      2,
      `https://carelog.example.test/api/v1/users/customers/${customerId}`,
      expect.objectContaining({
        method: 'PATCH',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test-access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ displayName: '수정 고객', customerMemo: '수정 메모' }),
      }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      3,
      `https://carelog.example.test/api/v1/users/customers/${customerId}`,
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('Carelog Customer create Idempotency-Key (RPL-255)', () => {
  const created = {
    publicId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
    displayName: '새 고객',
    customerMemo: null,
  };
  const keyOf = (call: unknown[]) =>
    (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

  it('reuses the key when the same body is resubmitted after 5xx or a network failure', async () => {
    const client = {
      get: vi.fn(),
      post: vi
        .fn()
        .mockRejectedValueOnce(new CarelogHttpError(503, {}))
        .mockRejectedValueOnce(new CarelogNetworkError('network'))
        .mockResolvedValueOnce(created),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));

    await expect(submit({ displayName: '새 고객' })).rejects.toThrow();
    await expect(submit({ displayName: '새 고객' })).rejects.toThrow();
    await submit({ displayName: '새 고객' });

    const keys = client.post.mock.calls.map(keyOf);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('uses a new key when the body changes after a failure', async () => {
    const client = {
      get: vi.fn(),
      post: vi
        .fn()
        .mockRejectedValueOnce(new CarelogHttpError(500, {}))
        .mockResolvedValueOnce(created),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));

    await expect(submit({ displayName: '새 고객' })).rejects.toThrow();
    await submit({ displayName: '다른 고객' });

    expect(keyOf(client.post.mock.calls[1])).not.toBe(keyOf(client.post.mock.calls[0]));
  });

  it('uses a new key for the next submission after success', async () => {
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue(created),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));

    await submit({ displayName: '새 고객' });
    await submit({ displayName: '새 고객' });

    expect(keyOf(client.post.mock.calls[1])).not.toBe(keyOf(client.post.mock.calls[0]));
  });

  it.each([400, 409])('uses a new key for the same body after HTTP %i', async (status) => {
    const client = {
      get: vi.fn(),
      post: vi
        .fn()
        .mockRejectedValueOnce(new CarelogHttpError(status, {}))
        .mockResolvedValueOnce(created),
      patch: vi.fn(),
    };
    const port = createCarelogCustomerPort(client);
    // 키 소유자 = 폼의 저장 시도. 테스트는 폼 하나(시도 하나)를 흉내 낸다.
    const attempt = createSaveAttempt();
    const submit = (input: Parameters<typeof port.create>[0]) =>
      attempt.run(input, (idempotencyKey) => port.create(input, { idempotencyKey }));

    await expect(submit({ displayName: '새 고객' })).rejects.toThrow();
    await submit({ displayName: '새 고객' });

    expect(keyOf(client.post.mock.calls[1])).not.toBe(keyOf(client.post.mock.calls[0]));
  });

  it('sends the Idempotency-Key header on the real HTTP client path', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 201, message: 'created', data: created }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const client = createCarelogHttpClient({ baseUrl: 'https://carelog.test', fetchImpl });
    const port = createCarelogCustomerPort(client);

    await port.create({ displayName: '새 고객' });

    const init = fetchImpl.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
