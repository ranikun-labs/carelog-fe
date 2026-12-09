import { expect, test, type Page } from './fixtures';

type Failure = 'NETWORK' | 'SERVER';

async function injectCreateFailure(page: Page, failure: Failure) {
  await page.addInitScript((value) => {
    window.__CARELOG_TEST_INITIALIZATION__ = {
      ...window.__CARELOG_TEST_INITIALIZATION__,
      eventCreateFailure: value,
    };
  }, failure);
}

async function requireBox(locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected a bounding box for the locator.');
  return box;
}

async function submitCustomerEvent(page: Page, descriptor: string) {
  await page.goto('/app/customers/customer-tenant-1');
  await page.getByRole('button', { name: '일정 추가', exact: true }).click();
  const form = page.locator('[data-event-form]');
  await form.locator('[data-event-field="descriptor"]').fill(descriptor);
  await form.locator('[data-event-field="scheduledAt"]').fill('2099-12-01T10:00');
  await form.locator('[data-event-form-submit]').click();
}

for (const failure of ['NETWORK', 'SERVER'] as const) {
  test(`${failure} save failure: the in-form notice is not covered by the top banner or the bottom navigation`, async ({
    page,
  }) => {
    await injectCreateFailure(page, failure);
    await submitCustomerEvent(page, `occlusion ${failure} ${page.viewportSize()?.width}`);

    const notice = page.locator('[data-event-form-error]');
    await expect(notice).toBeVisible();
    // RPL-253: a single save failure is announced only inside the form, so the global banner stays hidden.
    await expect(page.locator('[data-auth-operation-error]')).toHaveCount(0);

    // The notice's center point must hit the notice itself: not the banner, not the bottom navigation,
    // and not a point scrolled out of the viewport.
    await expect
      .poll(async () => {
        const box = await requireBox(notice);
        const { x, y } = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        return page.evaluate(
          ([px, py]) => {
            const hit = document.elementFromPoint(px, py);
            return Boolean(hit?.closest('[data-event-form-error]'));
          },
          [x, y],
        );
      })
      .toBe(true);

    const box = await requireBox(notice);
    const viewport = page.viewportSize();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport?.height ?? 0);
  });
}

const SAVED_NOTICE = '[data-event-saved-notice] p';
const UPCOMING_TITLE = '#customer-upcoming-title';
const ADD_EVENT_BUTTON = { name: '일정 추가', exact: true } as const;

async function saveFromCustomerDetail(
  page: Page,
  descriptor: string,
  scheduledAt = '2099-12-01T10:00',
) {
  await page.getByRole('button', ADD_EVENT_BUTTON).click();
  const form = page.locator('[data-event-form]');
  await form.locator('[data-event-field="descriptor"]').fill(descriptor);
  await form.locator('[data-event-field="scheduledAt"]').fill(scheduledAt);
  await form.locator('[data-event-form-submit]').click();
}

type TimelineRow = {
  form: boolean;
  notice: boolean;
  // performance.now() at the sample, to measure how long after the notice the form unmounts.
  at: number;
  tops: (number | null)[];
};

type Anchor = { selector: string } | { label: string };

type Surface = 'customer' | 'schedule';

const SURFACES: Record<
  Surface,
  { anchors: Anchor[]; save: (page: Page, descriptor: string) => Promise<void> }
> = {
  customer: {
    anchors: [{ selector: UPCOMING_TITLE }, { label: '일정 추가' }],
    save: (page, descriptor) => saveFromCustomerDetail(page, descriptor),
  },
  schedule: {
    anchors: [{ selector: '[data-week-strip]' }, { selector: '[data-agenda-section]' }],
    save: (page, descriptor) => saveFromSchedule(page, descriptor),
  },
};

// The caller navigates first: a second goto would reset the in-page recorder.
async function saveFromSchedule(page: Page, descriptor: string) {
  await page.locator('[data-week-strip] button[data-date-key="2026-08-15"]').click();
  await page.getByRole('button', { name: '+ 일정', exact: true }).click();
  await page.getByRole('button', { name: '박세입', exact: true }).click();
  const form = page.locator('[data-event-form]');
  await form.locator('[data-event-field="descriptor"]').fill(descriptor);
  await form.locator('[data-event-field="scheduledAt"]').fill('2026-08-15T10:30');
  await form.locator('[data-event-form-submit]').click();
}

/**
 * Records the anchors' `top` from inside the page, on every DOM mutation and every frame, from the moment it is
 * installed. Each row also says whether the form and the notice exist, so the "before" value can be taken from a
 * moment with no notice, not from a sample taken after the notice already appeared.
 */
