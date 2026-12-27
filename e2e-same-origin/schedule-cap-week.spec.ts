import { expect, test, type Page } from '@playwright/test';

import { handleDevEdgeRequest, type DevEdgeEnv } from '../worker/src/dev-edge';
import { zoomText } from '../e2e/textZoom';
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
  /** 하루의 첫 일정 시각(시). 기본 8시. */
  firstHour?: number;
  /** true면 WeekReads.isFailing을 끌 때까지 주간 조회가 실패한다. */
  startsFailing?: boolean;
  /** true면 다음 주에 일정이 없다. */
  isNextWeekEmpty?: boolean;
  /** true면 WeekReads.isHanging을 끌 때까지 주간 조회에 답하지 않는다. */
  startsHanging?: boolean;
};

/** 화면이 보낸 주간 조회의 시작 날짜와, 실패 여부 스위치. */
interface WeekReads {
  from: string[];
  /** 참이면 주간 조회에 답하지 않고 붙잡아 둔다. releaseHeld로 늦은 응답을 보낸다. */
  isHanging: boolean;
  releaseHeld: () => void;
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

function weekEvents(
  customerId: string,
  counts: readonly number[],
  firstHour = 8,
): Record<string, unknown>[] {
  const pad = (value: number) => String(value).padStart(2, '0');
  return counts.flatMap((count, dayIndex) =>
    Array.from({ length: count }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String((dayIndex + 1) * 1000 + index).padStart(12, '0')}`,
      customerId,
      status: 'PLANNED',
      scheduledAt: `${WEEK[dayIndex]}T${pad(firstHour + Math.floor(index / 2))}:${pad((index % 2) * 30)}:00+09:00`,
      descriptor: `상한 시험 ${dayIndex + 1}-${index}`,
    })),
  );
}

const NEXT_MONDAY = '2026-08-17';
const NEXT_FRIDAY = '2026-08-21';
const LATE = '늦게 온 옛 응답';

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
  const reads: WeekReads = {
    from: [],
    isHanging: mode.startsHanging ?? false,
    releaseHeld: () => undefined,
    isFailing: mode.startsFailing ?? false,
  };
  /** 화면에서 저장한 일정. 그 주를 다시 불러오면 함께 돌려준다. */
  const saved: Record<string, unknown>[] = [];
  const inWeek = (from: string) => (event: Record<string, unknown>) => {
    const days = (Date.parse(String(event.scheduledAt)) - Date.parse(from)) / 86_400_000;
    return days >= 0 && days < 7;
  };
  const data = weekEvents(customerId, mode.counts ?? EVEN_WEEK, mode.firstHour);
  expect(data).toHaveLength(100);
  await page.route('**/api/v1/customer-events**', async (route) => {
    if (route.request().method() === 'POST') {
      const event = {
        ...(route.request().postDataJSON() as Record<string, unknown>),
        id: `00000000-0000-4000-8000-${String(70_000 + saved.length).padStart(12, '0')}`,
        status: 'PLANNED',
      };
      saved.push(event);
      await route.fulfill({
        status: 201,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ status: 201, message: 'created', data: event }),
      });
      return;
    }
    if (route.request().method() === 'PATCH') {
      const id = new URL(route.request().url()).pathname.split('/').at(-1);
      const event = data.find((candidate) => candidate.id === id);
      if (!event) return route.fallback();
      Object.assign(event, route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ status: 200, message: 'ok', data: event }),
      });
      return;
    }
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
    if (from && reads.isHanging) {
      // 늦게 도착할 옛 응답은 한 건뿐이라, 새 결과를 덮으면 목록에서 바로 드러난다.
      const releaseEarlier = reads.releaseHeld;
      await new Promise<void>((resolve) => {
        reads.releaseHeld = () => {
          releaseEarlier();
          resolve();
        };
      });
      const late = { ...data[0], id: '00000000-0000-4000-8000-000000099999', descriptor: LATE };
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ status: 200, message: 'ok', data: [late] }),
      });
      return;
    }
    const isCappedWeek = !from || from.startsWith(WEEK[0]!);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        status: 200,
        message: 'ok',
        data: [
          ...(isCappedWeek ? data : mode.isNextWeekEmpty ? [] : nextWeekEvents(customerId)),
          ...(from ? saved.filter(inWeek(from)) : saved),
        ],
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
  {
    width,
    height = width === 1440 ? 900 : 812,
    today,
    ...mode
  }: Mode & { width: number; height?: number; today: string },
) {
  await page.setViewportSize({ width, height });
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

const surfaceOf = (page: Page) => page.locator('[data-schedule-page]');

/** "+ 일정"으로 새 일정을 저장하고 일정 화면으로 돌아온다. */
async function saveEventAt(page: Page, dateKey: string, time = '10:15') {
  await page.locator('[data-schedule-add-event]').click();
  await page.locator('[data-customer-selector-option]').first().click();
  await page.locator('[data-event-field="descriptor"]').fill('방금 저장한 일정');
  await page.locator('[data-event-field="scheduledAt"]').fill(`${dateKey}T${time}`);
  await page.locator('[data-event-form-submit]').click();
  await expect(page).toHaveURL(/\/app\/schedule$/);
  await expect(dateButton(page, dateKey)).toHaveAttribute('aria-pressed', 'true');
  await expect(
    surfaceOf(page).locator('[data-agenda-row]', { hasText: '방금 저장한 일정' }),
  ).toBeInViewport();
  // 늦은 scroll 이벤트가 저장한 날짜를 풀지 않는지 본다.
  await page.waitForTimeout(500);
  await expect(dateButton(page, dateKey)).toHaveAttribute('aria-pressed', 'true');
}

/** 목록을 손으로 굴려 그 날짜까지 내려간다. */
async function wheelDownTo(page: Page, dateKey: string) {
  const box = (await surfaceOf(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(40);
    const top = await page
      .locator(`[data-agenda-section][data-date-key="${dateKey}"]`)
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeLessThan(box.y + 300);
  }).toPass({ timeout: 10_000, intervals: [0] });
}

// 저장·상세·취소로 넘어온 목표 날짜는 도착할 때 한 번만 쓰고, 그 뒤에는 사용자의 선택이 이긴다.
for (const width of [375, 1440]) {
  const open = (page: Page, baseURL: string, mode: Partial<Mode> = {}) =>
    openCappedWeek(page, baseURL, { width, today: WEDNESDAY, customers: 'one', ...mode });

  test(`after saving, tapping and scrolling pick other dates at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await open(page, baseURL!, { delayMs: 120 });
    await expect(capNotice(page)).toBeInViewport();
    await saveEventAt(page, WEEK[4]!);
    await tapDateAndExpectTitleVisible(page, WEEK[1]!);
    await wheelDownTo(page, WEEK[3]!);
    await page.waitForTimeout(500);
    await expect(dateButton(page, WEEK[1]!)).toHaveAttribute('aria-pressed', 'false');
    const settled = await surfaceOf(page).evaluate((el) => el.scrollTop);
    await page.waitForTimeout(500);
    expect(await surfaceOf(page).evaluate((el) => el.scrollTop)).toBe(settled);
  });

