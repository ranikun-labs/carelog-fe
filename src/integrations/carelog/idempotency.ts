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

/** 한 요청이 잡은 키. 응답이 오면 확정(confirmed) 여부와 함께 정확히 한 번 settle한다. */
export interface IdempotencyLease {
  key: string;
  /** confirmed=true: 성공·400·409(결과 확정). false: 5xx·네트워크·404 등(서버 상태 미확정). */
  settle: (confirmed: boolean) => void;
}

export interface IdempotencySlot {
  /** 같은 본문의 키가 살아 있으면 그 키를 공유하고, 없으면 새 키를 만든다. */
  acquire: (body: unknown) => IdempotencyLease;
}

interface FingerprintEntry {
  key: string;
  /** 이 키로 아직 응답을 기다리는 요청 수. */
  inFlight: number;
  /** 마지막으로 끝난 요청의 결과가 미확정이면 true. 키를 유지해야 재제출이 같은 키를 쓴다. */
  unresolved: boolean;
}

/**
 * 포트 인스턴스당 본문 지문(fingerprint)별로 키를 기억한다. 메모리 전용.
 * 같은 본문의 동시 요청은 같은 키·진행 상태를 공유하며, 진행 중 요청이 모두 끝나고
 * 마지막 결과가 확정일 때만 키를 폐기한다. 확정 응답이 먼저 와도 다른 요청이 남아 있으면
 * 키를 지우지 않는다(그 요청이 응답을 잃으면 같은 키로 재제출해야 중복 생성이 없다).
 */
export function createIdempotencySlot(): IdempotencySlot {
  const entries = new Map<string, FingerprintEntry>();
  const fingerprintOf = (body: unknown): string => JSON.stringify(body) ?? '';
  return {
    acquire(body) {
      const fingerprint = fingerprintOf(body);
      let entry = entries.get(fingerprint);
      if (entry === undefined) {
        entry = { key: createIdempotencyKey(), inFlight: 0, unresolved: false };
        entries.set(fingerprint, entry);
      }
      entry.inFlight += 1;
      const owned = entry;
      let settled = false;
      return {
        key: owned.key,
        settle(confirmed) {
          if (settled) return;
          settled = true;
          owned.inFlight -= 1;
          owned.unresolved = !confirmed;
          // 자신이 쓴 키 항목만, 진행 중 요청이 없고 결과가 확정일 때만 제거한다.
          if (owned.inFlight === 0 && !owned.unresolved && entries.get(fingerprint) === owned) {
            entries.delete(fingerprint);
          }
        },
      };
    },
  };
}

/** 키를 붙여 POST하고, 결과가 확정된 응답(성공·400·409)으로 settle한다. */
export async function postWithIdempotencyKey<T>(
  client: CarelogHttpClient,
  path: string,
  body: unknown,
  slot: IdempotencySlot,
): Promise<T> {
  const lease = slot.acquire(body);
  const options: CarelogRequestOptions = {
    headers: { 'Idempotency-Key': lease.key },
  };
  try {
    const result = await client.post<T>(path, body, options);
    lease.settle(true);
    return result;
  } catch (error) {
    const confirmed =
      error instanceof CarelogHttpError && (error.status === 400 || error.status === 409);
    lease.settle(confirmed);
    throw error;
  }
}
