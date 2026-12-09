import {
  expect,
  test,
  useAuthAdapterScenario,
  useEmptyApplicationSeed,
  type Page,
} from './fixtures';

/**
 * RPL-63 접근성 기준 중 테스트가 없던 두 가지(RPL-489).
 *  1) 동작 줄이기: prefers-reduced-motion: reduce면 움직임이 꺼지거나 최소(120ms 이하, 이동 없음)여야 한다.
 *  2) 글자 크기 200%: 내용이 잘리거나 겹치지 않고 조작 요소에 닿을 수 있어야 한다.
 * 핵심 화면: 고객 목록(0명·1명 이상), 고객 등록·수정 폼, 일정, 일정 상세, 로그인.
 */

type Screen = { name: string; path: string; setup?: (page: Page) => Promise<void> };

const anonymous = (page: Page) => useAuthAdapterScenario(page, { bootstrap: 'anonymous' });

const SCREENS: Screen[] = [
  { name: 'customer list (0 customers)', path: '/app/customers', setup: useEmptyApplicationSeed },
  { name: 'customer list (>=1 customers)', path: '/app/customers' },
  { name: 'customer create form', path: '/app/customers/new' },
  { name: 'customer edit form', path: '/app/customers/customer-patient-1/edit' },
  { name: 'schedule', path: '/app/schedule' },
  { name: 'event detail', path: '/app/events/followup-patient-1' },
  { name: 'login', path: '/auth/login', setup: anonymous },
];

const MAX_REDUCED_MS = 120;

async function openScreen(page: Page, screen: Screen) {
  await screen.setup?.(page);
  await page.goto(screen.path);
  await expect(page.locator('main, [data-auth-form]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test.describe('prefers-reduced-motion: reduce', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  for (const screen of SCREENS) {
    test(`${screen.name}: animations and transitions are disabled or minimal`, async ({ page }) => {
      await openScreen(page, screen);
      expect(
        await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
      ).toBe(true);

      const violations = await page.evaluate((maxMs) => {
        const toMs = (v: string) =>
          v.split(',').map((s) => {
            const t = s.trim();
            return t.endsWith('ms') ? parseFloat(t) : parseFloat(t) * 1000;
          });
        const out: string[] = [];
        const describe = (el: Element) =>
          `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)}`;
        for (const el of document.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          if (cs.animationName !== 'none') {
            const durations = toMs(cs.animationDuration);
            const iterations = cs.animationIterationCount.split(',');
            if (durations.some((d) => d > maxMs))
              out.push(`animation ${cs.animationDuration} ${describe(el)}`);
            if (iterations.some((i) => i.trim() === 'infinite'))
              out.push(`infinite animation ${cs.animationName} ${describe(el)}`);
          }
          const transitions = toMs(cs.transitionDuration).map(
            (d, i) =>
              [
                d,
                cs.transitionProperty.split(',')[i % cs.transitionProperty.split(',').length],
              ] as const,
          );
          for (const [d, prop] of transitions) {
            if (d > maxMs) out.push(`transition ${prop?.trim()} ${d}ms ${describe(el)}`);
          }
        }
        if (getComputedStyle(document.documentElement).scrollBehavior === 'smooth')
          out.push('scroll-behavior: smooth on html');
        // 실행 중인 애니메이션이 이동(transform/translate)을 포함하면 감소 모드 위반.
        for (const a of document.getAnimations()) {
          const frames = (a.effect as KeyframeEffect | null)?.getKeyframes?.() ?? [];
          if (frames.some((f) => 'transform' in f && f.transform && f.transform !== 'none'))
            out.push(`running transform animation ${(a as CSSAnimation).animationName ?? ''}`);
        }
        return out;
      }, MAX_REDUCED_MS);

      expect(violations).toEqual([]);
    });
  }
});

/** 글자 크기 200%: 브라우저 글자 크기 설정과 같은 효과로 루트 글자 크기를 2배로 키운다(rem 기반 확대). */
async function scaleText200(page: Page) {
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.evaluate(() => document.fonts.ready);
}

/** 보이는 텍스트 요소 중 overflow로 내용이 잘리는 것의 목록. */
const findClippedText = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (!el.textContent?.trim()) continue;
      const clipsX =
        cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis';
      const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
      if (clipsX && el.scrollWidth > el.clientWidth + 1)
        out.push(`x-clipped ${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}"`);
      if (clipsY && el.scrollHeight > el.clientHeight + 1)
        out.push(`y-clipped ${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}"`);
    }
    return out;
  });