  test(`after saving into another week, dates and "back to today" work at ${width}`, async ({
    page,
    baseURL,
  }) => {
    const reads = await open(page, baseURL!, { delayMs: 120 });
    await expect(capNotice(page)).toBeInViewport();
    const before = reads.from.length;
    await saveEventAt(page, NEXT_FRIDAY);
    await tapDateAndExpectTitleVisible(page, NEXT_MONDAY);
    // 다음 주 목록 맨 위로 굴려도 이번 주로 튀지 않는다. 돌아가는 길은 버튼이다.
    const box = (await surfaceOf(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -5000);
    await page.waitForTimeout(400);
    await expect(dateButton(page, NEXT_MONDAY)).toBeVisible();
    await page.getByRole('button', { name: '오늘로 돌아가기' }).click();
    await expect(capNotice(page)).toBeInViewport();
    await expect.poll(async () => (await titlePlacement(page, WEDNESDAY)).visible).toBe(true);
    await expect(dateButton(page, WEDNESDAY)).toHaveAttribute('aria-pressed', 'true');
    // 두 칸 화면은 유지되고 한 칸 화면은 돌아올 때 다시 뜨지만, 마지막은 항상 다음 주 → 이번 주 한 번씩이다.
    expect(reads.from.slice(before).slice(-2)).toEqual([NEXT_MONDAY, WEEK[0]]);
    expect(reads.from.slice(before).filter((from) => from === WEEK[0])).toHaveLength(1);
  });

  test(`after cancelling a new event, other dates can be picked at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await open(page, baseURL!, { delayMs: 120 });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, WEEK[3]!);
    await page.locator('[data-schedule-add-event]').click();
    await page.locator('[data-customer-selector-option]').first().click();
    await page.locator('[data-event-form-cancel]').click();
    await expect(page).toHaveURL(/\/app\/schedule$/);
    await expect(dateButton(page, WEEK[3]!)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await titlePlacement(page, WEEK[3]!)).visible).toBe(true);
    await tapDateAndExpectTitleVisible(page, WEEK[1]!);
  });

  test(`going back and reloading use the saved date again at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await open(page, baseURL!);
    await expect(capNotice(page)).toBeInViewport();
    await saveEventAt(page, WEEK[4]!);
    await tapDateAndExpectTitleVisible(page, WEEK[1]!);
    const nav = page.getByRole('navigation');
    await nav.getByRole('link', { name: '고객', exact: true }).click();
    await expect(page.locator('[data-schedule-page]')).toHaveCount(0);
    await page.goBack();
    await expect(dateButton(page, WEEK[4]!)).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(dateButton(page, WEEK[4]!)).toHaveAttribute('aria-pressed', 'true');
    await tapDateAndExpectTitleVisible(page, WEEK[1]!);
  });

