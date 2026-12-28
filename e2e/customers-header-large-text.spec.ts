import { expect, test, type Page } from './fixtures';
import { zoomText } from './textZoom';

/**
 * RPL-624: 고객 화면 머리 줄의 "+ 고객 추가"(Add customer) 버튼이 글자 200%에서도 화면 안에 있고,
 * 글자가 잘리거나 제목과 겹치지 않으며, 누를 수 있어야 한다. 들어가지 않을 때만 버튼 글자가 두 줄이 된다.
 * 글자는 줄이거나 말줄임하지 않는다. 100% 글자와 한국어 배치는 그대로다.
 */

const CTA = '[data-customer-add-cta]';
const TITLE = '[data-customers-page] h1';

// 폭은 시험 안에서 정하므로 프로젝트마다 되풀이하지 않는다.
test.beforeEach(({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-375', `${page.viewportSize()?.width}px에서는 중복`);
});

async function useLocale(page: Page, locale: 'ko' | 'en') {
  await page.addInitScript((value) => {
    window.localStorage.setItem('carelog.language', value);
  }, locale);
}

async function openCustomers(page: Page, width: number) {
  await page.setViewportSize({ width, height: 812 });
  await page.goto('/app/customers');
  await expect(page.locator(CTA)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** 머리 줄의 제목·버튼 상자, 버튼 글자가 실제로 차지하는 범위, 눌림 여부를 잰다. */
function measureHeader(page: Page) {
  return page.evaluate(
    ({ cta, title }) => {
      const button = document.querySelector<HTMLAnchorElement>(cta)!;
      const heading = document.querySelector<HTMLElement>(title)!;
      const box = button.getBoundingClientRect();
      const head = heading.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button);
      const glyphs = [...range.getClientRects()];
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        viewport: window.innerWidth,
        button: {
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          width: box.width,
          height: box.height,
        },
        heading: { left: head.left, right: head.right, top: head.top, bottom: head.bottom },
        glyphLeft: Math.min(...glyphs.map((g) => g.left)),
        glyphRight: Math.max(...glyphs.map((g) => g.right)),
        lines: new Set(glyphs.map((g) => Math.round(g.top))).size,
        clipped: button.scrollWidth - button.clientWidth,
        reachable: top !== null && button.contains(top),
        href: button.getAttribute('href'),
        titleOverlap:
          box.left < head.right &&
          head.left < box.right &&
          box.top < head.bottom &&
          head.top < box.bottom,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    },
    { cta: CTA, title: TITLE },
  );
}

const cases = [
  { locale: 'en', width: 320 },
  { locale: 'en', width: 344 },
  { locale: 'en', width: 360 },
  { locale: 'en', width: 375 },
  { locale: 'ko', width: 320 },
  { locale: 'ko', width: 375 },
] as const;

for (const { locale, width } of cases) {
  test(`${locale} ${width}px at 200% text: add-customer button stays on screen, whole and reachable`, async ({
    page,
  }) => {
    await useLocale(page, locale);
    await openCustomers(page, width);
    const size = await zoomText(page, 2, `${TITLE}`);
    expect(size.after).toBe(size.before * 2);

    const m = await measureHeader(page);
    expect(m.button.left, 'button left edge').toBeGreaterThanOrEqual(0);
    expect(m.button.right, 'button right edge').toBeLessThanOrEqual(width + 0.5);
    expect(m.glyphLeft, 'glyph left').toBeGreaterThanOrEqual(m.button.left - 0.5);
    expect(m.glyphRight, 'glyph right').toBeLessThanOrEqual(m.button.right + 0.5);
    expect(m.clipped).toBeLessThanOrEqual(0);
    expect(m.titleOverlap, 'title and button overlap').toBe(false);
    expect(m.heading.right).toBeLessThanOrEqual(width + 0.5);
    expect(m.button.width).toBeGreaterThanOrEqual(44);
    expect(m.button.height).toBeGreaterThanOrEqual(44);
    expect(m.reachable).toBe(true);
    expect(m.href).toBe('/app/customers/new');
    expect(m.pageOverflow).toBeLessThanOrEqual(0);
  });
}

test('en 375px at 100% text keeps the add-customer button on one line at its usual size', async ({
  page,
}) => {
  await useLocale(page, 'en');
  await openCustomers(page, 375);
  const m = await measureHeader(page);
  expect(m.lines).toBe(1);
  expect(m.button.height).toBeLessThanOrEqual(46);
  expect(m.button.right).toBeLessThanOrEqual(375 + 0.5);
  expect(m.titleOverlap).toBe(false);
});
