import type { Page } from '@playwright/test';

/**
 * 글자만 확대(기기의 글자 크기 설정과 같은 효과). 글자 크기 토큰이 px이라 루트 글자 크기만 키우면
 * 글자가 커지지 않으므로, 화면에 그려진 글자 크기·줄 높이를 직접 곱한다.
 * 실제로 커졌는지는 호출부가 반환값(확대 전후 px)으로 먼저 확인한다.
 */
export async function zoomText(page: Page, factor: number, probeSelector: string) {
  return page.evaluate(
    ({ scale, selector }) => {
      const probe = document.querySelector<HTMLElement>(selector);
      if (!probe) throw new Error(`글자 크기를 잴 요소가 없음: ${selector}`);
      const before = parseFloat(getComputedStyle(probe).fontSize);
      // 상속으로 두 번 곱해지지 않게 먼저 모두 읽고 나서 쓴다.
      const targets = [...document.querySelectorAll<HTMLElement>('body *')].map((element) => {
        const style = getComputedStyle(element);
        return {
          element,
          size: parseFloat(style.fontSize),
          lineHeight: parseFloat(style.lineHeight),
        };
      });
      for (const { element, size, lineHeight } of targets) {
        element.style.fontSize = `${size * scale}px`;
        if (Number.isFinite(lineHeight)) element.style.lineHeight = `${lineHeight * scale}px`;
      }
      return { before, after: parseFloat(getComputedStyle(probe).fontSize) };
    },
    { scale: factor, selector: probeSelector },
  );
}
