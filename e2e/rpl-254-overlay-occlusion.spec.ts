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

test('save toast does not cover the upcoming section on customer detail', async ({ page }) => {
  await submitCustomerEvent(page, `toast occlusion ${page.viewportSize()?.width}`);

  const toast = page.locator('[data-event-saved-notice] p');
  const upcoming = page.locator('[data-customer-upcoming]');
  await expect(toast).toBeVisible();
  await expect(upcoming).toBeVisible();

  const toastBox = await requireBox(toast);
  const upcomingBox = await requireBox(upcoming);
  const verticallyOverlapping =
    toastBox.y < upcomingBox.y + upcomingBox.height && upcomingBox.y < toastBox.y + toastBox.height;
  expect(verticallyOverlapping).toBe(false);
});
