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

  it('화면 전환 키프레임은 transform·opacity만 쓴다', () => {
    for (const name of ['route-enter-fade', 'route-enter-forward', 'route-enter-back']) {
      const start = globalsCss.indexOf(`@keyframes ${name} {`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const end = globalsCss.indexOf('\n}\n', start);
      const block = globalsCss.slice(start, end);
      const properties = [...block.matchAll(/^\s+([a-z-]+):/gm)].map((match) => match[1]);
      for (const property of properties) {
        expect(['opacity', 'transform'], `${name}:${property}`).toContain(property);
      }
    }
  });

  it('화면 전환 클래스 시간은 탭 200·앞으로 200·뒤로 120·감소 120이다', () => {
    expect(durationsMs(ruleBody('.route-enter-tab'))).toEqual([200]);
    expect(durationsMs(ruleBody('.route-enter-forward'))).toEqual([200]);
    expect(durationsMs(ruleBody('.route-enter-back'))).toEqual([120]);
    expect(durationsMs(ruleBody('.route-enter-reduced'))).toEqual([120]);
    expect(durationsMs(ruleBody('.route-enter-initial'))).toEqual([200]);
  });

  it('전역 기본 전환 시간(transition-colors 등)은 120ms 이하다', () => {
    const match = globalsCss.match(/--default-transition-duration:\s*(\d+)ms/);
    expect(match, '--default-transition-duration').not.toBeNull();
    expect(Number(match?.[1])).toBeLessThanOrEqual(120);
  });
});