  test(`a week read that never answers is asked again by tapping another date at ${width}`, async ({
    page,
    baseURL,
  }) => {
    const reads = await open(page, baseURL!, { startsHanging: true });
    await expect.poll(() => reads.from.length).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    reads.isHanging = false;
    const before = reads.from.length;
    await tapDateAndExpectTitleVisible(page, WEEK[4]!);
    expect(reads.from.length).toBe(before + 1);
    // 붙잡혔던 옛 응답이 뒤늦게 와도 새 목록과 자리를 바꾸지 않는다.
    reads.releaseHeld();
    await page.waitForTimeout(500);
    await expect(page.getByText(LATE)).toHaveCount(0);
    await expect(capNotice(page)).toBeInViewport();
    expect((await titlePlacement(page, WEEK[4]!)).visible).toBe(true);
    // 다 불러온 뒤에는 날짜를 눌러도 다시 부르지 않는다.
    await tapDateAndExpectTitleVisible(page, WEEK[1]!);
    expect(reads.from.length).toBe(before + 1);
  });
}

/** "+ 일정"을 열어 기본으로 채워진 날짜를 읽는다. */
async function defaultDateOfNewEvent(page: Page): Promise<string> {
  await page.locator('[data-schedule-add-event]').click();
  await page.locator('[data-customer-selector-option]').first().click();
  return (await page.locator('[data-event-field="scheduledAt"]').inputValue()).slice(0, 10);
}

const selectedDateOf = (page: Page) =>
  page.locator('[data-week-strip] button[aria-pressed="true"]').getAttribute('data-date-key');

