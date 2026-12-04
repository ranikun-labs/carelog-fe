import { CarelogHttpError } from '@/integrations/carelog/errors';
import type { CarelogHttpClient, CarelogRequestOptions } from '@/integrations/carelog/httpClient';

/**
 * Idempotency-Key 생성기 (RPL-255, D7). 키 재사용 규칙은 createSaveAttempt가 소유한다.
 * 키는 메모리에만 둔다(스토리지·로그 저장 금지).
 */
export function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  // randomUUID needs a secure context; fall back to random bytes in plain-HTTP dev.
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 포트 create 호출자가 넘기는 옵션. 키 소유자는 저장 시도(폼)다. */
export interface IdempotentCreateOptions {
  idempotencyKey?: string;
}

/** 결과가 확정된 실패인지(400·409). 성공도 확정이다. 그 밖(5xx·네트워크·404 등)은 미확정. */
export function isConfirmedFailure(error: unknown): boolean {
  return error instanceof CarelogHttpError && (error.status === 400 || error.status === 409);
}

/**
 * 저장 시도(save attempt) 하나가 키를 소유한다. 폼 인스턴스마다 하나를 만들고 메모리에만 둔다.
 * - 시도가 없으면 새 키를 발급한다.
 * - 직전 결과가 미확정이고 본문이 같으면 같은 키를 재사용한다(재시도). 본문이 바뀌면 새 키.
 * - 응답이 확정(성공·400·409)되면 시도를 폐기한다 → 다음 제출은 새 키(새 등록).
 * 한 폼 안의 이중 제출은 제출 중 비활성·저장 세션 잠금이 막으므로 진행 중 카운터를 두지 않는다.
 */
export interface SaveAttempt {
  run: <T>(body: unknown, send: (idempotencyKey: string) => Promise<T>) => Promise<T>;
  /** 새 폼을 열 때 등: 이전 시도를 버린다. */
  reset: () => void;
}

export function createSaveAttempt(): SaveAttempt {
  let current: { key: string; fingerprint: string } | null = null;
  const fingerprintOf = (body: unknown): string => JSON.stringify(body) ?? '';
  return {
    async run(body, send) {
      const fingerprint = fingerprintOf(body);
      if (current === null || current.fingerprint !== fingerprint) {
        current = { key: createIdempotencyKey(), fingerprint };
      }
      const attempt = current;
      const discard = () => {
        if (current === attempt) current = null;
      };
      try {
        const result = await send(attempt.key);
        discard();
        return result;
      } catch (error) {
        if (isConfirmedFailure(error)) discard();
        throw error;
      }
    },
    reset() {
      current = null;
    },
  };
}

/** 호출자가 준 키(없으면 새 키)를 붙여 POST한다. 포트는 키 상태를 갖지 않는다. */
export async function postWithIdempotencyKey<T>(
  client: CarelogHttpClient,
  path: string,
  body: unknown,
  options?: IdempotentCreateOptions,
): Promise<T> {
  const requestOptions: CarelogRequestOptions = {
    headers: { 'Idempotency-Key': options?.idempotencyKey ?? createIdempotencyKey() },
  };
  return client.post<T>(path, body, requestOptions);
}
