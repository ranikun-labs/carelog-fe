import { render, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { EventDetail } from '@/components/schedule/EventDetail';
import { I18nProvider } from '@/i18n/I18nContext';
import type { CustomerEvent } from '@/domain/customerEvent';

it('keeps the opened event revision after a refreshed event arrives', async () => {
  const original: CustomerEvent = {
    id: 'event',
    customerId: 'customer',
    status: 'PLANNED',
    scheduledAt: '2026-12-01T10:00:00Z',
    note: '처음',
    revision: 1,
  };
  const onEdit = vi.fn().mockResolvedValue(original);
  const view = (event: CustomerEvent) => (
    <MemoryRouter>
      <I18nProvider locale="ko">
        <EventDetail
          event={event}
          customerName="합성 고객"
          customerPath="/"
          now={new Date('2026-11-27T00:00:00Z')}
          onEdit={onEdit}
        />
      </I18nProvider>
    </MemoryRouter>
  );
  const { container, rerender } = render(view(original));
  fireEvent.click(container.querySelector('[data-event-action="edit"]')!);
  rerender(view({ ...original, note: '다른 사용자 변경', revision: 2 }));
  fireEvent.change(container.querySelector('[data-event-field="note"]')!, {
    target: { value: '나의 편집' },
  });
  fireEvent.submit(container.querySelector('[data-event-form]')!);
  await waitFor(() => expect(onEdit).toHaveBeenCalled());
  expect(onEdit.mock.calls[0][1]).toMatchObject({ revision: 1, note: '처음' });
});

it('preserves the draft on conflict and requires review of the latest revision before retry', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const original: CustomerEvent = {
    id: 'event',
    customerId: 'customer',
    status: 'PLANNED',
    descriptor: 'old purpose',
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'old note',
    revision: 1,
  };
  const latest: CustomerEvent = {
    ...original,
    descriptor: 'new purpose',
    scheduledAt: '2026-12-02T12:00:00Z',
    note: 'other note',
    revision: 2,
  };
  const onEdit = vi.fn().mockRejectedValueOnce(new CarelogHttpError(409)).mockResolvedValue(latest);
  const reload = vi.fn().mockResolvedValue(latest);
  const { container } = render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <EventDetail
          event={original}
          customerName="고객"
          customerPath="/"
          now={new Date('2026-11-27T00:00:00Z')}
          onEdit={onEdit}
          onReloadConflict={reload}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.click(container.querySelector('[data-event-action="edit"]')!);
  fireEvent.change(container.querySelector('[data-event-field="note"]')!, {
    target: { value: 'my draft' },
  });
  fireEvent.submit(container.querySelector('[data-event-form]')!);
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(container.textContent).toContain('최신 내용 확인 후 계속 수정'));
  expect((container.querySelector('[data-event-field="note"]') as HTMLTextAreaElement).value).toBe(
    'my draft',
  );
  expect((container.querySelector('[data-event-form-submit]') as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(
    [...container.querySelectorAll('button')].find(
      (button) => button.textContent === '최신 내용 확인 후 계속 수정',
    )!,
  );
  expect(
    (container.querySelector('[data-event-field="descriptor"]') as HTMLInputElement).value,
  ).toBe('new purpose');
  expect(
    (container.querySelector('[data-event-field="scheduledAt"]') as HTMLInputElement).value,
  ).toBe('2026-12-02T12:00');
  expect((container.querySelector('[data-event-field="note"]') as HTMLTextAreaElement).value).toBe(
    'my draft',
  );
  fireEvent.submit(container.querySelector('[data-event-form]')!);
  await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2));
  expect(onEdit.mock.calls[1][1]).toMatchObject({ revision: 2, note: 'other note' });
});

