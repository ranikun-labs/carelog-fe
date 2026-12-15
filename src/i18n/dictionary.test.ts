import { MESSAGES } from '@/i18n/dictionary';

function keys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    keys(child, prefix ? `${prefix}.${key}` : key),
  );
}

it('keeps ko and en dictionary shapes aligned', () => {
  expect(keys(MESSAGES.ko)).toEqual(keys(MESSAGES.en));
});

/**
 * 전제: "같은 내용으로 다시 저장해도 두 번 저장되지 않아요"(carelog.network·carelog.protocol)는
 * 같은 키로 재전송되거나, 덮어쓰기(PATCH)·상태 전이 검사로 중복이 생기지 않는 저장 경로에서만 써야 한다.
 * - 생성(POST): 같은 본문은 같은 Idempotency-Key로 재전송된다(idempotency.ts).
 * - 수정(PATCH): 덮어쓰기라 같은 값을 다시 보내도 중복 행이 생기지 않는다.
 * - 발생 처리(/occur): 서버가 상태 전이를 검사한다(#82 검수 근거).
 * 키도 덮어쓰기도 상태 검사도 없는 경로(예: 일정 취소의 /cancel)에는 이 문구를 쓰지 않는다.
 * 5xx(carelog.server)는 이 문구를 쓰지 않는다: 저장 여부를 단정할 수 없고, 다시 저장하기 전에 최신 상태를 먼저 확인하게 한다.
 */
it('tells the user that a re-save of unchanged input is not saved twice (network/protocol save failure)', () => {
  expect(MESSAGES.ko.carelog.network).toBe(
    '저장 결과를 확인하지 못했어요. 입력은 그대로 있어요. 같은 내용으로 다시 저장해도 두 번 저장되지 않아요.',
  );
  expect(MESSAGES.ko.carelog.protocol).toBe(MESSAGES.ko.carelog.network);
  expect(MESSAGES.en.carelog.network).toBe(
    'We could not confirm whether the save went through. Your input is still here. Saving the same content again will not save it twice.',
  );
  expect(MESSAGES.en.carelog.protocol).toBe(MESSAGES.en.carelog.network);
});

it('keeps the 5xx save copy result-unconfirmed and never claims a re-save is safe', () => {
  expect(MESSAGES.ko.carelog.server).toBe(
    '서버 오류로 저장 결과를 확인하지 못했어요. 입력은 그대로 있어요. 다시 저장하기 전에 최신 상태를 먼저 확인해 주세요.',
  );
  expect(MESSAGES.en.carelog.server).toBe(
    'The server returned an error, so we could not confirm whether the save went through. Your input is still here. Check the latest state before saving again.',
  );
  for (const text of [MESSAGES.ko.carelog.server, MESSAGES.en.carelog.server]) {
    expect(text).not.toMatch(/두 번|안전|not save|safe|twice|보존/);
  }
});

it('keeps the load-failure 5xx copy separate from the save copy', () => {
  expect(MESSAGES.ko.carelog.loadServer).toBe('서비스가 잠시 응답하지 않아요. 데이터는 보존돼요.');
  expect(MESSAGES.en.carelog.loadServer).toBe(
    'The service is unavailable for a moment. Your data is preserved.',
  );
  expect(MESSAGES.ko.carelog.server).not.toBe(MESSAGES.ko.carelog.loadServer);
});