for (const width of [375, 1440]) {
  test(`cancelling a new event near the end of the list keeps the tapped date at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      counts: SHORT_WEEKEND,
    });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, SATURDAY);
    expect(await defaultDateOfNewEvent(page)).toBe(SATURDAY);
    await page.locator('[data-event-form-cancel]').click();
    await expect(page).toHaveURL(/\/app\/schedule$/);
    await expect.poll(async () => (await titlePlacement(page, SATURDAY)).visible).toBe(true);
    await page.waitForTimeout(700);
    await expect(dateButton(page, SATURDAY)).toHaveAttribute('aria-pressed', 'true');
    expect((await titlePlacement(page, SATURDAY)).visible).toBe(true);
  });

  test(`a new event starts on the date reached by scrolling after a save at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, { width, today: WEEK[0]!, customers: 'one' });
    await expect(capNotice(page)).toBeInViewport();
    await saveEventAt(page, WEEK[4]!);
    const box = (await surfaceOf(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(async () => {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(40);
      expect(await selectedDateOf(page)).toBe(WEEK[1]);
    }).toPass({ timeout: 15_000, intervals: [0] });
    await page.waitForTimeout(400);
    const shown = await selectedDateOf(page);
    expect(shown).not.toBe(WEEK[4]);
    expect(await defaultDateOfNewEvent(page)).toBe(shown);
  });

  for (const state of ['ready', 'empty', 'loading', 'error'] as const) {
    test(`"back to today" works by keyboard while another week is ${state} at ${width}`, async ({
      page,
      baseURL,
    }) => {
      const reads = await openCappedWeek(page, baseURL!, {
        width,
        today: WEDNESDAY,
        customers: 'one',
        isNextWeekEmpty: state === 'empty',
      });
      await expect(capNotice(page)).toBeInViewport();
      reads.isHanging = state === 'loading';
      reads.isFailing = state === 'error';
      await goToDate(page, NEXT_FRIDAY);
      const shown = {
        ready: page.getByText('다음 주 시험 23'),
        empty: page.getByText('선택한 주에 일정이 없어요'),
        loading: page.getByRole('status', { name: '일정을 불러오는 중' }),
        error: page.getByRole('button', { name: '다시 시도' }),
      }[state];
      await expect(shown).toHaveCount(1);
      reads.isHanging = false;
      reads.isFailing = false;

      const back = page.getByRole('button', { name: '오늘로 돌아가기' });
      await expect(back).toHaveCount(1);
      await back.focus();
      await page.keyboard.press('Enter');
      await expect(capNotice(page)).toBeInViewport();
      await expect(dateButton(page, WEDNESDAY)).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await titlePlacement(page, WEDNESDAY)).visible).toBe(true);
      // 누른 버튼이 사라져도 초점은 주간 띠의 오늘에 남는다.
      await expect(dateButton(page, WEDNESDAY)).toBeFocused();
    });
  }
}

