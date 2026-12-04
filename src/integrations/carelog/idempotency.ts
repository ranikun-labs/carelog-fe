import { CarelogHttpError } from '@/integrations/carelog/errors';
import type { CarelogHttpClient, CarelogRequestOptions } from '@/integrations/carelog/httpClient';

/**
 * Idempotency-Key 생성·재사용 규칙 (RPL-255, D7).
 * - 같은 본문으로 재제출(5xx·네트워크 실패 뒤)이면 같은 키를 쓴다.
 * - 본문이 바뀌면 새 키. 성공 뒤와 400·409 뒤에도 새 키.
 * 키는 메모리에만 둔다(스토리지 저장 금지).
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

export interface IdempotencySlot {
  /** 같은 본문이 대기 중이면 같은 키, 아니면 새 키. */
  keyFor: (body: unknown) => string;
  /** 키를 폐기한다(성공, 400, 409). */
  release: () => void;
}

/** 포트 인스턴스당 한 건(폼 제출 한 번)의 대기 키를 기억한다. */
export function createIdempotencySlot(): IdempotencySlot {
  let pending: { fingerprint: string; key: string } | undefined;
  return {
    keyFor(body) {
      const fingerprint = JSON.stringify(body) ?? '';
      if (pending && pending.fingerprint === fingerprint) return pending.key;
      const key = createIdempotencyKey();
      pending = { fingerprint, key };
      return key;
    },
    release() {
      pending = undefined;
    },
  };
}

/** 키를 붙여 POST하고, 결과가 확정된 응답(성공·400·409)에서만 키를 폐기한다. */
export async function postWithIdempotencyKey<T>(
  client: CarelogHttpClient,
  path: string,
  body: unknown,
  slot: IdempotencySlot,
): Promise<T> {
  const options: CarelogRequestOptions = {
    headers: { 'Idempotency-Key': slot.keyFor(body) },
  };
  try {
    const result = await client.post<T>(path, body, options);
    slot.release();
    return result;
  } catch (error) {
    if (error instanceof CarelogHttpError && (error.status === 400 || error.status === 409)) {
      slot.release();
    }
    throw error;
  }
}
