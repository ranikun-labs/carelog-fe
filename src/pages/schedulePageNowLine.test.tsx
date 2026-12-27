import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import type { CustomerEvent } from '@/domain/customerEvent';
import { I18nProvider } from '@/i18n/I18nContext';
import { SchedulePage } from '@/pages/SchedulePage';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';

const visit = (id: string, hour: number, day = 11): CustomerEvent => ({
  id,
  customerId: 'customer-1',
  status: 'PLANNED',
  scheduledAt: new Date(2026, 7, day, hour).toISOString(),
  descriptor: id,
});

const events = [visit('first', 14), visit('second', 16), visit('tomorrow', 9, 12)];

function renderAt(now: Date) {
  vi.setSystemTime(now);
  render(
    <MemoryRouter initialEntries={['/app/schedule']}>
      <I18nProvider locale="ko">
        <CustomerStoreProvider>
          <SchedulePage
            events={events}
            customers={[{ id: 'customer-1', displayName: '가상 고객' }]}
          />
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

const nowTime = () => document.querySelector('[data-now-line] time')?.textContent;
const nextVisitId = () => document.querySelector<HTMLElement>('[data-next-visit]')?.dataset.eventId;
const selectedDate = () =>
  document.querySelector<HTMLElement>('[data-week-strip] [aria-current="date"]')?.dataset.dateKey;
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('SchedulePage "now" line', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    Reflect.deleteProperty(document, 'hidden');
    vi.useRealTimers();
  });

  it('moves on every minute and hands the next visit over, keeping scroll and date', () => {
    renderAt(new Date(2026, 7, 11, 13, 59, 30));
    const surface = document.querySelector<HTMLElement>('[data-schedule-page]')!;
    surface.scrollTop = 120;
    expect(nowTime()).toBe('13:59');
    expect(nextVisitId()).toBe('first');

    act(() => vi.advanceTimersByTime(30_000));
    expect(nowTime()).toBe('14:00');
    expect(nextVisitId()).toBe('first');

    act(() => vi.advanceTimersByTime(60_000));
    expect(nowTime()).toBe('14:01');
    expect(nextVisitId()).toBe('second');
    expect(screen.getByText('정리 필요')).toBeVisible();
    expect(surface.scrollTop).toBe(120);
    expect(selectedDate()).toBe('2026-08-11');
  });

  it('marks only the first listed row when two visits share the nearest time', () => {
    vi.setSystemTime(new Date(2026, 7, 11, 13));
    render(
      <MemoryRouter initialEntries={['/app/schedule']}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider>
            <SchedulePage
              events={[visit('b-same-time', 15), visit('a-same-time', 15), visit('later', 16)]}
              customers={[{ id: 'customer-1', displayName: '가상 고객' }]}
            />
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[data-agenda-row]')];
    expect(rows.map((row) => row.dataset.eventId)).toEqual(['a-same-time', 'b-same-time', 'later']);
    expect(rows.map((row) => row.hasAttribute('data-next-visit'))).toEqual([true, false, false]);
  });

  it('stops while hidden and catches up when the app comes back', () => {
    renderAt(new Date(2026, 7, 11, 13, 0, 0));
    act(() => setHidden(true));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(25 * 60_000));
    expect(nowTime()).toBe('13:00');

    act(() => setHidden(false));
    expect(nowTime()).toBe('13:25');
  });

  it('passes midnight: today moves on, the date being viewed stays', () => {
    renderAt(new Date(2026, 7, 11, 23, 59, 0));
    act(() => vi.advanceTimersByTime(60_000));
    expect(nowTime()).toBe('00:00');
    expect(nextVisitId()).toBe('tomorrow');
    expect(screen.getByRole('button', { name: /^수 12, 오늘/ })).toBeVisible();
    expect(selectedDate()).toBe('2026-08-11');
    expect(screen.getByRole('button', { name: '오늘로 돌아가기' })).toBeVisible();
  });
});

it('opens on today even when the events arrive before the customers', () => {
  const scrolledTo: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolledTo.push(this.dataset.dateKey ?? '');
  };
  const page = (customers: { id: string; displayName: string }[]) => (
    <MemoryRouter initialEntries={['/app/schedule']}>
      <I18nProvider locale="ko">
        <CustomerStoreProvider>
          <SchedulePage events={events} customers={customers} now={new Date(2026, 7, 11, 13)} />
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>
  );
  try {
    const { rerender } = render(page([]));
    expect(scrolledTo).toEqual([]);
    rerender(page([{ id: 'customer-1', displayName: '가상 고객' }]));
    expect(scrolledTo).toEqual(['2026-08-11']);
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});