/** 목록을 손으로 delta만큼 굴리고, 늦은 scroll 이벤트까지 지나가게 기다린다. */
async function wheelBy(page: Page, delta: number) {
  const box = (await surfaceOf(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, delta);
  await page.waitForTimeout(400);
}

for (const width of [375, 1440]) {
  // 긴 날짜의 가운데를 보고 있으면 선택과 "+ 일정"의 날짜는 그 날짜다. 다음 날 제목이 머리에 닿아야 넘어간다.
  test(`scrolling inside a long date keeps it selected until the next title arrives at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, { width, today: WEEK[0]!, customers: 'one' });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, WEDNESDAY);
    await page.waitForTimeout(700);
    await wheelBy(page, 300);
    await expect(dateButton(page, WEDNESDAY)).toHaveAttribute('aria-pressed', 'true');
    await expect(async () => {
      await wheelBy(page, 60);
      expect((await titlePlacement(page, WEEK[3]!)).gapBelowHead).toBeLessThan(48);
    }).toPass({ timeout: 20_000, intervals: [0] });
    await expect(dateButton(page, WEEK[3]!)).toHaveAttribute('aria-pressed', 'true');
    await wheelBy(page, 300);
    expect(await defaultDateOfNewEvent(page)).toBe(WEEK[3]);
  });

  test(`short dates at the end of the list are picked in turn while scrolling at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      counts: SHORT_WEEKEND,
    });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, WEEK[4]!);
    await page.waitForTimeout(700);
    const passed = new Set<string | null>();
    for (let step = 0; step < 60; step += 1) {
      await page.mouse.move(width / 2, 600);
      await page.mouse.wheel(0, 40);
      await page.waitForTimeout(40);
      passed.add(await selectedDateOf(page));
    }
    expect([...passed]).toEqual([WEEK[4], SATURDAY, SUNDAY]);
    // 끝에서 토요일을 누르고 살짝 움직여도 누른 날짜가 남는다.
    await tapDateAndExpectTitleVisible(page, SATURDAY);
    await page.waitForTimeout(700);
    await wheelBy(page, -20);
    await expect(dateButton(page, SATURDAY)).toHaveAttribute('aria-pressed', 'true');
  });

  test(`wavering at the end of the list keeps the tapped short date at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      counts: SHORT_WEEKEND,
    });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, SUNDAY);
    await page.waitForTimeout(700);
    for (const delta of [-10, 10, -20]) {
      await wheelBy(page, delta);
      await expect(dateButton(page, SUNDAY), `after ${delta}px`).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    expect(await defaultDateOfNewEvent(page)).toBe(SUNDAY);
    await page.locator('[data-event-form-cancel]').click();
    await expect(dateButton(page, SUNDAY)).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(700);
    await wheelBy(page, -500);
    await expect(dateButton(page, SUNDAY)).toHaveAttribute('aria-pressed', 'false');
  });

  test(`"back to today" stays on screen deep inside another week at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, { width, today: WEDNESDAY, customers: 'one' });
    await expect(capNotice(page)).toBeInViewport();
    await goToDate(page, NEXT_MONDAY);
    await expect(page.getByText('다음 주 시험 23')).toHaveCount(1);
    await wheelDownTo(page, NEXT_FRIDAY);
    const back = page.getByRole('button', { name: '오늘로 돌아가기' });
    await expect(back).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-schedule-sticky]').filter({ has: back })).toHaveCount(1);
  });

  test(`keyboard focus going up is never hidden under the head at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, { width, today: WEDNESDAY, customers: 'one' });
    await expect(capNotice(page)).toBeInViewport();
    await tapDateAndExpectTitleVisible(page, WEDNESDAY);
    await page
      .locator(`[data-agenda-section][data-date-key="${WEDNESDAY}"] [data-agenda-row] button`)
      .first()
      .focus();
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Shift+Tab');
      // 좁은 화면에서 "오늘로 돌아가기"가 생기며 머리가 한 줄 늘어나면 다음 프레임에 자리를 다시 맞춘다.
      const hiddenBy = () =>
        page.evaluate(() => {
          const head = document.querySelector('[data-schedule-sticky]')!.getBoundingClientRect();
          return head.bottom - document.activeElement!.getBoundingClientRect().top;
        });
      await expect.poll(hiddenBy).toBeLessThanOrEqual(0);
    }

    // 머리 안의 버튼으로 초점이 가도 보던 자리는 그대로다.
    const before = await surfaceOf(page).evaluate((el) => el.scrollTop);
    await page.locator('[data-schedule-add-event]').focus();
    await page.waitForTimeout(200);
    expect(await surfaceOf(page).evaluate((el) => el.scrollTop)).toBe(before);
  });
}

/** 금요일 앞뒤에 일정이 넉넉해, 금요일 첫 일정을 가운데로 옮기면 금요일 제목이 화면 중간에 머문다. */
const AROUND_FRIDAY = [20, 20, 20, 15, 15, 10, 0];
const FRIDAY = WEEK[4]!;
const fridayRow = (page: Page) =>
  page.locator(`[data-agenda-section][data-date-key="${FRIDAY}"] [data-agenda-row]`).first();

/** 일정 한 건을 화면 가운데로 옮겨 놓는 네 경로. */
const ARRIVALS = {
  'saving a new event': (page: Page) => saveEventAt(page, FRIDAY, '07:00'),
  'saving an edit': async (page: Page) => {
    await tapDateAndExpectTitleVisible(page, FRIDAY);
    await fridayRow(page)
      .getByRole('button')
      .click({ position: { x: 30, y: 12 } });
    await page.getByRole('button', { name: '수정', exact: true }).click();
    await page.locator('[data-event-field="descriptor"]').fill('고친 일정');
    await page.locator('[data-event-form-submit]').click();
    await expect(page.locator('[data-agenda-row]', { hasText: '고친 일정' })).toBeInViewport();
  },
  'closing the detail': async (page: Page) => {
    await tapDateAndExpectTitleVisible(page, FRIDAY);
    await fridayRow(page)
      .getByRole('button')
      .click({ position: { x: 30, y: 12 } });
    await expect(page.locator('[data-event-detail-page]')).toBeVisible();
    await page.getByRole('button', { name: '일정으로 돌아가기' }).click();
    await expect(page).toHaveURL(/\/app\/schedule$/);
  },
  'the overdue cue': (page: Page) => page.locator('[data-overdue-cue] button').click(),
};

for (const width of [375, 1440]) {
  for (const [name, arrive] of Object.entries(ARRIVALS)) {
    test(`after ${name}, a small nudge keeps the date and a long scroll changes it at ${width}`, async ({
      page,
      baseURL,
    }) => {
      await openCappedWeek(page, baseURL!, {
        width,
        today: name === 'the overdue cue' ? FRIDAY : WEDNESDAY,
        // 정오에 금요일 앞쪽 일정이 가장 최근에 지난 일정이 되게 한다.
        firstHour: name === 'the overdue cue' ? 11 : 8,
        customers: 'one',
        counts: AROUND_FRIDAY,
      });
      await expect(capNotice(page)).toBeInViewport();
      await arrive(page);
      await expect(fridayRow(page)).toBeInViewport();
      await expect(dateButton(page, FRIDAY)).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(700);
      // 제목이 머리에서 떨어져 있어야 이 시험이 뜻을 가진다.
      expect((await titlePlacement(page, FRIDAY)).gapBelowHead).toBeGreaterThan(60);
      for (const delta of [-20, 20, 20, -20]) {
        await wheelBy(page, delta);
        await expect(dateButton(page, FRIDAY)).toHaveAttribute('aria-pressed', 'true');
      }
      // 옮겨 온 날짜 쪽으로 계속 내려가는 동안 전날로 되돌아가지 않는다.
      for (let step = 0; step < 4; step += 1) {
        await wheelBy(page, 60);
        await expect(dateButton(page, FRIDAY)).toHaveAttribute('aria-pressed', 'true');
      }
      await wheelBy(page, -740);
      await expect(dateButton(page, WEEK[3]!)).toHaveAttribute('aria-pressed', 'true');
    });
  }

  test(`after a nudge following a save, a new event starts on the saved date at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      today: WEDNESDAY,
      customers: 'one',
      counts: AROUND_FRIDAY,
    });
    await expect(capNotice(page)).toBeInViewport();
    await saveEventAt(page, FRIDAY, '07:00');
    await page.waitForTimeout(700);
    await wheelBy(page, -20);
    expect(await defaultDateOfNewEvent(page)).toBe(FRIDAY);
  });
}

