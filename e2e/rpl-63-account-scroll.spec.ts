import { expect, test, type Page } from './fixtures';
import { zoomText } from './textZoom';

/**
 * RPL-63: 계정 화면은 작은 화면(320×568)과 큰 글자에서도 맨 아래 로그아웃 버튼까지 닿아야 한다.
 * 본문이 자기 스크롤 영역에서 움직이고, 라디오에 초점이 가도 앱 껍데기(루트)는 위로 밀리지 않는다.
 * 글자 200%는 zoomText로 화면에 그려진 글자 크기·줄 높이를 키운다(bottom-navigation-text-scale과 같은 방식).
 */

const LOGOUT = { ko: '로그아웃', en: 'Log out' } as const;
const DARK_RADIO = 'input[name="app-theme"][value="dark"]';
// 초점이 가면 브라우저가 스크롤할 수 있는 앱 껍데기 조상들. 어느 하나라도 움직이면 앱 전체가 밀린 것이다.
const APP_ROOTS = [
  '[data-app-shell]',
  '[data-app-host]',
  '[data-app-content]',
  '[data-adaptive-host]',
  '[data-adaptive-main]',
  '[data-adaptive-pane="master"]',
];

const cases = [
  { locale: 'en', scale: 2 },
  { locale: 'ko', scale: 2 },
  { locale: 'en', scale: 1 },
  { locale: 'ko', scale: 1 },
] as const;

async function open(
  page: Page,
  locale: 'ko' | 'en',
  scale: number,
  size = { width: 320, height: 568 },
) {
  await page.addInitScript((value) => {
    window.localStorage.setItem('carelog.language', value);
  }, locale);
  await page.setViewportSize(size);
  await page.goto('/app/settings');
  await expect(page.getByRole('button', { name: LOGOUT[locale], exact: true })).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  if (scale !== 1) {
    const size = await zoomText(page, scale, 'h1');
    expect(size.after).toBe(size.before * scale);
  }
}

/** 로그아웃 버튼 위치와, 하단 메뉴 위에서 실제로 눌리는지(다른 요소에 가려지지 않는지)를 잰다. */
function readLogout(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true }).evaluate((button) => {
    const box = button.getBoundingClientRect();
    const nav = [...document.querySelectorAll<HTMLElement>('[data-bottom-navigation]')].find(
      (element) => element.getClientRects().length > 0,
    );
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      top: box.top,
      bottom: box.bottom,
      navTop: nav?.getBoundingClientRect().top ?? window.innerHeight,
      viewport: window.innerHeight,
      covered: !(hit && button.contains(hit)),
    };
  });
}

function expectReachable(state: Awaited<ReturnType<typeof readLogout>>) {
  expect(state.top).toBeGreaterThanOrEqual(0);
  expect(state.bottom).toBeLessThanOrEqual(Math.min(state.navTop, state.viewport) + 0.5);
  expect(state.covered).toBe(false);
}

function readAppRoots(page: Page) {
  return page.evaluate(
    (roots) =>
      roots.map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        return { selector, scrollTop: element?.scrollTop ?? null };
      }),
    APP_ROOTS,
  );
}

for (const { locale, scale } of cases) {
  test(`${locale} 320x568 ${scale * 100}% text: Tab from the theme radio reaches log out without moving the app root`, async ({
    page,
  }) => {
    await open(page, locale, scale);
    const logout = page.getByRole('button', { name: LOGOUT[locale], exact: true });

    await page.locator(DARK_RADIO).focus();
    // 라디오 초점만으로 앱 껍데기가 위로 밀리면 안 된다(RPL-63 완료 기준 3).
    expect((await readAppRoots(page)).filter((root) => root.scrollTop !== 0)).toEqual([]);

    for (
      let press = 0;
      press < 8 && !(await logout.evaluate((el) => el === document.activeElement));
      press += 1
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(logout).toBeFocused();
    expectReachable(await readLogout(page, LOGOUT[locale]));
    expect((await readAppRoots(page)).filter((root) => root.scrollTop !== 0)).toEqual([]);
  });
}

test('en 320x568 200% text: wheel scroll brings log out above the bottom menu', async ({
  page,
}) => {
  await open(page, 'en', 2);
  await page.mouse.move(160, 250);
  await page.mouse.wheel(0, 1500);
  await expect
    .poll(async () => {
      const state = await readLogout(page, LOGOUT.en);
      return state.bottom <= Math.min(state.navTop, state.viewport) + 0.5 && !state.covered;
    })
    .toBe(true);
  expectReachable(await readLogout(page, LOGOUT.en));
  expect((await readAppRoots(page)).filter((root) => root.scrollTop !== 0)).toEqual([]);
});

// 내용이 화면보다 짧아 남는 높이가 있으면 본문 행이 늘어나 버튼 높이와 섹션 간격이 벌어진다(RPL-63 리뷰).
// 375×812는 남는 높이가 없어 수정 전에도 통과하고, 375×1000은 남는 높이가 있어 수정 전에 실패한다.
for (const size of [
  { width: 375, height: 812 },
  { width: 375, height: 1000 },
]) {
  test(`en 375x${size.height} 100% text: log out keeps control height and section spacing do not stretch`, async ({
    page,
  }) => {
    await open(page, 'en', 1, size);
    const logout = await page.getByRole('button', { name: LOGOUT.en, exact: true }).boundingBox();
    expect(logout).not.toBeNull();
    expect(logout!.height).toBeLessThanOrEqual(50);
    const gap = await page.evaluate(() => {
      const labels = document.querySelectorAll('[data-locale-option]');
      const headings = document.querySelectorAll('[data-adaptive-pane="master"] h2');
      const lastLabel = labels[labels.length - 1]!.getBoundingClientRect();
      const themeHeading = headings[1]!.getBoundingClientRect();
      return themeHeading.top - lastLabel.bottom;
    });
    // gap-8(32px) 간격에 2px 여유만 허용한다.
    expect(gap).toBeLessThanOrEqual(34);
  });
}
