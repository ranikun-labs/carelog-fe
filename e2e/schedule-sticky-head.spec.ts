import { expect, test } from './fixtures';

/**
 * RPL-654: 일정 고정 머리는 기본 글자 크기에서만 고정하고, 글자 200%(data-text-scaled)에서는 풀어
 * 목록을 가리지 않는다. 100건 상한 안내 자체는 테스트 빌드가 원격 조회를 쓰지 않아 여기서 만들 수 없다
 * (단위·통합 시험으로 확인).
 */
test('schedule sticky head is sticky at 100% and static at 200% text', async ({ page }) => {
  await page.goto('/app/schedule');
  await expect(page.locator('[data-schedule-page]')).toBeVisible();
  const positionOf = () =>
    page.evaluate(
      () => getComputedStyle(document.querySelector('[data-schedule-sticky]') as Element).position,
    );
  expect(await positionOf()).toBe('sticky');

  // 루트 글자 크기를 200%(32px)로 올려 data-text-scaled를 켠다(a11y 200% 시험과 같은 기준).
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await expect(page.locator('html')).toHaveAttribute('data-text-scaled', '');
  await expect.poll(positionOf).toBe('static');
});
