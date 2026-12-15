import { AUTH_ERROR_KIND, type AuthFailure } from '@/auth/authTypes';
import {
  CarelogHttpError,
  CarelogNetworkError,
  CarelogProtocolError,
  getCarelogHttpStatus,
} from '@/integrations/carelog/errors';

export type CarelogFailureCode =
  | 'VALIDATION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SERVER'
  | 'NETWORK'
  | 'PROTOCOL'
  | 'CONFIGURATION'
  | 'UNKNOWN';

export type CarelogMessageKey =
  | 'carelog.validation'
  | 'carelog.unauthorized'
  | 'carelog.forbidden'
  | 'carelog.notFound'
  | 'carelog.conflict'
  | 'carelog.server'
  | 'carelog.network'
  | 'carelog.protocol'
  | 'carelog.loadNetwork'
  | 'carelog.loadProtocol'
  | 'carelog.loadServer'
  | 'carelog.cancelUnconfirmed'
  | 'carelog.configuration'
  | 'carelog.unknown';

export function classifyCarelogError(error: unknown): CarelogFailureCode {
  const status = getCarelogHttpStatus(error);
  if (status !== undefined) {
    if (status === 400) return 'VALIDATION';
    if (status === 401) return 'UNAUTHORIZED';
    if (status === 403) return 'FORBIDDEN';
    if (status === 404) return 'NOT_FOUND';
    if (status === 409) return 'CONFLICT';
    if (status >= 500) return 'SERVER';
    return 'UNKNOWN';
  }
  if (error instanceof CarelogNetworkError) return 'NETWORK';
  if (error instanceof CarelogProtocolError) return 'PROTOCOL';
  if (error instanceof CarelogHttpError) return 'UNKNOWN';
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { kind?: unknown }).kind === 'CONFIGURATION'
  ) {
    return 'CONFIGURATION';
  }
  return 'UNKNOWN';
}

export function toAuthFailure(error: unknown): AuthFailure | undefined {
  const code = classifyCarelogError(error);
  if (code === 'UNAUTHORIZED') return { kind: AUTH_ERROR_KIND.UNAUTHORIZED };
  if (code === 'FORBIDDEN') return { kind: AUTH_ERROR_KIND.FORBIDDEN };
  if (code === 'SERVER') return { kind: AUTH_ERROR_KIND.SERVER };
  if (code === 'NETWORK') return { kind: AUTH_ERROR_KIND.NETWORK };
  return undefined;
}

/** 저장·동작 실패용. 네트워크·응답 오류는 결과가 확정되지 않았을 수 있어 "저장 결과 확인" 문구를 쓴다. */
export function getCarelogMessageKey(error: unknown): CarelogMessageKey {
  switch (classifyCarelogError(error)) {
    case 'VALIDATION':
      return 'carelog.validation';
    case 'UNAUTHORIZED':
      return 'carelog.unauthorized';
    case 'FORBIDDEN':
      return 'carelog.forbidden';
    case 'NOT_FOUND':
      return 'carelog.notFound';
    case 'CONFLICT':
      return 'carelog.conflict';
    case 'SERVER':
      return 'carelog.server';
    case 'NETWORK':
      return 'carelog.network';
    case 'PROTOCOL':
      return 'carelog.protocol';
    case 'CONFIGURATION':
      return 'carelog.configuration';
    case 'UNKNOWN':
      return 'carelog.unknown';
  }
}

/**
 * 조회 실패용. 저장 결과와 무관하므로 "불러오지 못했어요" 문구를 쓴다.
 * 5xx는 저장용 `carelog.server`("저장 결과를 확인하지 못했어요")를 쓰면 안 된다. 조회에는 저장이 없으므로 별도 키를 쓴다.
 * 나머지 코드는 저장용과 같다.
 */
export function getCarelogLoadMessageKey(error: unknown): CarelogMessageKey {
  switch (classifyCarelogError(error)) {
    case 'NETWORK':
      return 'carelog.loadNetwork';
    case 'PROTOCOL':
      return 'carelog.loadProtocol';
    case 'SERVER':
      return 'carelog.loadServer';
    default:
      return getCarelogMessageKey(error);
  }
}

/**
 * 일정 취소 실패용. 취소는 입력이 없는 상태 변경이라, 결과가 확정되지 않은 오류(네트워크·응답 오류·5xx)는
 * 저장 문구 대신 상태 확인 문구를 쓴다. 취소 경로에는 Idempotency-Key가 없어 "다시 저장" 안내를 붙이지 않는다.
 */
export function getCarelogCancelMessageKey(error: unknown): CarelogMessageKey {
  const code = classifyCarelogError(error);
  if (code === 'NETWORK' || code === 'PROTOCOL' || code === 'SERVER') {
    return 'carelog.cancelUnconfirmed';
  }
  return getCarelogMessageKey(error);
}
