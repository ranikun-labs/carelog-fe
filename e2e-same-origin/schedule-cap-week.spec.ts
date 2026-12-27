import { expect, test, type Page } from '@playwright/test';

import { handleDevEdgeRequest, type DevEdgeEnv } from '../worker/src/dev-edge';
import { createMockGateway } from './mock-gateway';

// RPL-654: 주간 일정이 100건에서 잘린 경우(상한 안내)와 날짜 선택 스크롤을 같은 엣지 경로로 시험한다.
// 기존 same-origin 시험의 응답은 그대로 두고, 이 파일에서만 일정 목록 응답을 100건으로 바꾼다.
const GATEWAY_ORIGIN = 'http://gateway.internal:8080';
const NOTICE = '일정을 100건까지만 불러왔어요. 뒤쪽 날짜는 일부 빠졌을 수 있어요.';

// 요일에 따라 결과가 바뀌지 않도록 브라우저 시각을 고정한다. 주는 2026-08-10(월)~16(일)이다.
const WEEK = Array.from({ length: 7 }, (_, index) => `2026-08-${10 + index}`);
const WEDNESDAY = WEEK[2]!;
const SATURDAY = WEEK[5]!;
const SUNDAY = WEEK[6]!;

type Mode = {
  customers: 'one' | 'none';
  /** 날짜별 건수(월~일). 합이 100이면 상한 안내가 뜬다. */
  counts?: readonly number[];
  /** 일정 목록 응답 지연(ms). */
  delayMs?: number;
  /** true면 WeekReads.isFailing을 끌 때까지 주간 조회가 실패한다. */
  startsFailing?: boolean;
};

/** 화면이 보낸 주간 조회의 시작 날짜와, 실패 여부 스위치. */
interface WeekReads {
  from: string[];
  isFailing: boolean;
}

const EVEN_WEEK = [15, 15, 14, 14, 14, 14, 14];
/** 주말이 짧아, 토요일 제목을 머리 바로 아래까지 올리기 전에 목록이 끝나는 주. */
const SHORT_WEEKEND = [20, 20, 20, 20, 16, 1, 3];

/** Date만 고정하고 타이머는 그대로 둔다(e2e/fixtures.ts와 같은 방식). */
async function fixToday(page: Page, dateKey: string) {
  await page.addInitScript(
    (nowMs) => {
      const NativeDate = Date;
      const FixedDate = new Proxy(NativeDate, {
        apply: () => new NativeDate(nowMs).toString(),
        construct: (target, args) => Reflect.construct(target, args.length === 0 ? [nowMs] : args),
      });
      Object.defineProperty(FixedDate, 'now', { value: () => nowMs });
      Object.defineProperty(globalThis, 'Date', {
        configurable: true,
        value: FixedDate,
        writable: true,
      });
    },
    Date.parse(`${dateKey}T12:00:00+09:00`),
  );
}

function weekEvents(customerId: string, counts: readonly number[]): Record<string, unknown>[] {
  const pad = (value: number) => String(value).padStart(2, '0');
  return counts.flatMap((count, dayIndex) =>
    Array.from({ length: count }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String((dayIndex + 1) * 1000 + index).padStart(12, '0')}`,
      customerId,
      status: 'PLANNED',
      scheduledAt: `${WEEK[dayIndex]}T${pad(8 + Math.floor(index / 2))}:${pad((index % 2) * 30)}:00+09:00`,
      descriptor: `상한 시험 ${dayIndex + 1}-${index}`,
    })),
  );
}

const NEXT_MONDAY = '2026-08-17';
const NEXT_FRIDAY = '2026-08-21';

/** 다음 주 목록. 월요일을 길게 두어, 이동하지 않으면 금요일 제목이 화면 밖에 있게 한다. */
function nextWeekEvents(customerId: string): Record<string, unknown>[] {
  return Array.from({ length: 24 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(9000 + index).padStart(12, '0')}`,
    customerId,
    status: 'PLANNED',
    scheduledAt: `${index < 12 ? NEXT_MONDAY : NEXT_FRIDAY}T${String(8 + (index % 12)).padStart(2, '0')}:00:00+09:00`,
    descriptor: `다음 주 시험 ${index}`,
  }));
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
async function forceHundredEventWeek(
  page: Page,
  customerId: string,
  mode: Mode,
): Promise<WeekReads> {
  const reads: WeekReads = { from: [], isFailing: mode.startsFailing ?? false };
  const data = weekEvents(customerId, mode.counts ?? EVEN_WEEK);
  expect(data).toHaveLength(100);
  await page.route('**/api/v1/customer-events**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const query = new URL(route.request().url()).searchParams;
    // 고객 상세 조회는 customerId가 있고, 주간 조회는 from·to만 있다.
    const from = query.get('customerId') ? null : query.get('from');
    if (from) reads.from.push(from.slice(0, 10));
    if (mode.delayMs) await new Promise((resolve) => setTimeout(resolve, mode.delayMs));
    if (from && reads.isFailing) {
      await route.fulfill({ status: 500, body: '' });
      return;
    }
    const isCappedWeek = !from || from.startsWith(WEEK[0]!);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        status: 200,
        message: 'ok',
        data: isCappedWeek ? data : nextWeekEvents(customerId),
      }),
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
  return reads;
}

