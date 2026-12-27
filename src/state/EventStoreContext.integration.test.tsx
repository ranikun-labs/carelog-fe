import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CustomerEvent } from '@/domain/customerEvent';
import { EventStoreProvider, useEventStore } from '@/state/EventStoreContext';

const serverEvent: CustomerEvent = {
  id: 'server-event-id',
  customerId: 'server-customer-id',
  status: 'PLANNED',
  scheduledAt: '2026-08-20T10:00:00+09:00',
};

function Probe() {
  const store = useEventStore();
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          void store
            .loadSchedule({ from: '2026-08-17T00:00:00+09:00', to: '2026-08-24T00:00:00+09:00' })
            .catch(() => undefined)
        }
      >
        load
      </button>
      <button
        type="button"
        onClick={() =>
          void store
            .createEvent({
              status: 'PLANNED',
              customerId: serverEvent.customerId,
              scheduledAt: '2026-08-20T10:00:00+09:00',
            })
            .catch(() => undefined)
        }
      >
        create
      </button>
      <p data-testid="event-id">{store.events.at(-1)?.id}</p>
      <p data-testid="event-state">{store.scheduleLoadState}</p>
    </div>
  );
}

describe('CustomerEventStore production async boundary', () => {
  it('requests a bounded schedule and reconciles the server event', async () => {
    const port = {
      list: vi.fn().mockResolvedValue([serverEvent]),
      get: vi.fn(),
      create: vi.fn().mockResolvedValue({ ...serverEvent, id: 'server-created-event' }),
      edit: vi.fn(),
      occur: vi.fn(),
      cancel: vi.fn(),
    };
    render(
      <EventStoreProvider port={port}>
        <Probe />
      </EventStoreProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'load' }));
    await waitFor(() =>
      expect(screen.getByTestId('event-id')).toHaveTextContent('server-event-id'),
    );
    expect(port.list).toHaveBeenCalledWith({
      from: '2026-08-17T00:00:00+09:00',
      to: '2026-08-24T00:00:00+09:00',
      limit: 100,
    });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await waitFor(() =>
      expect(screen.getByTestId('event-id')).toHaveTextContent('server-created-event'),
    );
  });
});

const WEEK_A = { from: '2026-08-17T00:00:00+09:00', to: '2026-08-24T00:00:00+09:00' };
const WEEK_B = { from: '2026-08-24T00:00:00+09:00', to: '2026-08-31T00:00:00+09:00' };

function manyEvents(count: number, prefix: string): CustomerEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: prefix + '-' + String(index),
    customerId: serverEvent.customerId,
    status: 'PLANNED' as const,
    scheduledAt: '2026-08-18T10:00:00+09:00',
  }));
}

function TruncationProbe({ week }: { week: { current: 'a' | 'b' } }) {
  const store = useEventStore();
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          void store.loadSchedule(week.current === 'a' ? WEEK_A : WEEK_B).catch(() => undefined)
        }
      >
        load
      </button>
      <button
        type="button"
        onClick={() =>
          void store
            .createEvent({
              status: 'PLANNED',
              customerId: serverEvent.customerId,
              scheduledAt: '2026-08-20T10:00:00+09:00',
            })
            .catch(() => undefined)
        }
      >
        create
      </button>
      <p data-testid="state">{store.scheduleLoadState}</p>
      <p data-testid="truncated">{String(store.scheduleMayBeTruncated)}</p>
      <p data-testid="count">{store.events.length}</p>
    </div>
  );
}

function renderTruncation(list: (query: { from: string }) => Promise<CustomerEvent[]>) {
  const create = vi.fn().mockResolvedValue({ ...serverEvent, id: 'created-event' });
  const port = {
    list: vi.fn(list),
    get: vi.fn(),
    create,
    edit: vi.fn(),
    occur: vi.fn(),
    cancel: vi.fn(),
  } as unknown as Parameters<typeof EventStoreProvider>[0]['port'];
  const week: { current: 'a' | 'b' } = { current: 'a' };
  const utils = render(
    <EventStoreProvider port={port}>
      <TruncationProbe week={week} />
    </EventStoreProvider>,
  );
  const select = (next: 'a' | 'b') => {
    week.current = next;
    fireEvent.click(screen.getByRole('button', { name: 'load' }));
  };
  return { ...utils, port: { create }, select };
}

