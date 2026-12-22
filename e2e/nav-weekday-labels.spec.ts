import { expect, test, type Page } from './fixtures';
import { zoomText } from './textZoom';

/** RPL-624: 좌측 레일 이름과 주간 띠 요일 이름이 잘리거나 서로 겹치지 않는다. */

const FULL = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHORT = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const WEEKDAY = '[data-week-strip] button > span:first-child';

// 폭은 시험 안에서 정하므로 프로젝트마다 되풀이하지 않는다.
test.beforeEach(({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-375', `${page.viewportSize()?.width}px에서는 중복`);
});

async function useLocale(page: Page, locale: 'ko' | 'en') {
  await page.addInitScript((value) => {
    window.localStorage.setItem('carelog.language', value);
  }, locale);
}

async function openSchedule(page: Page, width: number, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto('/app/schedule');
  await expect(page.locator('[data-week-strip] button')).toHaveCount(7);
  await page.evaluate(() => document.fonts.ready);
}

/** 이름 글자가 실제로 차지하는 자리(칸이 아니라 글자 범위)를 잰다. */
function measureWeekdays(page: Page) {
  return page.locator(WEEKDAY).evaluateAll((names) => {
    const boxes = names.map((name) => {
      const range = document.createRange();
      range.selectNodeContents(name);
      return range.getBoundingClientRect();
    });
    const buttons = names.map((name) => name.parentElement!.getBoundingClientRect());
    return {
      labels: names.map((name) => name.textContent),
      minGap: Math.min(...boxes.slice(1).map((box, index) => box.left - boxes[index]!.right)),
      firstLeft: boxes[0]!.left,
      lastRight: boxes.at(-1)!.right,
      rows: new Set(buttons.map((box) => box.top)).size,
      minWidth: Math.min(...buttons.map((box) => box.width)),
      minHeight: Math.min(...buttons.map((box) => box.height)),
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      stripOverflow: (() => {
        const strip = document.querySelector('[data-week-strip]')!;
        return strip.scrollWidth - strip.clientWidth;
      })(),
    };
  });
}

for (const width of [768, 1024, 1180, 1440]) {
  test(`side rail shows every English label in full at ${width}px`, async ({ page }) => {
    await useLocale(page, 'en');
    await page.setViewportSize({ width, height: 900 });
    // 현재 위치 이름은 굵어서 가장 넓다. 고객 화면에서 'Customers'가 굵은 상태를 잰다.
    await page.goto('/app/customers');
    const rail = page.locator('[data-side-navigation]');
    await expect(rail.getByRole('link', { name: 'Customers', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.evaluate(() => document.fonts.ready);
    expect((await rail.boundingBox())!.width).toBe(80);

    const labels = await rail.locator('a > span').evaluateAll((spans) =>
      spans.map((span) => ({
        text: span.textContent,
        // scrollWidth는 정수로 반올림되므로 글자 범위의 실제 폭으로 비교한다.
        hidden: (() => {
          const range = document.createRange();
          range.selectNodeContents(span);
          return range.getBoundingClientRect().width - span.getBoundingClientRect().width;
        })(),
        clipped: span.scrollWidth - span.clientWidth,
      })),
    );
    expect(labels.map(({ text }) => text)).toEqual(['Schedule', 'Customers', 'Account']);
    for (const label of labels) {
      expect(label.hidden, label.text ?? '').toBeLessThanOrEqual(0.01);
      expect(label.clipped, label.text ?? '').toBeLessThanOrEqual(0);
    }
  });
}

for (const width of [320, 360, 375, 412, 768, 1440]) {
  test(`English weekday names shorten only when they do not fit at ${width}px`, async ({
    page,
  }) => {
    await useLocale(page, 'en');
    await openSchedule(page, width);
    expect((await measureWeekdays(page)).labels).toEqual(FULL);

    const size = await zoomText(page, 2, WEEKDAY);
    expect(size.after).toBe(size.before * 2);

    const expected = width < 412 ? SHORT : FULL;
    await expect(page.locator(WEEKDAY)).toHaveText(expected);
    const zoomed = await measureWeekdays(page);
    expect(zoomed.minGap).toBeGreaterThan(0);
    expect(zoomed.firstLeft).toBeGreaterThanOrEqual(0);
    expect(zoomed.lastRight).toBeLessThanOrEqual(width);
    expect(zoomed.rows).toBe(1);
    expect(zoomed.minWidth).toBeGreaterThanOrEqual(44);
    expect(zoomed.minHeight).toBeGreaterThanOrEqual(44);
    expect(zoomed.pageOverflow).toBeLessThanOrEqual(0);
    expect(zoomed.stripOverflow).toBeLessThanOrEqual(0);

    // 읽어 주는 이름, 선택 표시는 두 글자 표기와 무관하게 그대로다.
    const tuesday = page.locator('[data-week-strip] [data-date-key="2026-08-11"]');
    await expect(tuesday).toHaveAttribute('aria-label', /^Tue 11, Today/);
    await expect(tuesday).toHaveAttribute('aria-current', 'date');
  });
}

test('weekday names follow width changes and keep the tab order', async ({ page }) => {
  await useLocale(page, 'en');
  await openSchedule(page, 768);
  await zoomText(page, 2, WEEKDAY);
  await expect(page.locator(WEEKDAY)).toHaveText(FULL);
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(page.locator(WEEKDAY)).toHaveText(SHORT);

  await page.locator('[data-week-strip] button').first().focus();
  for (let index = 1; index < 7; index += 1) {
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-week-strip] button').nth(index)).toBeFocused();
  }

  await page.setViewportSize({ width: 768, height: 900 });
  await expect(page.locator(WEEKDAY)).toHaveText(FULL);
});

test('Korean weekday names stay single letters without overlap at 200% text', async ({ page }) => {
  await useLocale(page, 'ko');
  await openSchedule(page, 320);
  const size = await zoomText(page, 2, WEEKDAY);
  expect(size.after).toBe(size.before * 2);
  const result = await measureWeekdays(page);
  expect(result.labels).toEqual(['월', '화', '수', '목', '금', '토', '일']);
  expect(result.minGap).toBeGreaterThan(0);
  expect(result.pageOverflow).toBeLessThanOrEqual(0);
});