it('allows closing a conflicted draft when the latest event cannot be fetched', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const event: CustomerEvent = {
    id: 'event',
    customerId: 'customer',
    status: 'PLANNED',
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'old',
    revision: 1,
  };
  const { container } = render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <EventDetail
          event={event}
          customerName="고객"
          customerPath="/"
          now={new Date('2026-11-27T00:00:00Z')}
          onEdit={vi.fn().mockRejectedValue(new CarelogHttpError(409))}
          onReloadConflict={vi.fn().mockRejectedValue(new Error('offline'))}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.click(container.querySelector('[data-event-action="edit"]')!);
  fireEvent.change(container.querySelector('[data-event-field="note"]')!, {
    target: { value: 'draft' },
  });
  fireEvent.submit(container.querySelector('[data-event-form]')!);
  await waitFor(() => expect(container.textContent).toContain('다시 불러오기'));
  const close = container.querySelector('[data-event-form-cancel]') as HTMLButtonElement;
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  expect(container.querySelector('[data-event-form]')).toBeNull();
});

it.each(['occur', 'cancel'] as const)(
  'uses the revision captured when %s confirmation opened',
  async (action) => {
    const original: CustomerEvent = {
      id: 'event',
      customerId: 'customer',
      status: 'PLANNED',
      scheduledAt: '2026-12-01T10:00:00Z',
      revision: 1,
    };
    const callback = vi.fn().mockResolvedValue(original);
    const view = (event: CustomerEvent) => (
      <MemoryRouter>
        <I18nProvider locale="ko">
          <EventDetail
            event={event}
            customerName="고객"
            customerPath="/"
            now={new Date('2026-11-27T00:00:00Z')}
            onOccurEvent={callback}
            onCancelEvent={callback}
          />
        </I18nProvider>
      </MemoryRouter>
    );
    const { container, rerender } = render(view(original));
    fireEvent.click(container.querySelector(`[data-event-action="${action}"]`)!);
    rerender(view({ ...original, revision: 2, scheduledAt: '2026-12-02T11:00:00Z' }));
    fireEvent.click(
      container.querySelector(
        action === 'occur' ? '[data-event-occurrence-confirm]' : '[data-event-cancel-confirm]',
      )!,
    );
    await waitFor(() => expect(callback).toHaveBeenCalled());
    if (action === 'occur')
      expect(callback).toHaveBeenCalledWith(original.scheduledAt, 1, original.id);
    else expect(callback).toHaveBeenCalledWith(1, original.id);
  },
);

it.each(['occur', 'cancel'] as const)(
  'blocks repeated %s confirmation after a revision conflict',
  async (action) => {
    const { CarelogHttpError } = await import('@/integrations/carelog/errors');
    const event: CustomerEvent = {
      id: 'event',
      customerId: 'customer',
      status: 'PLANNED',
      scheduledAt: '2026-12-01T10:00:00Z',
      revision: 1,
    };
    const callback = vi.fn().mockRejectedValue(new CarelogHttpError(409));
    const reload = vi.fn().mockResolvedValue({ ...event, revision: 2 });
    const { container } = render(
      <MemoryRouter>
        <I18nProvider locale="ko">
          <EventDetail
            event={event}
            customerName="고객"
            customerPath="/"
            now={new Date('2026-11-27T00:00:00Z')}
            onOccurEvent={callback}
            onCancelEvent={callback}
            onReloadAction={reload}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
    fireEvent.click(container.querySelector(`[data-event-action="${action}"]`)!);
    const confirm = container.querySelector(
      action === 'occur' ? '[data-event-occurrence-confirm]' : '[data-event-cancel-confirm]',
    ) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm.disabled).toBe(true));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledTimes(1);
  },
);