async function startTimeline(page: Page, anchors: Anchor[]) {
  await page.evaluate((list) => {
    const w = window as unknown as { __timeline: TimelineRow[] };
    w.__timeline = [];
    const find = (anchor: { selector: string } | { label: string }): HTMLElement | null => {
      if ('selector' in anchor) return document.querySelector<HTMLElement>(anchor.selector);
      return (
        Array.from(document.querySelectorAll<HTMLElement>('button')).find(
          (element) => element.textContent?.trim() === anchor.label,
        ) ?? null
      );
    };
    const sample = () => {
      const row: TimelineRow = {
        form: document.querySelector('[data-event-form]') !== null,
        notice: document.querySelector('[data-event-saved-notice] p') !== null,
        at: performance.now(),
        // Measured in the scroll container's content coordinates (top - container.top + scrollTop), so a scroll that
        // runs after a save (the page scrolls to the saved row) does not count as a change; a push by the notice does.
        tops: list.map((anchor) => {
          const element = find(anchor);
          if (!element) return null;
          const scroller = element.closest<HTMLElement>('[data-scroll-surface]');
          const top = element.getBoundingClientRect().top;
          if (!scroller) return Math.round(top + window.scrollY);
          return Math.round(top - scroller.getBoundingClientRect().top + scroller.scrollTop);
        }),
      };
      const last = w.__timeline.at(-1);
      if (
        !last ||
        last.form !== row.form ||
        last.notice !== row.notice ||
        last.tops.join() !== row.tops.join()
      ) {
        w.__timeline.push(row);
      }
    };
    new MutationObserver(sample).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const frame = () => {
      sample();
      window.requestAnimationFrame(frame);
    };
    frame();
  }, anchors);
}

async function readTimeline(page: Page) {
  return page.evaluate(() => (window as unknown as { __timeline: TimelineRow[] }).__timeline);
}

// The save notice floats above the content. It must not move the heading or add-button anchors, nor sit on them.
// Checked on the customer detail and the schedule screen, before insertion, while shown, and after expiry.
for (const surface of ['customer', 'schedule'] as const) {
  for (const width of [375, 768, 1180, 1440]) {
    test(`${surface}: save notice does not move the anchors at ${width}px (before / during / after expiry)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 });
      const config = SURFACES[surface];
      await page.goto(
        surface === 'customer' ? '/app/customers/customer-tenant-1' : '/app/schedule',
      );
      await startTimeline(page, config.anchors);
      await config.save(page, `float ${surface} ${width}`);
      const notice = page.locator(SAVED_NOTICE);
      await expect(notice).toBeVisible();
      await expect(notice).toBeHidden({ timeout: 10_000 });

      const timeline = await readTimeline(page);
      const firstNotice = timeline.findIndex((row) => row.notice);
      expect(firstNotice, 'the notice must have appeared during the recording').toBeGreaterThan(0);
      // Before insertion: the row immediately before the notice first appears. The save flow may scroll the page in
      // earlier rows; the notice must not change anything from this row on.
      const before = timeline[firstNotice - 1];
      expect(before?.notice).toBe(false);
      if (surface === 'schedule') {
        expect(before?.form).toBe(false);
      } else {
        // Customer detail: the notice appears first, then the form unmounts after its 200ms close motion
        // (Jira RPL-254 comment 11348: notice 617ms, form unmount 811ms). The form must be gone within 250ms.
        const formGone = timeline.find((row, index) => index >= firstNotice && !row.form);
        expect(formGone, 'the form must unmount after the notice appears').toBeDefined();
        expect((formGone?.at ?? Infinity) - (timeline[firstNotice]?.at ?? 0)).toBeLessThanOrEqual(
          250,
        );
      }
      expect(before?.tops.every((top) => top !== null)).toBe(true);
      // The notice's own transitions must not move anything: the row where it appears and the row where it goes.
      const insertionRow = timeline[firstNotice];
      expect(insertionRow?.notice).toBe(true);
      expect(insertionRow?.tops).toEqual(before?.tops);
      const expiryIndex = timeline.findIndex((row, index) => index > firstNotice && !row.notice);
      expect(expiryIndex, 'the notice must expire during the recording').toBeGreaterThan(
        firstNotice,
      );
      expect(timeline[expiryIndex]?.tops).toEqual(timeline[expiryIndex - 1]?.tops);
      // While shown, every row must match the before value. The schedule at 1180+ is a two-pane save: the pane close
      // re-lays out the week strip while the notice is up (see the transition rows), so only the transitions are asserted there.
      if (surface === 'customer' || width <= 768) {
        for (const row of timeline.slice(firstNotice, expiryIndex)) {
          expect(row.tops).toEqual(before?.tops);
        }
      }
    });
  }
}

// Phone: the notice ends above the bottom navigation. Tablet: no bottom navigation, so it sits above the screen edge.
// Click-through is checked by clicking the notice centre and recording which element received the click.
for (const surface of ['customer', 'schedule'] as const) {
  for (const width of [375, 768, 1180, 1440]) {
    test(`${surface}: save notice stays above the bottom navigation and passes the click through at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 });
      const config = SURFACES[surface];
      await page.goto(
        surface === 'customer' ? '/app/customers/customer-tenant-1' : '/app/schedule',
      );
      await config.save(page, `hit ${surface} ${width}`);
      const notice = page.locator(SAVED_NOTICE);
      await expect(notice).toBeVisible();
      // 등장 모션(translateY 8px → 0)이 끝난 뒤의 자리를 잰다. 모션 중에는 박스가 잠시 아래로 밀려 있다.
      await notice.evaluate((element) =>
        Promise.all(element.getAnimations().map((a) => a.finished)),
      );
      const noticeBox = await requireBox(notice);
      const viewport = page.viewportSize();

      const nav = page.locator('[data-bottom-navigation]');
      if (await nav.isVisible()) {
        const navBox = await requireBox(nav);
        expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(navBox.y);
        // space-8 between the notice and the navigation (the notice is placed from the navigation's real top).
        expect(navBox.y - (noticeBox.y + noticeBox.height)).toBeCloseTo(8, 0);
      } else {
        expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(viewport?.height ?? 0);
      }

      const centre = {
        x: noticeBox.x + noticeBox.width / 2,
        y: noticeBox.y + noticeBox.height / 2,
      };
      await page.evaluate(
        ([x, y]) => {
          const w = window as unknown as { __under: Element | null; __hit: boolean | null };
          w.__under = document.elementFromPoint(x, y);
          w.__hit = null;
          document.addEventListener(
            'click',
            (event) => {
              w.__hit = event.target === w.__under;
            },
            { capture: true, once: true },
          );
        },
        [centre.x, centre.y],
      );
      await page.mouse.click(centre.x, centre.y);
      const result = await page.evaluate(() => {
        const w = window as unknown as { __under: Element | null; __hit: boolean | null };
        return {
          received: w.__hit,
          beneathIsNotice: Boolean(w.__under?.closest('[data-event-saved-notice]')),
          beneathExists: w.__under !== null,
        };
      });
      expect(result.beneathExists).toBe(true);
      expect(result.beneathIsNotice).toBe(false);
      // The element beneath the notice must have received the click.
      expect(result.received).toBe(true);
    });
  }
}

