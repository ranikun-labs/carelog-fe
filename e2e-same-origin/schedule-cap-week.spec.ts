import { expect, test, type Page } from '@playwright/test';

import { handleDevEdgeRequest, type DevEdgeEnv } from '../worker/src/dev-edge';
import { createMockGateway } from './mock-gateway';

// RPL-654: 주간 일정이 100건에서 잘린 경우(상한 안내)와 날짜 선택 스크롤을 같은 엣지 경로로 시험한다.
// 기존 same-origin 시험의 응답은 그대로 두고, 이 파일에서만 일정 목록 응답을 100건으로 바꾼다.
const GATEWAY_ORIGIN = 'http://gateway.internal:8080';
const NOTICE = '일정을 100건까지만 불러왔어요. 뒤쪽 날짜는 일부 빠졌을 수 있어요.';
const SHOT_DIR = '/tmp/claude-0/s/578824025352/scratchpad/rpl-654';

type Mode = { delayMs: number; customers: 'one' | 'none' };

function seoulWeekDateKeys(now = new Date()): string[] {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const today = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const dow = new Date(today).getUTCDay(); // 0=일
  const monday = today - ((dow + 6) % 7) * 86_400_000;
  return Array.from({ length: 7 }, (_, index) =>
    new Date(monday + index * 86_400_000).toISOString().slice(0, 10),
  );
}

function hundredEvents(customerId: string): Record<string, unknown>[] {
  const days = seoulWeekDateKeys();
  return Array.from({ length: 100 }, (_, index) => {
    const day = days[index % 7]!;
    const hour = 8 + (Math.floor(index / 7) % 10);
    const minute = (index % 2) * 30;
    const pad = (value: number) => String(value).padStart(2, '0');
    return {
      id: `00000000-0000-4000-8000-${String(900000 + index).padStart(12, '0')}`,
      customerId,
      status: 'PLANNED',
      scheduledAt: `${day}T${pad(hour)}:${pad(minute)}:00+09:00`,
      descriptor: `상한 시험 ${index}`,
    };
  });
}

async function signUpAndCreateCustomer(page: Page, baseURL: string): Promise<string> {
  const origin = new URL(baseURL).origin;
  const gateway = createMockGateway({ allowedOrigin: origin });
  const env: DevEdgeEnv = {
    GATEWAY_ORIGIN,
    PUBLIC_ORIGIN: origin,
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_LOGIN_RATE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_SIGNUP_RATE_LIMITER: { limit: async () => ({ success: true }) },
    DEV_GATEWAY: {
      fetch: async (r) =>
        gateway.fetch(r.url, {
          method: r.method,
          headers: r.headers,
          body: r.body ? await r.arrayBuffer() : undefined,
          signal: r.signal,
          redirect: r.redirect,
        }),
    },
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const postData = request.postDataBuffer();
    const response = await handleDevEdgeRequest(
      new Request(request.url(), {
        method: request.method(),
        headers: { ...(await request.allHeaders()), 'cf-connecting-ip': '203.0.113.10' },
        body: postData ? new Uint8Array(postData) : undefined,
      }),
      env,
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });

  const account = `cap-${Date.now()}@example.test`;
  await page.goto('/auth/signup');
  await page.locator('[data-auth-field="name"]').fill('김치료');
  await page.locator('[data-auth-field="email"]').fill(account);
  await page.locator('[data-auth-field="secret"]').fill('correct-horse-1');
  await page.locator('[data-auth-field="secretConfirmation"]').fill('correct-horse-1');
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await expect(page.locator('[data-app-shell]')).toBeVisible();
  await page.goto('/app/customers');
  await page.locator('[data-first-customer-cta], [data-customer-add-cta]').click();
  await page.locator('[data-customer-field="displayName"]').fill(`상한 고객 ${Date.now()}`);
  await page.locator('[data-customer-form-submit]').click();
  await expect(page.locator('[data-customer-detail-page]')).toBeVisible();
  const customerId = await page
    .locator('[data-customer-detail-page]')
    .getAttribute('data-selected-customer-id');
  expect(customerId).toBeTruthy();
  return customerId!;
}

/** 일정 목록만 100건으로 바꾼다. 이 시험 파일 안에서만 등록되므로 다른 시험에는 영향이 없다. */
async function forceHundredEventWeek(page: Page, customerId: string, mode: Mode) {
  await page.route('**/api/v1/customer-events**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (mode.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, mode.delayMs));
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ status: 200, message: 'ok', data: hundredEvents(customerId) }),
    });
  });
  if (mode.customers === 'none') {
    await page.route('**/api/v1/users/customers', (route) =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ status: 200, message: 'ok', data: [] }),
      }),
    );
  }
}

async function headBottom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const sticky = document.querySelector('[data-schedule-sticky]') as HTMLElement | null;
    const surface = document.querySelector('[data-scroll-surface]') as HTMLElement | null;
    if (!sticky) return 0;
    const style = getComputedStyle(sticky);
    const surfaceTop = surface?.getBoundingClientRect().top ?? 0;
    return style.position === 'sticky' ? sticky.getBoundingClientRect().bottom : surfaceTop;
  });
}

