import globalsCss from '@/styles/globals.css?raw';

/** 선택자 블록 하나의 본문을 꺼낸다. 없으면 null. */
function ruleBody(selector: string): string | null {
  const start = globalsCss.indexOf(`${selector} {`);
  if (start < 0) return null;
  const open = globalsCss.indexOf('{', start);
  const close = globalsCss.indexOf('}', open);
  return globalsCss.slice(open + 1, close);
}

function durationsMs(body: string | null): number[] {
  if (!body) return [];
  return [...body.matchAll(/(\d+)ms/g)].map((match) => Number(match[1]));
}

describe('움직임 시간 (motion.md §1.2 감소 모드 120ms 이하)', () => {
  it('패널·확인창 감소 모드(data-motion=fade)는 등장·퇴장 모두 120ms 이하다', () => {
    for (const selector of [
      "[data-motion='fade'][data-motion-state='enter']",
      "[data-motion='fade'][data-motion-state='exit']",
      "dialog[data-motion='fade'][data-motion-state='enter']::backdrop",
      "dialog[data-motion='fade'][data-motion-state='exit']::backdrop",
    ]) {
      const values = durationsMs(ruleBody(selector));
      expect(values, selector).toEqual([120]);
    }
  });

  it('저장 알림 감소 모드 등장(fade-in)은 120ms 이하다', () => {
    expect(durationsMs(ruleBody('.event-saved-notice-fade-in'))).toEqual([120]);
    expect(durationsMs(ruleBody('.event-saved-notice-fade-out'))).toEqual([120]);
  });
});
