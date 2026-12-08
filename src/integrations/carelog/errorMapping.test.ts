import { describe, expect, it } from 'vitest';

import {
  CarelogHttpError,
  CarelogNetworkError,
  CarelogProtocolError,
} from '@/integrations/carelog/errors';
import {
  classifyCarelogError,
  getCarelogCancelMessageKey,
  getCarelogLoadMessageKey,
  getCarelogMessageKey,
  toAuthFailure,
} from '@/integrations/carelog/errorMapping';

describe('Carelog error classification', () => {
  it.each([
    [400, 'VALIDATION'],
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [500, 'SERVER'],
    [503, 'SERVER'],
  ] as const)('classifies HTTP %s by status', (status, expected) => {
    expect(classifyCarelogError(new CarelogHttpError(status))).toBe(expected);
  });

  it('keeps network and protocol failures distinct and only auth-bound failures cross the AuthPort seam', () => {
    expect(classifyCarelogError(new CarelogNetworkError('offline'))).toBe('NETWORK');
    expect(classifyCarelogError(new CarelogProtocolError('malformed'))).toBe('PROTOCOL');
    expect(toAuthFailure(new CarelogHttpError(401))).toEqual({ kind: 'UNAUTHORIZED' });
    expect(toAuthFailure(new CarelogHttpError(403))).toEqual({ kind: 'FORBIDDEN' });
    expect(toAuthFailure(new CarelogHttpError(409))).toBeUndefined();
  });
});

describe('Carelog 5xx message keys by path', () => {
  // 5xx는 결과 미확인(design-system §3.6)이다. 저장 경로에서 "저장 안 됨"이나 "다시 저장해도 안전"을 쓰지 않는다.
  it('save paths use the result-unconfirmed server key, not a load key', () => {
    expect(getCarelogMessageKey(new CarelogHttpError(500))).toBe('carelog.server');
  });

  it('load paths keep the data-preserved copy, which does not describe a save', () => {
    expect(getCarelogLoadMessageKey(new CarelogHttpError(503))).toBe('carelog.loadServer');
  });

  it('cancel path uses the status-check copy for 5xx, because cancel has no idempotency key', () => {
    expect(getCarelogCancelMessageKey(new CarelogHttpError(500))).toBe('carelog.cancelUnconfirmed');
  });

  it('does not change non-5xx keys', () => {
    expect(getCarelogLoadMessageKey(new CarelogNetworkError('offline'))).toBe(
      'carelog.loadNetwork',
    );
    expect(getCarelogMessageKey(new CarelogNetworkError('offline'))).toBe('carelog.network');
    expect(getCarelogCancelMessageKey(new CarelogNetworkError('offline'))).toBe(
      'carelog.cancelUnconfirmed',
    );
  });
});