describe('schedule truncation flag (server limit 100)', () => {
  it('stays false for 99 events and turns on at exactly 100', async () => {
    const r99 = renderTruncation(async () => manyEvents(99, 'a'));
    r99.select('a');
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('99'));
    expect(screen.getByTestId('truncated')).toHaveTextContent('false');
    r99.unmount();

    renderTruncation(async () => manyEvents(100, 'a')).select('a');
    await waitFor(() => expect(screen.getByTestId('truncated')).toHaveTextContent('true'));
  });

  it('stays false for an empty week once the read has completed', async () => {
    renderTruncation(async () => []).select('a');
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('ready'));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(screen.getByTestId('truncated')).toHaveTextContent('false');
  });

  it('keeps the flag when a save lands during a reload of the same 100-event week', async () => {
    let reloadCalls = 0;
    let releaseReload: ((events: CustomerEvent[]) => void) | undefined;
    const view = renderTruncation((query) => {
      if (query.from !== WEEK_A.from) return Promise.resolve([]);
      reloadCalls += 1;
      if (reloadCalls === 1) return Promise.resolve(manyEvents(100, 'a'));
      if (reloadCalls === 2) {
        return new Promise<CustomerEvent[]>((resolve) => {
          releaseReload = resolve;
        });
      }
      return Promise.resolve(manyEvents(100, 'a'));
    });
    view.select('a');
    await waitFor(() => expect(screen.getByTestId('truncated')).toHaveTextContent('true'));
    view.select('a');
    await waitFor(() => expect(reloadCalls).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await waitFor(() => expect(view.port.create).toHaveBeenCalled());
    releaseReload?.(manyEvents(100, 'a'));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('ready'));
    // 버려진 응답은 목록을 바꾸지 않으므로 상한 여부도 마지막으로 반영한 응답 값 그대로다.
    expect(reloadCalls).toBe(2);
    expect(screen.getByTestId('count')).toHaveTextContent('101');
    expect(screen.getByTestId('truncated')).toHaveTextContent('true');
  });

  it('is not turned on by saving one event into a 99-event week', async () => {
    const view = renderTruncation(async () => manyEvents(99, 'a'));
    view.select('a');
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('99'));
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await waitFor(() => expect(view.port.create).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('100'));
    expect(screen.getByTestId('truncated')).toHaveTextContent('false');
  });

  it('keeps the flag when saving into a 100-event week', async () => {
    const view = renderTruncation(async () => manyEvents(100, 'a'));
    view.select('a');
    await waitFor(() => expect(screen.getByTestId('truncated')).toHaveTextContent('true'));
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await waitFor(() => expect(view.port.create).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('101'));
    expect(screen.getByTestId('truncated')).toHaveTextContent('true');
  });

  it('is decided again when another week is loaded', async () => {
    const view = renderTruncation(async (query) =>
      query.from === WEEK_A.from ? manyEvents(100, 'a') : manyEvents(3, 'b'),
    );
    view.select('a');
    await waitFor(() => expect(screen.getByTestId('truncated')).toHaveTextContent('true'));
    view.select('b');
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('3'));
    expect(screen.getByTestId('truncated')).toHaveTextContent('false');
  });

  it('keeps the flag paired with the last published list when a newer read fails', async () => {
    let failNext = false;
    const view = renderTruncation(async (query) => {
      if (failNext) throw new Error('network');
      return query.from === WEEK_A.from ? manyEvents(100, 'a') : [];
    });
    view.select('a');
    await waitFor(() => expect(screen.getByTestId('truncated')).toHaveTextContent('true'));
    failNext = true;
    view.select('b');
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('error'));
    expect(screen.getByTestId('count')).toHaveTextContent('100');
    expect(screen.getByTestId('truncated')).toHaveTextContent('true');
  });

  it('ignores a late 100-event response that a newer 2-event read already superseded', async () => {
    let releaseA: ((events: CustomerEvent[]) => void) | undefined;
    const view = renderTruncation((query) => {
      if (query.from === WEEK_A.from) {
        return new Promise<CustomerEvent[]>((resolve) => {
          releaseA = resolve;
        });
      }
      return Promise.resolve(manyEvents(2, 'b'));
    });
    view.select('a');
    view.select('b');
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('2'));
    releaseA?.(manyEvents(100, 'a'));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.getByTestId('truncated')).toHaveTextContent('false');
    expect(screen.getByTestId('count')).toHaveTextContent('2');
  });
});
