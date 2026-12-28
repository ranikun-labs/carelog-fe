import { expect, test, useEmptyApplicationSeed, type Page } from './fixtures';
import { zoomText } from './textZoom';

/**
 * RPL-670: 작은 화면(320px)과 글자 확대에서 생기는 접근성 결함 4건의 재현·회귀 테스트.
 * 1) 계정 화면: Tab으로 언어·테마 라디오에 초점이 가도 하단 고정 메뉴가 라벨을 가리지 않아야 한다.
 * 2) 일정 추가: 긴 고객 이름이 글자 200%에서 잘리지 않고 줄바꿈되어야 한다.
 * 3) 작은 화면: 예정 시각 입력 칸에 초점이 가도 하단 고정 메뉴가 가리지 않아야 한다.
 * 4) 영어 320px: "Add first customer" 버튼이 화면 밖으로 나가지 않아야 한다.
 */

const SMALL = { width: 320, height: 568 } as const;
const SHORT = { width: 320, height: 480 } as const;
const TALL = { width: 375, height: 812 } as const;
const LONG_NAME =
  '정말로 아주 긴 고객 성명 김철수홍길동이순신최영희박지성테스트용고객입니다가나다라마바사';
async function openWithLocale(
  page: Page,
  locale: 'ko' | 'en',
  size: { width: number; height: number },
) {
  await page.addInitScript((value) => {
    window.localStorage.setItem('carelog.language', value);
  }, locale);
  await page.setViewportSize(size);
}

/** 요소의 위치와, 요소 중심점이 실제로 그 요소(또는 자손)에 맞닿는지, 하단 고정 메뉴 윗변을 잰다. */
function readCover(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const nav = [...document.querySelectorAll<HTMLElement>('[data-bottom-navigation]')].find(
        (item) => item.getClientRects().length > 0,
      );
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        top: box.top,
        bottom: box.bottom,
        navTop: nav?.getBoundingClientRect().top ?? window.innerHeight,
        covered: !(hit && (element === hit || element.contains(hit))),
      };
    });
}

/** 글자 확대 전에 화면의 제목이 실제로 그려졌는지 기다린다(goto 직후에는 앱이 아직 그리지 않았을 수 있다). */
async function waitForHeading(page: Page) {
  await expect(page.locator('h1').first()).toBeVisible();
}

async function zoomWhenReady(page: Page, scale: number) {
  await waitForHeading(page);
  return zoomText(page, scale, 'h1');
}

function expectVisibleAboveNav(state: Awaited<ReturnType<typeof readCover>>) {
  expect(state.bottom, '요소 아랫변이 하단 메뉴 윗변보다 위여야 한다').toBeLessThanOrEqual(
    state.navTop + 0.5,
  );
  expect(state.covered, '요소 중심이 다른 요소에 가려지면 안 된다').toBe(false);
}