it('keeps lifecycle actions blocked until the conflicted refresh is applied', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const event: CustomerEvent = {
    id: 'event',
    customerId: 'customer',
    status: 'PLANNED',
    scheduledAt: '2026-12-01T10:00:00Z',
    revision: 1,
  };
  let finish!: (value: CustomerEvent) => void;
  const reload = vi.fn(
    () =>
      new Promise<CustomerEvent>((resolve) => {
        finish = resolve;
      }),
  );
  const callback = vi.fn().mockRejectedValue(new CarelogHttpError(409));
  const view = (value: CustomerEvent) => (
    <MemoryRouter>
      <I18nProvider locale="ko">
        <EventDetail
          event={value}
          customerName="고객"
          customerPath="/"
          now={new Date('2026-11-27T00:00:00Z')}
          onOccurEvent={callback}
          onCancelEvent={callback}
          onReloadAction={reload}
        />
      </I18nProvider>
    </MemoryRouter>
  );
  const { container, rerender } = render(view(event));
  fireEvent.click(container.querySelector('[data-event-action="occur"]')!);
  fireEvent.click(container.querySelector('[data-event-occurrence-confirm]')!);
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  fireEvent.click(container.querySelector('[data-event-occurrence-cancel]')!);
  expect(
    (container.querySelector('[data-event-action="occur"]') as HTMLButtonElement).disabled,
  ).toBe(true);
  finish({ ...event, revision: 2 });
  await waitFor(() =>
    expect(
      (container.querySelector('[data-event-action="occur"]') as HTMLButtonElement).disabled,
    ).toBe(true),
  );
  rerender(view({ ...event, revision: 2 }));
  await waitFor(() =>
    expect(
      (container.querySelector('[data-event-action="occur"]') as HTMLButtonElement).disabled,
    ).toBe(false),
  );
});

it('rejects confirmation for a different event even if revisions match', async () => {
  const event: CustomerEvent = {
    id: 'a',
    customerId: 'customer',
    status: 'PLANNED',
    scheduledAt: '2026-12-01T10:00:00Z',
    revision: 1,
  };
  const callback = vi.fn();
  const view = (value: CustomerEvent) => (
    <MemoryRouter>
      <I18nProvider locale="ko">
        <EventDetail
          event={value}
          customerName="고객"
          customerPath="/"
          now={new Date('2026-11-27T00:00:00Z')}
          onOccurEvent={callback}
        />
      </I18nProvider>
    </MemoryRouter>
  );
  const { container, rerender } = render(view(event));
  fireEvent.click(container.querySelector('[data-event-action="occur"]')!);
  rerender(view({ ...event, id: 'b' }));
  fireEvent.click(container.querySelector('[data-event-occurrence-confirm]')!);
  expect(callback).not.toHaveBeenCalled();
});

it.each([true, false])(
  'accepts a newer event after conflict refresh (render intermediate: %s)',
  async (intermediate) => {
    const { CarelogHttpError } = await import('@/integrations/carelog/errors');
    const event: CustomerEvent = {
      id: 'event',
      customerId: 'customer',
      status: 'PLANNED',
      scheduledAt: '2026-12-01T10:00:00Z',
      revision: 1,
    };
    const callback = vi.fn().mockRejectedValue(new CarelogHttpError(409));
    const reload = vi.fn().mockResolvedValue({ ...event, revision: 2 });
    const view = (value: CustomerEvent) => (
      <MemoryRouter>
        <I18nProvider locale="ko">
          <EventDetail
            event={value}
            customerName="고객"
            customerPath="/"
            now={new Date('2026-11-27T00:00:00Z')}
            onOccurEvent={callback}
            onReloadAction={reload}
          />
        </I18nProvider>
      </MemoryRouter>
    );
    const { container, rerender } = render(view(event));
    fireEvent.click(container.querySelector('[data-event-action="occur"]')!);
    fireEvent.click(container.querySelector('[data-event-occurrence-confirm]')!);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    fireEvent.click(container.querySelector('[data-event-occurrence-cancel]')!);
    if (intermediate) rerender(view({ ...event, revision: 2 }));
    rerender(view({ ...event, revision: 3 }));
    await waitFor(() =>
      expect(
        (container.querySelector('[data-event-action="occur"]') as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  },
);
