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

it('tells the user that a re-save of unchanged input is not saved twice (network/protocol save failure)', () => {
  // 같은 본문은 같은 Idempotency-Key로 재전송되어 서버가 중복 저장을 막는다(idempotency.ts). 문구가 이 동작과 맞아야 한다.
  expect(MESSAGES.ko.carelog.network).toBe(
    '저장 결과를 확인하지 못했어요. 입력은 그대로 있어요. 같은 내용으로 다시 저장해도 두 번 저장되지 않아요.',
  );
  expect(MESSAGES.ko.carelog.protocol).toBe(MESSAGES.ko.carelog.network);
  expect(MESSAGES.en.carelog.network).toBe(
    'We could not confirm whether the save went through. Your input is still here. Saving the same content again will not save it twice.',
  );
  expect(MESSAGES.en.carelog.protocol).toBe(MESSAGES.en.carelog.network);
});
