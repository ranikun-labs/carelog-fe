import { expect, test, type Page } from './fixtures';
import { zoomText } from './textZoom';

/**
 * RPL-624: 폰 하단 내비의 글자를 200%로 키워도 이름끼리 겹치거나 잘리지 않고, 세 메뉴 모두 누를 수 있다.
 * 글자 크기는 px 토큰이므로 zoomText로 화면에 그려진 글자 크기·줄 높이를 함께 키운다(루트만 키우면 안 커진다).
 * 평소(글자 100%)에는 한 줄 세 칸 그대로이고, 이름이 칸에 안 들어갈 때만 계정 칸이 다음 줄로 넘어간다.
 */

const NAV = '[data-bottom-navigation]:visible';
const LABEL = 'a > span:last-child';
const PROBE = `[data-bottom-navigation] ${LABEL}`;

// 폭은 시험 안에서 정하므로 프로젝트마다 되풀이하지 않는다.
test.beforeEach(({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-375', `${page.viewportSize()?.width}px에서는 중복`);
});

async function useLocale(page: Page, locale: 'ko' | 'en') {
  await page.addInitScript((value) => {
    window.localStorage.setItem('carelog.language', value);
  }, locale);
}

async function open(page: Page, width: number, path: string) {
  await page.setViewportSize({ width, height: 812 });
  await page.goto(path);
  await expect(page.locator(NAV).getByRole('link')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
}

/** 각 메뉴의 링크 상자, 이름 글자가 실제로 차지하는 범위, 눌림 여부를 잰다. */
function measureNav(page: Page) {
  return page.locator(NAV).evaluate((nav, label) => {
    const links = [...nav.querySelectorAll<HTMLAnchorElement>('a')];
    const items = links.map((link) => {
      const text = link.querySelector<HTMLElement>(label)!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const glyphs = range.getBoundingClientRect();
      const box = link.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        name: text.textContent,
        box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
        glyphs: { left: glyphs.left, right: glyphs.right, top: glyphs.top, bottom: glyphs.bottom },
        width: box.width,
        height: box.height,
        reachable: top !== null && link.contains(top),
        clipped: text.scrollWidth - text.clientWidth,
        current: link.getAttribute('aria-current'),
        bold: getComputedStyle(text).fontWeight,
      };
    });
    const overlaps: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i]!.glyphs;
        const b = items[j]!.glyphs;
        const sideBySide = a.left < b.right && b.left < a.right;
        const stacked = a.top < b.bottom && b.top < a.bottom;
        if (sideBySide && stacked) overlaps.push(`${items[i]!.name}/${items[j]!.name}`);
      }
    }
    const navBox = nav.getBoundingClientRect();
    const host = (nav.previousElementSibling as HTMLElement).getBoundingClientRect();
    return {
      items,
      overlaps,
      rows: new Set(items.map((item) => Math.round(item.box.top))).size,
      navHeight: navBox.height,
      navTop: navBox.top,
      hostBottom: host.bottom,
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      viewport: window.innerWidth,
    };
  }, LABEL);
}

const cases = [
  { locale: 'en', width: 320, single: false },
  { locale: 'en', width: 344, single: false },
  { locale: 'en', width: 360, single: false },
  { locale: 'en', width: 375, single: true },
  { locale: 'en', width: 390, single: false },
  { locale: 'en', width: 412, single: false },
  { locale: 'ko', width: 320, single: true },
  { locale: 'ko', width: 375, single: true },
] as const;

for (const { locale, width, single } of cases) {
  test(`${locale} ${width}px at 200% text: no overlap, clipping or unreachable menu`, async ({
    page,
  }) => {
    await useLocale(page, locale);
    await open(page, width, '/app/schedule');
    const size = await zoomText(page, 2, PROBE);
    expect(size.after).toBe(size.before * 2);

    const m = await measureNav(page);
    expect(m.items.map((item) => item.name)).toHaveLength(3);
    expect(m.overlaps).toEqual([]);
    for (const item of m.items) {
      expect(item.clipped, item.name ?? '').toBeLessThanOrEqual(0);
      expect(item.glyphs.left, item.name ?? '').toBeGreaterThanOrEqual(item.box.left - 0.5);
      expect(item.glyphs.right, item.name ?? '').toBeLessThanOrEqual(item.box.right + 0.5);
      expect(item.box.left, item.name ?? '').toBeGreaterThanOrEqual(0);
      expect(item.box.right, item.name ?? '').toBeLessThanOrEqual(width + 0.5);
      expect(item.width, item.name ?? '').toBeGreaterThanOrEqual(44);
      expect(item.height, item.name ?? '').toBeGreaterThanOrEqual(44);
      expect(item.reachable, item.name ?? '').toBe(true);
    }
    expect(m.pageOverflow).toBeLessThanOrEqual(0);
    if (single) expect(m.rows).toBe(1);
    // 내비는 본문 아래에 붙고, 본문 영역은 내비 위에서 끝난다(가려지는 본문 없음).
    expect(m.hostBottom).toBeLessThanOrEqual(m.navTop + 0.5);
  });
}

test('en 320px 200% keeps the selected Customers label bold and every name whole', async ({
  page,
}) => {
  await useLocale(page, 'en');
  await open(page, 320, '/app/customers');
  await zoomText(page, 2, PROBE);
  const m = await measureNav(page);
  const current = m.items.find((item) => item.current === 'page');
  expect(current?.name).toBe('Customers');
  expect(current?.bold).toBe('700');
  expect(m.overlaps).toEqual([]);
  for (const item of m.items) expect(item.clipped, item.name ?? '').toBeLessThanOrEqual(0);
});

test('100% text keeps three equal cells and the current one-row height', async ({ page }) => {
  await useLocale(page, 'en');
  await open(page, 320, '/app/schedule');
  const m = await measureNav(page);
  expect(m.rows).toBe(1);
  for (const item of m.items) expect(Math.abs(item.width - 320 / 3)).toBeLessThanOrEqual(1);
  expect(m.navHeight).toBeGreaterThanOrEqual(56);
  expect(m.navHeight).toBeLessThanOrEqual(60);
});

test.describe('screenshots for the RPL-624 report', () => {
  test.use({ deviceScaleFactor: 2 });

  test('save English 320px 200% screenshot when RPL624_SHOT_DIR is set', async ({ page }) => {
    const dir = process.env.RPL624_SHOT_DIR;
    test.skip(!dir, 'RPL624_SHOT_DIR가 없으면 캡처하지 않는다');
    await useLocale(page, 'en');
    await open(page, 320, '/app/schedule');
    await zoomText(page, 2, PROBE);
    await page.screenshot({ path: `${dir}/${process.env.RPL624_SHOT_NAME ?? 'shot'}.png` });
  });
});