test('with event detail open beside the list, other dates can still be picked at 1440', async ({
  page,
  baseURL,
}) => {
  await openCappedWeek(page, baseURL!, { width: 1440, today: WEDNESDAY, customers: 'one' });
  await expect(capNotice(page)).toBeInViewport();
  await tapDateAndExpectTitleVisible(page, WEDNESDAY);
  await page
    .locator(`[data-agenda-section][data-date-key="${WEDNESDAY}"] [data-agenda-row] button`)
    .first()
    .click();
  await expect(page.locator('[data-event-detail-page]')).toBeVisible();
  await tapDateAndExpectTitleVisible(page, WEEK[4]!);
  await wheelDownTo(page, WEEK[5]!);
  await page.waitForTimeout(400);
  await expect(dateButton(page, WEEK[4]!)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-event-detail-page]')).toBeVisible();
});

/** 다음 방문 카드가 가려지는 머리와 화면 아래 끝에서 각각 얼마나 떨어져 있는지 잰다. */
async function nextVisitPlacement(page: Page) {
  return page.evaluate(() => {
    const surface = document.querySelector('[data-schedule-page]')!.getBoundingClientRect();
    const head = document.querySelector('[data-schedule-sticky]')!.getBoundingClientRect();
    const card = document.querySelector('[data-next-visit]')!.getBoundingClientRect();
    return { belowHead: card.top - head.bottom, aboveEnd: surface.bottom - card.bottom };
  });
}