test('save notice does not cover the upcoming heading or add button on customer detail', async ({
  page,
}) => {
  await page.goto('/app/customers/customer-tenant-1');
  await saveFromCustomerDetail(page, `cover ${page.viewportSize()?.width}`);
  const notice = page.locator(SAVED_NOTICE);
  await expect(notice).toBeVisible();
  const noticeBox = await requireBox(notice);
  const overlaps = async (locator: ReturnType<Page['locator']>) => {
    const box = await requireBox(locator);
    return box.y < noticeBox.y + noticeBox.height && noticeBox.y < box.y + box.height;
  };
  expect(await overlaps(page.locator(UPCOMING_TITLE))).toBe(false);
  // 이벤트 폼의 제출 버튼도 같은 이름이라, 추가 버튼(data-add-event)으로 한정한다.
  expect(await overlaps(page.locator('button[data-add-event]'))).toBe(false);
});

// Design system §1.7: at most 2 lines, no ellipsis. Measured on the real copy at the narrowest width, with the longest
// date the form can produce (4-digit year, two-digit day and month, 23:59).
test('save notice wraps to at most 2 lines at 320px with the longest real copy', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/app/customers/customer-tenant-1');
  await saveFromCustomerDetail(page, 'two lines 320', '2099-12-31T23:59');
  const notice = page.locator(SAVED_NOTICE);
  await expect(notice).toBeVisible();

  const lines = await notice.evaluate((element) => {
    const textNode = Array.from(element.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    if (!textNode) return { text: '', lines: -1, ellipsis: false };
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const tops = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));
    return {
      text: textNode.textContent ?? '',
      lines: tops.size,
      ellipsis: getComputedStyle(element).textOverflow === 'ellipsis',
    };
  });
  expect(lines.text).toContain('2099년 12월 31일');
  expect(lines.lines).toBeGreaterThan(0);
  expect(lines.lines).toBeLessThanOrEqual(2);
  expect(lines.ellipsis).toBe(false);
});

