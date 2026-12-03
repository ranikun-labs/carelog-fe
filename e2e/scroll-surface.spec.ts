import { expect, test, useAssistantAdapter } from './fixtures';

test('the active application surface owns the scroll marker', async ({ page }) => {
  await useAssistantAdapter(page);
  for (const [path, selector] of [
    ['/app/schedule', '[data-root-scroll-surface="schedule"]'],
    ['/app/customers', '[data-root-scroll-surface="customers-list"]'],
    ['/app/customers/new', '[data-customer-create-page] .overflow-y-auto'],
    ['/app/customers/customer-tenant-1/edit', '[data-customer-edit-page] .overflow-y-auto'],
    ['/app/customers/customer-tenant-1', '[data-root-scroll-surface="customers-detail"]'],
    ['/app/events/new', '[data-root-scroll-surface="event-create"]'],
    ['/app/events/followup-tenant-1', '[data-root-scroll-surface="event-detail"]'],
  ]) {
    await page.goto(path);
    await expect(page.locator('[data-scroll-surface]')).toHaveCount(1);
    await expect(page.locator(selector)).toHaveAttribute('data-scroll-surface', '');
  }

  await page.goto('/en/features');
  await expect(page.locator('[data-scroll-surface]')).toHaveCount(0);

  await page.goto('/app/customers/customer-tenant-1');
  await page.getByRole('button', { name: 'AI에게 물어보기', exact: true }).click();
  await expect(page.locator('[data-scroll-surface]')).toHaveCount(1);
  await expect(page.locator('[data-assistant-page] .overflow-y-auto')).toHaveAttribute(
    'data-scroll-surface',
    '',
  );
});

// Placeholder and not-found views do not have an inner scrolling element. In a
// split view the still-scrollable master owns the marker; in a single view no
// marker is present because there is no inner scrolling surface to mark.
test('keeps the master marker when the selected detail has no scroll surface', async ({ page }) => {
  await page.goto('/app/customers/does-not-exist');
  await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible();
  const host = page.locator('[data-adaptive-host]');
  const mode = await host.getAttribute('data-adaptive-mode');
  if (mode === 'two-pane') {
    await expect(page.locator('[data-scroll-surface]')).toHaveCount(1);
    await expect(page.locator('[data-root-scroll-surface="customers-list"]')).toHaveAttribute(
      'data-scroll-surface',
      '',
    );
  } else {
    await expect(page.locator('[data-scroll-surface]')).toHaveCount(0);
  }
});
