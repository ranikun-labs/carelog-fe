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
    await expect(page.locator('[data-auth-operation-error]')).toBeVisible();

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

async function saveFromCustomerDetail(page: Page, descriptor: string) {
  await page.getByRole('button', ADD_EVENT_BUTTON).click();
  const form = page.locator('[data-event-form]');
  await form.locator('[data-event-field="descriptor"]').fill(descriptor);
  await form.locator('[data-event-field="scheduledAt"]').fill('2099-12-01T10:00');
  await form.locator('[data-event-form-submit]').click();
}

async function topOf(locator: ReturnType<Page['locator']>) {
  return (await requireBox(locator)).y;
}

// The save notice floats above the content. It must neither move the headings nor sit on them.
for (const width of [375, 768, 1180]) {
  test(`save notice does not move the upcoming heading or add button at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto('/app/customers/customer-tenant-1');
    const heading = page.locator(UPCOMING_TITLE);
    const addButton = page.getByRole('button', ADD_EVENT_BUTTON);
    await expect(heading).toBeVisible();
    await expect(addButton).toBeVisible();

    // The save flow itself scrolls the detail page while the form closes (measured before the notice exists).
    // "before" is therefore taken once the form is closed, so only the notice's own effect is compared.
    const form = page.locator('[data-event-form]');
    await saveFromCustomerDetail(page, `float ${width}`);
    await expect(form).toBeHidden();
    const before = [await topOf(heading), await topOf(addButton)];

    const notice = page.locator(SAVED_NOTICE);
    await expect(notice).toBeVisible();
    const during = [await topOf(heading), await topOf(addButton)];

    await expect(notice).toBeHidden({ timeout: 10_000 });
    const after = [await topOf(heading), await topOf(addButton)];

    expect(during).toEqual(before);
    expect(after).toEqual(before);
  });
}

// Phone: the notice ends above the bottom navigation. Tablet: no bottom navigation, so it sits above the screen edge.
for (const width of [375, 768, 1180]) {
  test(`save notice stays above the bottom navigation and lets clicks pass through at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto('/app/customers/customer-tenant-1');
    await saveFromCustomerDetail(page, `hit ${width}`);
    const notice = page.locator(SAVED_NOTICE);
    await expect(notice).toBeVisible();
    const noticeBox = await requireBox(notice);
    const viewport = page.viewportSize();

    const nav = page.locator('[data-bottom-navigation]');
    if (await nav.isVisible()) {
      const navBox = await requireBox(nav);
      expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(navBox.y);
    } else {
      expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(viewport?.height ?? 0);
    }

    // Design system §1.6: the notice is pointer-events none, so a tap on its area reaches the element beneath it.
    const hitBeneath = await page.evaluate(
      ([px, py]) => {
        const hit = document.elementFromPoint(px, py);
        return {
          hitsNotice: Boolean(hit?.closest('[data-event-saved-notice] p')),
          exists: hit !== null,
        };
      },
      [noticeBox.x + noticeBox.width / 2, noticeBox.y + noticeBox.height / 2],
    );
    expect(hitBeneath.exists).toBe(true);
    expect(hitBeneath.hitsNotice).toBe(false);
  });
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
  expect(await overlaps(page.getByRole('button', ADD_EVENT_BUTTON))).toBe(false);
});

// Codex MINOR: at 393x320, Enter in a focused field submits and the failure notice must not scroll the field away.
test('narrow viewport Enter submit keeps the focused field visible when the failure notice appears', async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 320 });
  await injectCreateFailure(page, 'SERVER');
  await page.goto('/app/customers/customer-tenant-1');
  await page.getByRole('button', ADD_EVENT_BUTTON).click();
  const form = page.locator('[data-event-form]');
  const descriptor = form.locator('[data-event-field="descriptor"]');
  await descriptor.fill('enter submit 393');
  await form.locator('[data-event-field="scheduledAt"]').fill('2099-12-01T10:00');
  await descriptor.focus();
  await page.keyboard.press('Enter');

  await expect(page.locator('[data-event-form-error]')).toBeVisible();
  await expect
    .poll(async () => {
      const box = await requireBox(descriptor);
      return box.y >= 0 && box.y + box.height <= 320;
    })
    .toBe(true);
});