/** Tab을 눌러 대상 라디오까지 이동한다. 실제 키보드 이동으로 초점을 옮겨 브라우저의 스크롤 동작을 그대로 쓴다. */
async function tabUntil(page: Page, selector: string, limit = 40) {
  const target = page.locator(selector);
  for (let press = 0; press < limit; press += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test.describe('계정 화면 Tab 이동 시 라디오가 하단 메뉴에 가려지지 않는다', () => {
  for (const locale of ['ko', 'en'] as const) {
    for (const scale of [1, 2] as const) {
      for (const size of [SMALL, SHORT]) {
        test(`${locale} ${size.width}x${size.height} ${scale * 100}%: Tab 이동으로 언어·테마 라디오에 닿아도 라벨이 하단 메뉴 위에 있다`, async ({
          page,
        }) => {
          await openWithLocale(page, locale, size);
          await page.goto('/app/settings');
          await page.evaluate(() => document.fonts.ready);
          await waitForHeading(page);
          if (scale !== 1) await zoomWhenReady(page, scale);
          // 처음부터 Tab으로 이동한다. 라디오 묶음은 선택된 항목 하나만 Tab 순서에 들어가므로(브라우저 규칙),
          // 언어·테마 각 묶음의 선택된 라디오에 닿았을 때 그 라벨이 하단 메뉴 위에 있는지 잰다.
          await tabUntil(page, 'input[name="app-locale"]:checked');
          expectVisibleAboveNav(
            await readCover(page, '[data-locale-option]:has(input[name="app-locale"]:checked)'),
          );

          await tabUntil(page, 'input[name="app-theme"]:checked');
          expectVisibleAboveNav(
            await readCover(page, '[data-theme-option]:has(input[name="app-theme"]:checked)'),
          );
        });
      }
    }
  }
});

test.describe('일정 추가 고객 선택에서 긴 이름이 잘리지 않는다', () => {
  test('ko 320x568 200%: 긴 고객 이름 버튼이 줄바꿈되어 전체 폭 안에 있다', async ({ page }) => {
    // 테스트 환경의 고객 목록은 긴 이름을 주입할 경로가 없어(seed가 적용되지 않음), 실제 버튼 클래스에
    // 긴 이름 글자를 넣어 CSS 동작만 잰다. 실제 데이터 경로 검증은 NOT_RUN으로 보고한다.
    await openWithLocale(page, 'ko', SMALL);
    await page.goto('/app/events/new');
    await page.evaluate(() => document.fonts.ready);
    await page
      .locator('[data-customer-selector-option]')
      .first()
      .evaluate((element, name) => {
        element.textContent = name;
      }, LONG_NAME);
    const size = await zoomWhenReady(page, 2);
    expect(size.after).toBe(size.before * 2);

    const option = page.locator('[data-customer-selector-option]').first();
    await expect(option).toHaveText(LONG_NAME);
    const metrics = await option.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      return {
        overflowX: element.scrollWidth - element.clientWidth,
        textRight: text.right,
        buttonRight: box.right,
        buttonLeft: box.left,
        textHeight: text.height,
        viewport: window.innerWidth,
      };
    });
    // 글자가 버튼 폭을 넘으면 scrollWidth가 커지고 글자 상자가 버튼 밖으로 나간다(수정 전 실패).
    expect(metrics.overflowX).toBeLessThanOrEqual(0);
    expect(metrics.textRight).toBeLessThanOrEqual(metrics.buttonRight + 0.5);
    expect(metrics.buttonRight).toBeLessThanOrEqual(metrics.viewport);
  });
});

test.describe('작은 화면에서 예정 시각 입력 칸이 하단 메뉴에 가려지지 않는다', () => {
  for (const locale of ['ko', 'en'] as const) {
    for (const scale of [1, 2] as const) {
      for (const size of [SMALL, SHORT]) {
        test(`${locale} ${size.width}x${size.height} ${scale * 100}%: 예정 시각 입력 칸 초점 시 하단 메뉴 위에 있다`, async ({
          page,
        }) => {
          await openWithLocale(page, locale, size);
          await page.goto('/app/events/new');
          await page.evaluate(() => document.fonts.ready);
          await page.locator('[data-customer-selector-option]').first().click();
          if (scale !== 1) await zoomWhenReady(page, scale);
          const field = page.locator('[data-event-field="scheduledAt"]');
          await field.focus();
          await expect(field).toBeFocused();
          const state = await readCover(page, '[data-event-field="scheduledAt"]');
          expectVisibleAboveNav(state);
        });
      }
    }
  }
});

test.describe('영어 320px에서 Add first customer 버튼이 화면 안에 있다', () => {
  const paths = [
    ['/app/customers', '[data-first-customer-cta]'],
    ['/app/events/new', '[data-schedule-event-first-customer-cta]'],
    ['/app/schedule', '[data-schedule-first-customer-cta]'],
  ] as const;
  for (const [path, selector] of paths) {
    for (const scale of [1, 2] as const) {
      test(`en 320x568 ${scale * 100}% ${path}: CTA 좌우가 뷰포트 안이다`, async ({ page }) => {
        await useEmptyApplicationSeed(page);
        await openWithLocale(page, 'en', SMALL);
        await page.goto(path);
        await page.evaluate(() => document.fonts.ready);
        if (scale !== 1) await zoomWhenReady(page, scale);
        const cta = page.locator(selector);
        await expect(cta).toBeVisible();
        const box = await cta.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(SMALL.width + 0.5);
      });
    }
  }
});

test('ko 375x812 100%: 정상 폭 계정 화면 언어 라디오 초점은 회귀하지 않는다', async ({ page }) => {
  await openWithLocale(page, 'ko', TALL);
  await page.goto('/app/settings');
  await page.evaluate(() => document.fonts.ready);
  await page.locator('input[name="app-locale"][value="en"]').focus();
  expectVisibleAboveNav(await readCover(page, '[data-locale-option="en"]'));
});