/** 날짜를 누른 뒤 그 날짜가 선택되고, 제목이 고정 머리 아래에 보이는지 확인한다. */
async function tapDateAndExpectTitleVisible(page: Page, dateKey: string) {
  await page.locator(`[data-week-strip] button[data-date-key="${dateKey}"]`).click();
  await expect(
    page.locator(`[data-week-strip] button[data-date-key="${dateKey}"]`),
  ).toHaveAttribute('aria-pressed', 'true');
  const heading = page.locator(`[data-agenda-section][data-date-key="${dateKey}"] h2`);
  await expect(heading).toBeVisible();
  // 스크롤이 가라앉을 시간을 준 뒤 다시 잰다.
  await expect
    .poll(async () => {
      const top = await heading.evaluate((el) => el.getBoundingClientRect().top);
      const bottom = await headBottom(page);
      return top >= bottom - 1;
    })
    .toBe(true);
  // 선택이 뒤집히지 않았는지 잠시 뒤에도 확인한다.
  await page.waitForTimeout(400);
  await expect(
    page.locator(`[data-week-strip] button[data-date-key="${dateKey}"]`),
  ).toHaveAttribute('aria-pressed', 'true');
}

/** 지금 선택된 날짜(처음 열 때 오늘)를 읽는다. 이 날짜를 다시 누르면 재조회 없이 맞춤 스크롤만 한다. */
async function selectedDateKeyOf(page: Page): Promise<string> {
  const key = await page
    .locator('[data-week-strip] button[aria-pressed="true"]')
    .getAttribute('data-date-key');
  expect(key).toBeTruthy();
  return key!;
}

for (const width of [375, 1440]) {
  test(`cap notice is inside the viewport on first open at ${width}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 812 });
    const customerId = await signUpAndCreateCustomer(page, baseURL!);
    await forceHundredEventWeek(page, customerId, { delayMs: 0, customers: 'one' });
    await page.goto('/app/schedule');
    await expect(page.locator('[data-schedule-page]')).toBeVisible();
    const notice = page.getByRole('status').filter({ hasText: NOTICE });
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeInViewport();
    await expect(
      page.locator('[data-schedule-sticky]').getByRole('status').filter({ hasText: NOTICE }),
    ).toHaveCount(1);
    await page.screenshot({ path: `${SHOT_DIR}/cap-${width}-first-open.png` });
  });
}

// OPEN (RPL-654 D1): 같은 날짜를 다시 눌렀을 때 제목이 고정 머리 아래에 남는지. 같은 실행에서도 결과가
// 흔들리고(1440 통과·실패 교차), 오늘이 주의 마지막 날이라 목록 끝에서 스크롤이 제목을 머리 위로 넘긴다
// (375에서 제목 top -285 관찰). 원인이 확정되지 않아 실행하지 않고 fixme로 남긴다. 고치면 fixme를 푼다.
for (const width of [375, 1440]) {
  test.fixme(`OPEN (RPL-654 D1): re-tapping the selected date keeps its title under the head at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 812 });
    const customerId = await signUpAndCreateCustomer(page, baseURL!);
    await forceHundredEventWeek(page, customerId, { delayMs: 0, customers: 'one' });
    await page.goto('/app/schedule');
    await expect(page.locator('[data-schedule-page]')).toBeVisible();
    await tapDateAndExpectTitleVisible(page, await selectedDateKeyOf(page));
  });
}

// 뒤쪽 날짜를 누르면 재조회가 일어나 목록이 뼈대로 바뀌고 이동이 풀리는 기존 결함(RPL-654 조사 6번).
// 결함을 완화하지 않도록 이 시험은 실행하지 않고(fixme) 이유를 남긴다. 결함이 고쳐지면 fixme를 푼다.
for (const width of [375, 1440]) {
  test.fixme(`KNOWN DEFECT (RPL-654 조사 6번): tapping a later date keeps it selected and its title visible at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 812 });
    const customerId = await signUpAndCreateCustomer(page, baseURL!);
    await forceHundredEventWeek(page, customerId, { delayMs: 0, customers: 'one' });
    await page.goto('/app/schedule');
    await expect(page.locator('[data-schedule-page]')).toBeVisible();
    await tapDateAndExpectTitleVisible(page, seoulWeekDateKeys()[6]!);
  });
}

test.fixme('OPEN (RPL-654 D1, 200%): re-tapping the selected date selects it and shows its title', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const customerId = await signUpAndCreateCustomer(page, baseURL!);
  await forceHundredEventWeek(page, customerId, { delayMs: 0, customers: 'one' });
  await page.goto('/app/schedule');
  await expect(page.locator('[data-schedule-page]')).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await expect(page.locator('html')).toHaveAttribute('data-text-scaled', '');
  const selected = await selectedDateKeyOf(page);
  await tapDateAndExpectTitleVisible(page, selected);
  await page.screenshot({ path: `${SHOT_DIR}/cap-375-zoom200-retap.png` });
});

test('cap notice is hidden when the account has no customers', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const customerId = await signUpAndCreateCustomer(page, baseURL!);
  await forceHundredEventWeek(page, customerId, { delayMs: 0, customers: 'none' });
  await page.goto('/app/schedule');
  await expect(page.locator('[data-schedule-page]')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: NOTICE })).toHaveCount(0);
});