for (const [width, height] of [
  [1440, 900],
  [375, 812],
  [320, 568],
] as const) {
  // 앞선 일정이 많은 날에도 다음 방문 카드가 머리에 가리지 않고 화면 안에 다 들어온다.
  test(`first open shows the whole next visit with today selected at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      height,
      today: WEDNESDAY,
      customers: 'one',
      counts: SHORT_WEEKEND,
    });
    await expect(page.locator('[data-next-visit]')).toHaveCount(1);
    await expect(async () => {
      const { belowHead, aboveEnd } = await nextVisitPlacement(page);
      expect(belowHead).toBeGreaterThanOrEqual(0);
      expect(aboveEnd).toBeGreaterThanOrEqual(0);
    }).toPass({ timeout: 5_000 });
    await page.waitForTimeout(1_200);
    await expect(dateButton(page, WEDNESDAY)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '오늘로 돌아가기' })).toHaveCount(0);
  });

  test(`first open on an empty today at the end of the list keeps today at ${width}`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width,
      height,
      today: WEEK[4]!,
      customers: 'one',
      counts: [28, 28, 28, 16, 0, 0, 0],
    });
    await expect.poll(async () => (await titlePlacement(page, WEEK[4]!)).visible).toBe(true);
    await expect(page.locator('[data-now-line]')).toBeInViewport();
    await page.waitForTimeout(1_200);
    await expect(dateButton(page, WEEK[4]!)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '오늘로 돌아가기' })).toHaveCount(0);
    await wheelBy(page, -300);
    await expect(dateButton(page, WEEK[3]!)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '오늘로 돌아가기' })).toBeVisible();
  });
}

test('at 375, "back to today" sits after "+ event" on screen and in Tab order', async ({
  page,
  baseURL,
}) => {
  await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'one' });
  await tapDateAndExpectTitleVisible(page, WEEK[3]!);
  const add = page.locator('[data-schedule-add-event]');
  const back = page.getByRole('button', { name: '오늘로 돌아가기' });
  expect((await back.boundingBox())!.y).toBeGreaterThan((await add.boundingBox())!.y);
  await page.locator('[data-overdue-cue] button').focus();
  await page.keyboard.press('Tab');
  await expect(add).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dateButton(page, WEEK[0]!)).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect
    .poll(async () => (await add.boundingBox())!.x - (await back.boundingBox())!.x)
    .toBeGreaterThan(0);
  await back.focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-overdue-cue] button')).toBeFocused();
});

for (const from of ['the same week', 'another week'] as const) {
  test(`with the head unpinned, "back to today" from ${from} moves focus to the visible today title`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'one' });
    await expect(capNotice(page)).toBeInViewport();
    if (from === 'another week') {
      await goToDate(page, NEXT_MONDAY);
      await expect(page.getByText('다음 주 시험 23')).toHaveCount(1);
    }
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await expect(page.locator('[data-schedule-sticky]')).toHaveCSS('position', 'static');
    if (from === 'the same week') await dateButton(page, WEEK[3]!).click();
    await page.getByRole('button', { name: '오늘로 돌아가기' }).click();
    const title = page.locator(`[data-agenda-section][data-date-key="${WEDNESDAY}"] h2`);
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
  });
}

/** 머리 높이를 바꾸는 늦은 글꼴을 흉내 낸다. 제목 줄 높이가 줄면 브라우저가 보던 자리를 붙잡아 제목이 머리에서 떨어진다. */
const LATE_FONT = '[data-schedule-sticky] h1 { height: 90px; }';
test('a head that changes height before the user moves is aligned once more', async ({
  page,
  baseURL,
}) => {
  await page.addInitScript((css) => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.id = 'late-font';
      style.textContent = css;
      document.head.append(style);
    });
  }, LATE_FONT);
  // 정오에 시작하는 날은 첫 일정이 다음 방문이라 카드 때문에 더 내려가지 않는다. 제목과 머리의 간격만으로 볼 수 있다.
  await openCappedWeek(page, baseURL!, {
    width: 375,
    today: FRIDAY,
    customers: 'one',
    firstHour: 12,
  });
  const gap = async () => (await titlePlacement(page, FRIDAY)).gapBelowHead;
  const nearHead = async () => Math.abs((await gap()) - 8);
  await expect.poll(nearHead).toBeLessThanOrEqual(2);
  await page.waitForTimeout(400);
  const headHeight = async () =>
    (await page.locator('[data-schedule-sticky]').boundingBox())!.height;
  const tall = await headHeight();
  await page.evaluate(() => document.getElementById('late-font')!.remove());
  await page.waitForTimeout(400);
  expect(tall - (await headHeight())).toBeGreaterThan(20);
  expect(await nearHead()).toBeLessThanOrEqual(2);
  await expect(dateButton(page, FRIDAY)).toHaveAttribute('aria-pressed', 'true');

  // 사용자가 움직인 뒤에는 머리 높이가 바뀌어도 자리를 옮기지 않는다.
  await wheelBy(page, 200);
  await page.addStyleTag({ content: LATE_FONT });
  await page.waitForTimeout(400);
  expect(await gap()).toBeLessThan(-100);
});

test('the overdue cue moves focus to the row it lands on', async ({ page, baseURL }) => {
  await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'one' });
  await page.locator('[data-overdue-cue] button').click();
  const landed = page.locator('[data-agenda-row]').filter({ has: page.locator(':focus') });
  await expect(landed).toHaveCount(1);
  await expect(landed).toBeInViewport({ ratio: 1 });
  await expect(landed.locator('[data-agenda-rail]')).toHaveAttribute('data-agenda-rail', 'warning');
});

// 큰 글자에서는 머리가 화면을 다 차지하므로 고정을 푼다. 글자 크기 설정이 전해지는 두 방식을 모두 본다.
for (const way of ['root font size', 'every rendered text'] as const) {
  test(`at 200% by ${way}, a 320x568 phone unpins the head and rows stay readable`, async ({
    page,
    baseURL,
  }) => {
    await openCappedWeek(page, baseURL!, {
      width: 320,
      height: 568,
      today: WEDNESDAY,
      customers: 'one',
    });
    await expect(capNotice(page)).toBeInViewport();
    if (way === 'root font size') {
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    } else {
      const { before, after } = await zoomText(page, 2, '[data-next-visit] time');
      expect(after).toBe(before * 2);
    }
    const head = page.locator('[data-schedule-sticky]');
    await expect(head).toHaveCSS('position', 'static');
    await expect(capNotice(page)).toHaveCount(1);

    await dateButton(page, WEEK[3]!).click();
    const placed = () =>
      page.evaluate((key) => {
        const surface = document.querySelector('[data-schedule-page]')!.getBoundingClientRect();
        const section = document.querySelector(`[data-agenda-section][data-date-key="${key}"]`)!;
        const row = section.querySelector('[data-agenda-row]')!.getBoundingClientRect();
        return {
          title: section.querySelector('h2')!.getBoundingClientRect().top - surface.top,
          rowTop: row.top - surface.top,
          rowEnd: surface.bottom - row.bottom,
          overflow: document.querySelector('[data-schedule-page]')!.scrollWidth - surface.width,
        };
      }, WEEK[3]!);
    await expect.poll(async () => (await placed()).title).toBeLessThan(24);
    const { title, rowTop, rowEnd, overflow } = await placed();
    expect(title).toBeGreaterThanOrEqual(0);
    expect(rowTop).toBeGreaterThanOrEqual(0);
    expect(rowEnd).toBeGreaterThanOrEqual(0);
    expect(overflow).toBeLessThanOrEqual(0);

    // 머리의 "+ 일정"을 쓰려고 맨 위로 올라와도 고른 날짜가 첫 날짜로 바뀌지 않는다.
    await page.waitForTimeout(700);
    await wheelBy(page, 300);
    await wheelBy(page, -100_000);
    expect(await surfaceOf(page).evaluate((el) => el.scrollTop)).toBe(0);
    await expect(capNotice(page)).toBeInViewport();
    await expect(dateButton(page, WEEK[3]!)).toHaveAttribute('aria-pressed', 'true');
    expect(await defaultDateOfNewEvent(page)).toBe(WEEK[3]);
  });
}

test('cap notice is hidden when the account has no customers', async ({ page, baseURL }) => {
  await openCappedWeek(page, baseURL!, { width: 375, today: WEDNESDAY, customers: 'none' });
  await expect(page.locator('[data-schedule-first-customer-cta]')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: NOTICE })).toHaveCount(0);
});