/** 시각·폭을 고정하고 100건 주를 연다. */
async function openCappedWeek(
  page: Page,
  baseURL: string,
  { width, today, ...mode }: Mode & { width: number; today: string },
) {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 812 });
  await fixToday(page, today);
  const customerId = await signUpAndCreateCustomer(page, baseURL);
  const reads = await forceHundredEventWeek(page, customerId, mode);
  await page.goto('/app/schedule');
  await expect(page.locator('[data-schedule-page]')).toBeVisible();
  if (mode.customers === 'one') await expect(dateButton(page, today)).toBeVisible();
  return reads;
}

const dateButton = (page: Page, dateKey: string) =>
  page.locator(`[data-week-strip] button[data-date-key="${dateKey}"]`);

const capNotice = (page: Page) =>
  page.locator('[data-schedule-sticky]').getByRole('status').filter({ hasText: NOTICE });

/** 날짜 제목이 고정 머리와 화면 아래 끝 사이에 온전히 보이는지, 머리에서 얼마나 떨어졌는지 잰다. */
async function titlePlacement(page: Page, dateKey: string) {
  return page.evaluate((key) => {
    const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const title = rect(`[data-agenda-section][data-date-key="${key}"] h2`);
    const head = rect('[data-schedule-sticky]');
    const surface = rect('[data-schedule-page]');
    // 불러오는 중이라 목록이 아직 없으면 보이지 않는 것으로 본다.
    if (!title || !head || !surface) return { gapBelowHead: Number.NaN, visible: false };
    return {
      gapBelowHead: title.top - head.bottom,
      visible: title.top >= head.bottom - 1 && title.bottom <= surface.bottom + 1,
    };
  }, dateKey);
}

/** 날짜를 누른 뒤 그 날짜가 선택된 채 남고, 제목이 고정 머리 아래에 보이는지 확인한다. */
async function tapDateAndExpectTitleVisible(page: Page, dateKey: string) {
  await dateButton(page, dateKey).click();
  await expect.poll(async () => (await titlePlacement(page, dateKey)).visible).toBe(true);
  // 늦게 오는 scroll 이벤트가 선택을 뒤집지 않았는지 잠시 뒤에 다시 본다.
  await page.waitForTimeout(400);
  await expect(dateButton(page, dateKey)).toHaveAttribute('aria-pressed', 'true');
  const placement = await titlePlacement(page, dateKey);
  expect(placement.visible).toBe(true);
  return placement;
}

/** 저장 뒤 이동과 같은 경로(주소 상태의 목표 날짜)로 화면을 다시 띄우지 않고 날짜를 옮긴다. */
async function goToDate(page: Page, targetDateKey: string) {
  await page.evaluate((dateKey) => {
    const state = {
      usr: { adaptiveRoot: 'schedule', targetDateKey: dateKey },
      key: `move-${dateKey}`,
      idx: (window.history.state?.idx ?? 0) + 1,
    };
    window.history.pushState(state, '', '/app/schedule');
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  }, targetDateKey);
}