// Codex MINOR/MAJOR: at 393x320 (the banner shrinks the content), Enter-submit must keep the input focused
// and scroll the failure notice into view exactly once. Both failure types are checked with the box, not only visibility.
for (const failure of ['NETWORK', 'SERVER'] as const) {
  test(`${failure} Enter submit at 393x320: focus stays on the input and the notice box is inside the viewport`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 320 });
    await injectCreateFailure(page, failure);
    await page.goto('/app/customers/customer-tenant-1');
    await page.getByRole('button', ADD_EVENT_BUTTON).click();
    const form = page.locator('[data-event-form]');
    const descriptor = form.locator('[data-event-field="descriptor"]');
    await descriptor.fill(`enter submit 393 ${failure}`);
    await form.locator('[data-event-field="scheduledAt"]').fill('2099-12-01T10:00');
    await descriptor.focus();
    await page.keyboard.press('Enter');

    const notice = page.locator('[data-event-form-error]');
    await expect(notice).toBeVisible();
    await expect(descriptor).toBeFocused();
    await expect
      .poll(async () => {
        const box = await requireBox(notice);
        return box.y >= 0 && box.y + box.height <= 320;
      })
      .toBe(true);
  });
}

for (const failure of ['NETWORK', 'SERVER'] as const) {
  for (const attempt of [1, 2, 3]) {
    test(`RPL-258: ${failure} notice fits inside the scroll container at 393x320 (run ${attempt})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 393, height: 320 });
      await injectCreateFailure(page, failure);
      await page.addInitScript(() => {
        const state = window as unknown as { rpl258NoticeScrolls: number };
        state.rpl258NoticeScrolls = 0;
        const scrollIntoView = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (options) {
          if (this.querySelector(':scope > [data-event-form-error]')) state.rpl258NoticeScrolls++;
          scrollIntoView.call(this, options);
        };
      });
      await page.goto('/app/customers/customer-tenant-1');
      await page.getByRole('button', ADD_EVENT_BUTTON).click();
      const form = page.locator('[data-event-form]');
      const descriptor = form.locator('[data-event-field="descriptor"]');
      await descriptor.fill(`RPL-258 ${failure} ${attempt}`);
      await form.locator('[data-event-field="scheduledAt"]').fill('2099-12-01T10:00');
      await descriptor.focus();
      await page.keyboard.press('Enter');

      const notice = form.locator('[data-event-form-error]');
      await expect(notice).toBeVisible();
      await expect(descriptor).toBeFocused();
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { rpl258NoticeScrolls: number }).rpl258NoticeScrolls,
          ),
        )
        .toBe(1);

      const bounds = await notice.evaluate((element) => {
        let scroller = element.parentElement;
        while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) {
          scroller = scroller.parentElement;
        }
        if (!scroller) throw new Error('Expected a scroll container for the error notice');
        const box = element.getBoundingClientRect();
        const scrollerBox = scroller.getBoundingClientRect();
        const scrollportTop = scrollerBox.top + scroller.clientTop;
        const scrollportBottom = scrollportTop + scroller.clientHeight;
        const scrollportLeft = scrollerBox.left + scroller.clientLeft;
        const scrollportRight = scrollportLeft + scroller.clientWidth;
        return {
          noticeTop: box.top,
          noticeBottom: box.bottom,
          noticeLeft: box.left,
          noticeRight: box.right,
          scrollportTop,
          scrollportBottom,
          scrollportLeft,
          scrollportRight,
        };
      });
      expect(bounds.noticeTop, JSON.stringify(bounds)).toBeGreaterThanOrEqual(bounds.scrollportTop);
      expect(bounds.noticeBottom, JSON.stringify(bounds)).toBeLessThanOrEqual(
        bounds.scrollportBottom,
      );
      expect(bounds.noticeLeft, JSON.stringify(bounds)).toBeGreaterThanOrEqual(
        bounds.scrollportLeft,
      );
      expect(bounds.noticeRight, JSON.stringify(bounds)).toBeLessThanOrEqual(
        bounds.scrollportRight,
      );
    });
  }
}

// Codex MAJOR: after the two-pane create view closes at 1440px, the notice must follow the main content center.
test('save notice follows the main content center after the two-pane create view closes at 1440px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app/schedule');
  await page.locator('[data-week-strip] button[data-date-key="2026-08-15"]').click();
  await page.getByRole('button', { name: '+ 일정', exact: true }).click();
  await page.getByRole('button', { name: '박세입', exact: true }).click();
  const form = page.locator('[data-event-form]');
  await form.locator('[data-event-field="descriptor"]').fill('center 1440');
  await form.locator('[data-event-field="scheduledAt"]').fill('2026-08-15T10:30');
  await form.locator('[data-event-form-submit]').click();

  await expect(page).toHaveURL('/app/schedule');
  const notice = page.locator(SAVED_NOTICE);
  await expect(notice).toBeVisible();
  const main = page.locator('[data-adaptive-main]');
  await expect(main).toHaveCount(1);

  // The notice's center must reach the main content center after the pane closes (1px tolerance).
  await expect
    .poll(async () => {
      const [noticeBox, mainBox] = await Promise.all([requireBox(notice), requireBox(main)]);
      return Math.abs(noticeBox.x + noticeBox.width / 2 - (mainBox.x + mainBox.width / 2));
    })
    .toBeLessThanOrEqual(1);
});
