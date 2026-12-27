import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

import type { CustomerEvent } from '@/domain/customerEvent';
import { I18nProvider } from '@/i18n/I18nContext';
import { SchedulePage } from '@/pages/SchedulePage';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';
import { EventStoreProvider, useEventStore, type EventStoreValue } from '@/state/EventStoreContext';

const customers = [{ id: 'customer-1', displayName: '박세입' }];
const event = (id: string, scheduledAt: string): CustomerEvent => ({
  id,
  customerId: 'customer-1',
  status: 'PLANNED',
  scheduledAt,
  descriptor: id,
});
const TUESDAY = event('화요일 일정', '2026-08-11T09:00:00+09:00');
const SAVED = event('새로 저장한 일정', '2026-08-13T10:00:00+09:00');

function renderSchedule(list: () => Promise<CustomerEvent[]>) {
  const listSpy = vi.fn(list);
  const port = {
    list: listSpy,
    get: vi.fn(),
    create: vi.fn().mockResolvedValue(SAVED),
    edit: vi.fn(),
    occur: vi.fn(),
    cancel: vi.fn().mockResolvedValue({ ...TUESDAY, status: 'CANCELLED' }),
  };
  let store!: EventStoreValue;
  function StoreProbe() {
    store = useEventStore();
    return null;
  }
  const page = (today: Date) => (
    <MemoryRouter initialEntries={['/app/schedule']}>
      <I18nProvider locale="ko">
        <CustomerStoreProvider>
          <EventStoreProvider port={port}>
            <StoreProbe />
            <SchedulePage now={today} customers={customers} />
          </EventStoreProvider>
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>
  );
  const view = render(page(new Date(2026, 7, 11, 23, 59)));
  return {
    list: listSpy,
    store: () => store,
    setToday: (today: Date) => view.rerender(page(today)),
  };
}

const tap = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('SchedulePage week reads', () => {
  it('reads the week once however many of its dates are tapped', async () => {
    const { list } = renderSchedule(async () => [TUESDAY]);
    await screen.findByText('화요일 일정');
    tap(/^금 14/);
    tap(/^일 16/);
    tap(/^월 10/);
    expect(screen.getByRole('button', { name: /^월 10/ })).toHaveAttribute('aria-pressed', 'true');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('reads again on the next date after a save made the response be thrown away', async () => {
    let release!: (events: CustomerEvent[]) => void;
    const reads = [
      () => new Promise<CustomerEvent[]>((resolve) => (release = resolve)),
      async () => [TUESDAY, SAVED],
    ];
    const { list, store } = renderSchedule(() => reads.shift()!());
    await act(async () => {
      await store().createEvent({
        status: 'PLANNED',
        customerId: 'customer-1',
        scheduledAt: SAVED.scheduledAt!,
      });
    });
    await act(async () => release([TUESDAY]));
    // 버려진 응답이라 화요일 일정은 아직 없다.
    expect(await screen.findByText('새로 저장한 일정')).toBeVisible();
    expect(screen.queryByText('화요일 일정')).not.toBeInTheDocument();

    tap(/^금 14/);
    expect(await screen.findByText('화요일 일정')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
    tap(/^토 15/);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('recovers from a failed read by the retry button or by another date', async () => {
    const fail = () => Promise.reject(new Error('network'));
    const reads = [fail, fail, async () => [TUESDAY]];
    const { list } = renderSchedule(() => reads.shift()!());
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await screen.findByRole('button', { name: '다시 시도' });

    tap(/^금 14/);
    expect(await screen.findByText('화요일 일정')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('shows saved and cancelled events in the open week without another read', async () => {
    const { list, store } = renderSchedule(async () => [TUESDAY]);
    await screen.findByText('화요일 일정');
    await act(async () => {
      await store().createEvent({
        status: 'PLANNED',
        customerId: 'customer-1',
        scheduledAt: SAVED.scheduledAt!,
      });
      await store().cancelEvent(TUESDAY.id);
    });
    expect(screen.getByText('새로 저장한 일정')).toBeVisible();
    expect(screen.getByText('취소됨')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('moves the today mark past midnight without another read', async () => {
    const { list, setToday } = renderSchedule(async () => [TUESDAY]);
    await screen.findByText('화요일 일정');
    setToday(new Date(2026, 7, 12, 0, 1));
    expect(screen.getByRole('button', { name: /^수 12, 오늘/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^화 11/ })).not.toHaveAccessibleName(/오늘/);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