for (const width of [375, 1440]) {
  test(`cap notice is inside the viewport on first open at ${width}`, async ({ page, baseURL }) => {
    await openCappedWeek(page, baseURL!, { width, today: WEDNESDAY, customers: 'one' });
    await expect(capNotice(page)).toHaveCount(1);
    await expect(capNotice(page)).toBeInViewport();
  });

  // 이미 선택된 날짜를 다시 누르면 재조회 없이 그 날짜로 맞춘다.
  for (const [label, today] of [
    ['mid-week', WEDNESDAY],
    ['last', SUNDAY],
  ] as const) {
    test(`re-tapping the selected ${label} date keeps its title right under the head at ${width}`, async ({
      page,
      baseURL,
    }) => {
      await openCappedWeek(page, baseURL!, { width, today, customers: 'one' });
      await expect(capNotice(page)).toBeInViewport();
      const { gapBelowHead } = await tapDateAndExpectTitleVisible(page, today);
      expect(gapBelowHead).toBeLessThanOrEqual(24);
    });
  }

  test(`re-tapping a date near the end of the list keeps it selected at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      today: SATURDAY,
      customers: 'one',
      counts: SHORT_WEEKEND,
    });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, SATURDAY);
    // 목록 끝이라 제목이 머리 바로 아래까지는 못 올라가는 조건이 실제로 만들어졌는지 확인한다.
    const distanceToEnd = await page
      .locator('[data-schedule-page]')
      .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    expect(distanceToEnd).toBeLessThanOrEqual(1);
  });
}

// 같은 주 안에서 날짜가 바뀌어도 다시 불러오지 않는다. 다시 불러오면 목록이 뼈대로 바뀌며 월요일로 돌아간다.
for (const width of [375, 1440]) {
  for (const delayMs of [0, 120]) {
    test(`tapping a later date shows its title without reloading the week at ${width} (delay ${delayMs}ms)`, async ({
      page,
      baseURL,
    }) => {
      const reads = await openCappedWeek(page, baseURL!, {
        width,
        today: WEDNESDAY,
        customers: 'one',
        delayMs,
      });
      await expect(capNotice(page)).toBeInViewport();
      const before = reads.from.length;
      for (const dateKey of [WEEK[4]!, WEEK[1]!, WEEK[5]!]) {
        const { gapBelowHead } = await tapDateAndExpectTitleVisible(page, dateKey);
        expect(gapBelowHead).toBeLessThanOrEqual(24);
      }
      expect(reads.from.length).toBe(before);
    });
  }

  test(`scrolling by hand past Thursday stays there at ${width}`, async ({ page, baseURL }) => {
    const reads = await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      delayMs: 120,
    });
    await expect(capNotice(page)).toBeInViewport();
    const before = reads.from.length;
    const surface = page.locator('[data-schedule-page]');
    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const fridayTop = () =>
      page
        .locator(`[data-agenda-section][data-date-key="${WEEK[4]!}"]`)
        .evaluate((el) => el.getBoundingClientRect().top);
    // 휠을 여러 번 굴려 금요일이 화면 위쪽에 올 때까지 내려간다.
    await expect(async () => {
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(30);
      expect(await fridayTop()).toBeLessThan(box.y + 300);
    }).toPass({ timeout: 10_000, intervals: [0] });
    // 휠 관성이 멎은 뒤 자리를 재고, 늦은 재조회가 되돌리지 않는지 본다.
    await page.waitForTimeout(400);
    const settled = await surface.evaluate((el) => el.scrollTop);
    await page.waitForTimeout(600);
    expect(await surface.evaluate((el) => el.scrollTop)).toBe(settled);
    expect(settled).toBeGreaterThan(1000);
    const selected = await page
      .locator('[data-week-strip] button[aria-pressed="true"]')
      .getAttribute('data-date-key');
    expect(selected! >= WEEK[4]!).toBe(true);
    expect(reads.from.length).toBe(before);
  });

  test(`moving to another week reads it once and shows the selected date at ${width}`, async ({
    page,
    baseURL,
  }) => {
    const reads = await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      delayMs: 120,
    });
    await expect(capNotice(page)).toBeInViewport();
    await goToDate(page, NEXT_FRIDAY);
    await expect(dateButton(page, NEXT_FRIDAY)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('다음 주 시험 23')).toHaveCount(1);
    await expect.poll(async () => (await titlePlacement(page, NEXT_FRIDAY)).visible).toBe(true);
    await expect(dateButton(page, NEXT_FRIDAY)).toHaveAttribute('aria-pressed', 'true');
    expect(reads.from.filter((from) => from === NEXT_MONDAY)).toHaveLength(1);
  });

  test(`a failed week read recovers by tapping another date of that week at ${width}`, async ({
    page,
    baseURL,
  }) => {
    const reads = await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      startsFailing: true,
    });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
    reads.isFailing = false;
    await tapDateAndExpectTitleVisible(page, WEEK[4]!);
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test(`coming back from another tab reads the week again at ${width}`, async ({
    page,
    baseURL,
  }) => {
    const reads = await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
    });
    await expect(capNotice(page)).toBeInViewport();
    const nav = page.getByRole('navigation');
    await nav.getByRole('link', { name: '고객', exact: true }).click();
    await expect(page.locator('[data-schedule-page]')).toHaveCount(0);
    const before = reads.from.length;
    await nav.getByRole('link', { name: '일정', exact: true }).click();
    await expect(capNotice(page)).toBeInViewport();
    expect(reads.from.length).toBeGreaterThan(before);
    expect(new Set(reads.from.slice(before))).toEqual(new Set([WEEK[0]]));
  });
}

test('at 200% root text size the head stays pinned and re-tapping shows the title under it', async ({
  page,
  baseURL,
}) => {
  await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'one' });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await expect(page.locator('html')).toHaveAttribute('data-text-scaled', '');
  await tapDateAndExpectTitleVisible(page, WEDNESDAY);
  // 머리를 고정한 채로도 제목 아래 첫 일정이 온전히 보인다(고정을 풀 필요가 없다는 근거).
  const firstRowVisible = await page.evaluate((key) => {
    const row = document
      .querySelector(`[data-agenda-section][data-date-key="${key}"] [data-agenda-row]`)!
      .getBoundingClientRect();
    const head = document.querySelector('[data-schedule-sticky]')!;
    const surface = document.querySelector('[data-schedule-page]')!.getBoundingClientRect();
    return (
      getComputedStyle(head).position === 'sticky' &&
      row.top >= head.getBoundingClientRect().bottom &&
      row.bottom <= surface.bottom
    );
  }, WEDNESDAY);
  expect(firstRowVisible).toBe(true);
});

test('cap notice is hidden when the account has no customers', async ({ page, baseURL }) => {
  await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'none' });
  await expect(page.locator('[data-schedule-first-customer-cta]')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: NOTICE })).toHaveCount(0);
});
