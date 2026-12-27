import { act, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, vi } from 'vitest';

import type { CustomerEvent } from '@/domain/customerEvent';
import { I18nProvider } from '@/i18n/I18nContext';
import { SchedulePage } from '@/pages/SchedulePage';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';

const now = new Date('2026-08-11T12:00:00+09:00');
const customers = [{ id: 'customer-1', displayName: '박세입' }];
const events: CustomerEvent[] = [
  {
    id: 'today',
    customerId: 'customer-1',
    status: 'PLANNED',
    scheduledAt: '2026-08-11T09:00:00+09:00',
    descriptor: '오늘 일정',
  },
  {
    id: 'far',
    customerId: 'customer-1',
    status: 'PLANNED',
    scheduledAt: '2026-08-20T10:00:00+09:00',
    descriptor: '먼 날짜 일정',
  },
  {
    id: 'near',
    customerId: 'customer-1',
    status: 'PLANNED',
    scheduledAt: '2026-08-11T15:00:00+09:00',
    descriptor: '같은 날 다른 일정',
  },
];

/** 일정 화면을 마운트한 채로 라우터 이동(같은 라우트, 새 state)을 한다. 재마운트 없이 대상을 처리해야 한다. */
function Navigator({ to, state }: { to: string; state: Record<string, unknown> | null }) {
  const navigate = useNavigate();
  useEffect(() => {
    if (to) navigate(to, { state });
  }, [navigate, state, to]);
  return null;
}

function renderWithTarget(target: { to: string; state: Record<string, unknown> | null } | null) {
  return render(
    <MemoryRouter initialEntries={['/app/schedule']}>
      <I18nProvider locale="ko">
        <CustomerStoreProvider>
          <Routes>
            <Route
              path="/app/schedule"
              element={<SchedulePage now={now} customers={customers} events={events} />}
            />
          </Routes>
          {target ? <Navigator to={target.to} state={target.state} /> : null}
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe('schedule page target navigation without remount (MAJOR-02 regression)', () => {
  let scrollTargets: string[];
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  beforeEach(() => {
    scrollTargets = [];
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: HTMLElement) {
        scrollTargets.push(this.dataset.eventId ?? this.dataset.dateKey ?? '');
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: originalScrollIntoView,
    });
    vi.restoreAllMocks();
  });

  it('scrolls to a target on another date when the page is already mounted', async () => {
    renderWithTarget({
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'far', targetDateKey: '2026-08-20' },
    });
    await waitFor(() => expect(scrollTargets).toContain('far'));
    expect(screen.getByText('먼 날짜 일정')).toBeInTheDocument();
  });

  it('scrolls to a target on the same date when the page is already mounted', async () => {
    renderWithTarget({
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'near', targetDateKey: '2026-08-11' },
    });
    await waitFor(() => expect(scrollTargets).toContain('near'));
  });

  it('keeps the saved date when the jump had to be aligned again', async () => {
    // 첫 맞춤(640) 뒤 레이아웃이 밀려 행이 화면 밖이 되고, 다시 맞추면 900에 선다.
    const alignedTops = [640, 900];
    let jumps = 0;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: HTMLElement) {
        const surface = this.closest<HTMLElement>('[data-schedule-page]')!;
        if (this.dataset.eventId === 'far') {
          surface.scrollTop = alignedTops[Math.min(jumps, 1)]!;
          jumps += 1;
        }
      },
    });
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const surface = this.closest<HTMLElement>('[data-schedule-page]');
      const isOutside = this.dataset.eventId === 'far' && surface?.scrollTop !== 900;
      return isOutside ? new DOMRect(0, 5000, 10, 10) : originalRect.call(this);
    });
    const { container } = renderWithTarget({
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'far', targetDateKey: '2026-08-20' },
    });
    await waitFor(() => expect(jumps).toBe(2));
    const surface = container.querySelector<HTMLElement>('[data-schedule-page]')!;
    // 다시 맞춘 스크롤이 내는 이벤트. 사용자가 움직인 게 아니므로 날짜가 바뀌면 안 된다.
    act(() => {
      surface.dispatchEvent(new Event('scroll'));
      surface.dispatchEvent(new Event('scroll'));
    });
    expect(
      container.querySelector('[data-week-strip] button[aria-pressed="true"]'),
    ).toHaveAttribute('data-date-key', '2026-08-20');
  });

  it('after a target was handled, a later render does not scroll to it again', async () => {
    const { rerender } = renderWithTarget({
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'near', targetDateKey: '2026-08-11' },
    });
    await waitFor(() => expect(scrollTargets).toContain('near'));
    const count = scrollTargets.length;
    rerender(
      <MemoryRouter initialEntries={['/app/schedule']}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider>
            <Routes>
              <Route
                path="/app/schedule"
                element={<SchedulePage now={now} customers={customers} events={[...events]} />}
              />
            </Routes>
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await act(async () => undefined);
    expect(scrollTargets.length).toBe(count);
  });
});

describe('navigation target request lifecycle (#52 race)', () => {
  let scrollTargets: string[];
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  beforeEach(() => {
    scrollTargets = [];
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: HTMLElement) {
        scrollTargets.push(this.dataset.eventId ?? this.dataset.dateKey ?? '');
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: originalScrollIntoView,
    });
    vi.useRealTimers();
  });

  it('a request cancelled by a re-render before its frame still runs once the frame arrives', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const target = {
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'far', targetDateKey: '2026-08-20' },
    };
    const tree = (now: Date) => (
      <MemoryRouter initialEntries={['/app/schedule']}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider>
            <Routes>
              <Route
                path="/app/schedule"
                element={<SchedulePage now={now} customers={customers} events={events} />}
              />
            </Routes>
            <Navigator to={target.to} state={target.state} />
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree(new Date('2026-08-11T12:00:00+09:00')));
    await act(async () => undefined);
    // 프레임이 오기 전에 같은 화면이 다시 그려지며(오늘 날짜가 바뀜) 예약이 취소·재예약된다.
    rerender(tree(new Date('2026-08-12T12:00:00+09:00')));
    await act(async () => undefined);
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(scrollTargets).toContain('far');
  });

  it('when two targets arrive in a row, the last target wins', async () => {
    const { rerender } = renderWithTarget({
      to: '/app/schedule',
      state: { adaptiveRoot: 'schedule', targetEventId: 'today', targetDateKey: '2026-08-11' },
    });
    await waitFor(() => expect(scrollTargets).toContain('today'));
    rerender(
      <MemoryRouter initialEntries={['/app/schedule']}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider>
            <Routes>
              <Route
                path="/app/schedule"
                element={<SchedulePage now={now} customers={customers} events={events} />}
              />
            </Routes>
            <Navigator
              to="/app/schedule"
              state={{
                adaptiveRoot: 'schedule',
                targetEventId: 'near',
                targetDateKey: '2026-08-11',
              }}
            />
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(scrollTargets.at(-1)).toBe('near'));
  });
});