test.describe('text scaling 200%', () => {
  for (const screen of SCREENS) {
    test(`${screen.name}: no clipping, overlap or unreachable controls`, async ({ page }) => {
      await openScreen(page, screen);
      const baselineClipped = await findClippedText(page);
      await scaleText200(page);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(
        '32px',
      );

      // 1) 가로 넘침 없음: 페이지 전체와 스크롤 영역 모두.
      const overflow = await page.evaluate(() => {
        const out: string[] = [];
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth + 1)
          out.push(`document scrollWidth ${root.scrollWidth} > ${root.clientWidth}`);
        for (const el of document.querySelectorAll<HTMLElement>('main, [data-app-shell] *, form')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const scrollsX = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
          if (scrollsX && el.scrollWidth > el.clientWidth + 1 && el.matches('main, form'))
            out.push(`horizontal scroll in ${el.tagName.toLowerCase()}`);
        }
        return out;
      });
      expect(overflow).toEqual([]);

      // 2) 글자 잘림 없음: 100%에서는 없던 잘림이 200%에서 새로 생기면 안 된다(원래 말줄임인 곳은 기준선으로 뺀다).
      const clipped = (await findClippedText(page)).filter((c) => !baselineClipped.includes(c));
      expect(clipped).toEqual([]);

      // 3) 겹침 없음: 흐름 안의 조작 요소끼리 겹치지 않는다(고정·sticky 요소는 4)에서 가림 여부로 본다).
      const overlaps = await page.evaluate(() => {
        const sel = 'a[href], button, input, select, textarea, [role="button"], [role="tab"]';
        const items = [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          for (let n: HTMLElement | null = el; n; n = n.parentElement) {
            const p = getComputedStyle(n).position;
            if (p === 'fixed' || p === 'sticky') return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const scroller = (el: HTMLElement) => {
          for (let n = el.parentElement; n; n = n.parentElement) {
            const oy = getComputedStyle(n).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
          }
          return null;
        };
        const out: string[] = [];
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            const a = items[i]!;
            const b = items[j]!;
            if (a.contains(b) || b.contains(a)) continue;
            // 스크롤 영역 안의 요소와 영역 밖(하단 내비 등)은 같은 화면 좌표로 겹쳐 보여도 가려지는 쪽은 스크롤로 비켜난다.
            if (scroller(a) !== scroller(b)) continue;
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            // 한쪽이 다른 쪽을 통째로 덮는 겹침은 의도된 덮개(카드 전체 버튼, 입력창 안 표시 버튼)로 보고, 도달성은 4)에서 본다.
            const covers = (x: DOMRect, y: DOMRect) =>
              x.left <= y.left + 1 &&
              x.right >= y.right - 1 &&
              x.top <= y.top + 1 &&
              x.bottom >= y.bottom - 1;
            if (covers(ra, rb) || covers(rb, ra)) continue;
            const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (w > 2 && h > 2)
              out.push(
                `${a.tagName.toLowerCase()}"${(a.textContent ?? '').trim().slice(0, 15)}" x ${b.tagName.toLowerCase()}"${(b.textContent ?? '').trim().slice(0, 15)}"`,
              );
          }
        }
        return out;
      });
      expect(overlaps).toEqual([]);

      // 4) 조작 요소에 닿을 수 있다: 스크롤하면 화면 안에 들어오고, 그 자리에서 다른 요소(고정 내비 등)에 가려지지 않는다.
      const controls = page.locator(
        'main a[href]:visible, main button:visible, main input:visible, main select:visible, main textarea:visible, [data-auth-form] a[href]:visible, [data-auth-form] button:visible, [data-auth-form] input:visible',
      );
      const count = Math.min(await controls.count(), 40);
      expect(count).toBeGreaterThan(0);
      const blocked: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const control = controls.nth(i);
        await control.scrollIntoViewIfNeeded();
        const result = await control.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const vw = document.documentElement.clientWidth;
          const vh = window.innerHeight;
          const inside = r.left >= -1 && r.right <= vw + 1 && r.width > 0 && r.height > 0;
          // 화면보다 큰 요소는 가운데 대신 보이는 영역 안의 점으로 검사한다.
          const x = Math.min(Math.max(r.left + r.width / 2, 1), vw - 1);
          const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 20), 1), vh - 1);
          const hit = document.elementFromPoint(x, y);
          const reachable =
            !!hit &&
            (el === hit ||
              el.contains(hit) ||
              hit.contains(el) ||
              !!el.closest('label')?.contains(hit));
          return {
            inside,
            reachable,
            label: `${el.tagName.toLowerCase()} "${(el.textContent || (el as HTMLInputElement).name || '').trim().slice(0, 20)}"`,
          };
        });
        if (!result.inside) blocked.push(`outside viewport: ${result.label}`);
        if (!result.reachable) blocked.push(`covered: ${result.label}`);
      }
      expect(blocked).toEqual([]);
    });
  }
});
