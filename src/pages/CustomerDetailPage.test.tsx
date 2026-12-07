import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CarelogNetworkError } from '@/integrations/carelog/errors';
import { MemoryRouter, Route, Routes } from 'react-router';

import { CUSTOMER_FIXTURE_RECORDS, landlordTenantScenario } from '@/fixtures/scenarios';
import { SCHEDULE_FIXTURE } from '@/fixtures/schedule';
import { I18nProvider } from '@/i18n/I18nContext';
import { CustomerDetailPage, type CustomerDetailPageProps } from '@/pages/CustomerDetailPage';
import { CustomerFormDraftProvider } from '@/state/CustomerFormDraftContext';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';

const TEST_NOW = new Date('2026-08-11T12:00:00+09:00');

function renderAt(customerId: string, props: CustomerDetailPageProps = {}) {
  render(
    <MemoryRouter initialEntries={[`/app/customers/${customerId}`]}>
      <I18nProvider locale="ko">
        <CustomerStoreProvider initialCustomers={CUSTOMER_FIXTURE_RECORDS}>
          <Routes>
            <Route
              path="/app/customers/:customerId"
              element={
                <CustomerDetailPage
                  {...props}
                  now={props.now ?? TEST_NOW}
                  events={props.events ?? SCHEDULE_FIXTURE.events}
                />
              }
            />
          </Routes>
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe('CustomerDetailPage', () => {
  it.each(['PLANNED', 'OCCURRED'] as const)(
    'returns keyboard focus to the existing add-event trigger after cancelling %s entry',
    async (status) => {
      const createEvent = vi.fn();
      renderAt(landlordTenantScenario.customer.id, { onCreateEvent: createEvent });
      const trigger = screen.getByRole('button', { name: '일정 추가' });
      trigger.focus();
      fireEvent.click(trigger);
      if (status === 'OCCURRED') fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
      const cancel = document.querySelector<HTMLButtonElement>('[data-event-form-cancel]')!;
      cancel.focus();
      expect(cancel).toHaveFocus();
      fireEvent.click(cancel);
      // 닫힘 애니메이션(200ms) 뒤 unmount된다. 제거 자체는 그대로 확인한다.
      await waitFor(() => expect(document.querySelector('[data-event-form]')).toBeNull());
      expect(trigger).toHaveFocus();
      expect(createEvent).not.toHaveBeenCalled();
    },
  );

  it('renders identity, workspace badge, and context for a known customer', () => {
    renderAt(landlordTenantScenario.customer.id);
    expect(
      screen.getByRole('heading', { name: landlordTenantScenario.customer.displayName }),
    ).toBeVisible();
    expect(screen.getByText(landlordTenantScenario.workspace.name)).toBeVisible();
    expect(screen.getByText(landlordTenantScenario.context.summary)).toBeVisible();
    for (const entry of landlordTenantScenario.timeline) {
      expect(screen.getByText(entry.label)).toBeVisible();
    }
    expect(screen.getByRole('button', { name: '일정 추가' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: '다음 일정' })).toBeVisible();
    expect(screen.queryByText('다음 일정 없음')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '일정 상세 열기: 계약 갱신 여부 재확인' }),
    ).toHaveAttribute('href', '/app/events/followup-tenant-1');
    expect(screen.queryByRole('heading', { name: '메모' })).not.toBeInTheDocument();
  });

  it('renders the app not-found surface for an unknown customer id', () => {
    renderAt('does-not-exist');
    expect(screen.getByRole('heading', { name: '페이지를 찾을 수 없어요' })).toBeVisible();
    expect(screen.queryByText('does-not-exist')).not.toBeInTheDocument();
  });

  it('renders only explicit memo evidence with bounded presentation', () => {
    renderAt(landlordTenantScenario.customer.id, {
      memo: '고객이 요청한 긴 메모 '.repeat(20),
    });

    expect(screen.getByRole('heading', { name: '메모' })).toBeVisible();
    expect(screen.getByTestId('customer-memo-copy')).toHaveClass('line-clamp-3');
  });

  it('uses card faces without borders and keeps the workspace as text, with no dark button', () => {
    renderAt(landlordTenantScenario.customer.id, { memo: '짧은 메모' });
    const container = document.body;

    expect(screen.getByTestId('customer-memo-copy')).toHaveClass('bg-card', 'rounded-inset');
    expect(container.querySelector('[data-slot="badge"][class*="bg-brand-subtle"]')).toBeNull();
    expect(screen.getByText(landlordTenantScenario.workspace.name).tagName).toBe('P');
    expect(container.querySelector('[data-add-event]')).not.toHaveClass('bg-primary');
    expect(container.querySelector('[data-assistant-entry="customer"]')).not.toHaveClass(
      'bg-primary',
    );
    expect(
      container.querySelector('[data-customer-detail-page] [class*="border-border-"]'),
    ).toBeNull();
  });

  it('orders context, next event Key Block, memo, then timeline, with no Strong button', () => {
    renderAt(landlordTenantScenario.customer.id, { memo: '짧은 메모' });

    const order = [
      '[data-customer-identity]',
      '[data-customer-upcoming]',
      '[data-customer-memo]',
      '[data-customer-history]',
    ].map((selector) => document.querySelector(selector)!);
    for (let index = 0; index < order.length - 1; index += 1) {
      expect(
        order[index]!.compareDocumentPosition(order[index + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(document.querySelector('[data-customer-detail-page] [class*="bg-primary"]')).toBeNull();
  });

  it('puts the add-event Subtle action inside the next-event Key Block and the AI entry in the header', () => {
    renderAt(landlordTenantScenario.customer.id);

    const keyBlock = document.querySelector('[data-upcoming-key]')!;
    const add = screen.getByRole('button', { name: '일정 추가' });
    expect(keyBlock).toContainElement(add);
    expect(add).toHaveClass('bg-brand-subtle');
    expect(keyBlock.querySelectorAll('time.type-key-value')).toHaveLength(1);

    const ai = document.querySelector<HTMLElement>('[data-assistant-entry="customer"]')!;
    expect(document.querySelector('[data-customer-identity]')).toContainElement(ai);
    expect(keyBlock).not.toContainElement(ai);
    expect(ai).toHaveClass('bg-control', 'min-h-11');
  });

  it('keeps the open inline event form and its values when the page remounts (rotation across the 1-pane/2-pane boundary)', async () => {
    const createEvent = vi.fn();
    const tree = (pageKey: string) => (
      <MemoryRouter initialEntries={[`/app/customers/${landlordTenantScenario.customer.id}`]}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider initialCustomers={CUSTOMER_FIXTURE_RECORDS}>
            <CustomerFormDraftProvider>
              <Routes>
                <Route
                  path="/app/customers/:customerId"
                  element={
                    <CustomerDetailPage
                      key={pageKey}
                      now={TEST_NOW}
                      events={SCHEDULE_FIXTURE.events}
                      onCreateEvent={createEvent}
                    />
                  }
                />
              </Routes>
            </CustomerFormDraftProvider>
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree('portrait'));
    fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
    fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '회전 중 입력' } });
    fireEvent.change(screen.getByLabelText('메모'), { target: { value: '메모 유지' } });

    rerender(tree('landscape'));

    expect(document.querySelector('[data-event-form]')).not.toBeNull();
    expect(screen.getByLabelText('제목')).toHaveValue('회전 중 입력');
    expect(screen.getByLabelText('메모')).toHaveValue('메모 유지');
    expect(screen.getByRole('radio', { name: '지금 기록' })).toBeChecked();

    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-form-cancel]')!);
    rerender(tree('after-cancel'));
    // 닫힘 애니메이션(200ms) 뒤 unmount된다.
    await waitFor(() => expect(document.querySelector('[data-event-form]')).toBeNull());
  });

  it('starts a new inline form empty when re-opened during the exit, so discarded values do not come back', async () => {
    const createEvent = vi.fn();
    renderAt(landlordTenantScenario.customer.id, { onCreateEvent: createEvent });
    fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '버린 값' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-form-cancel]')!);
    // 닫힘 애니메이션(200ms) 안에 다시 연다.
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-add-event]')!);
    expect(screen.getByLabelText('제목')).toHaveValue('');
    await waitFor(() => expect(document.querySelector('[data-event-form]')).not.toBeNull());
    expect(screen.getByLabelText('제목')).toHaveValue('');
    expect(createEvent).not.toHaveBeenCalled();
  });

  // RPL-255 4회차 MAJOR: 응답 유실(미확정) 뒤 같은 초안의 재저장은 같은 Idempotency-Key여야 중복 생성이 없다.
  describe('inline event Idempotency-Key ownership', () => {
    const keyOf = (fn: ReturnType<typeof vi.fn>, index: number) =>
      (fn.mock.calls[index][1] as { idempotencyKey?: string } | undefined)?.idempotencyKey;
    const tree = (pageKey: string, createEvent: ReturnType<typeof vi.fn>) => (
      <MemoryRouter initialEntries={[`/app/customers/${landlordTenantScenario.customer.id}`]}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider initialCustomers={CUSTOMER_FIXTURE_RECORDS}>
            <CustomerFormDraftProvider>
              <Routes>
                <Route
                  path="/app/customers/:customerId"
                  element={
                    <CustomerDetailPage
                      key={pageKey}
                      now={TEST_NOW}
                      events={SCHEDULE_FIXTURE.events}
                      onCreateEvent={createEvent as CustomerDetailPageProps['onCreateEvent']}
                    />
                  }
                />
              </Routes>
            </CustomerFormDraftProvider>
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>
    );
    const fillAndSave = async (createEvent: ReturnType<typeof vi.fn>, calls: number) => {
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-form-submit]')!);
      await waitFor(() => expect(createEvent).toHaveBeenCalledTimes(calls));
      await waitFor(() =>
        expect(document.querySelector('[data-event-form-submit]')).not.toBeDisabled(),
      );
    };

    it('keeps the key when "일정 추가" is clicked again on the open form after a lost response', async () => {
      const createEvent = vi
        .fn()
        .mockRejectedValueOnce(new CarelogNetworkError('lost'))
        .mockRejectedValueOnce(new CarelogNetworkError('lost'));
      render(tree('a', createEvent));
      fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
      fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
      fireEvent.change(screen.getByLabelText('제목'), { target: { value: '중복 금지' } });
      await fillAndSave(createEvent, 1);

      // 열린 폼 위의 상단 "일정 추가" 트리거(제출 버튼과 같은 이름이라 data 속성으로 고른다).
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-add-event]')!);
      expect(screen.getByLabelText('제목')).toHaveValue('중복 금지');
      await fillAndSave(createEvent, 2);

      expect(keyOf(createEvent, 0)).toMatch(/^[0-9a-f-]{36}$/);
      expect(keyOf(createEvent, 1)).toBe(keyOf(createEvent, 0));
    });

    it('keeps the key when the same draft is restored after a remount (rotation)', async () => {
      const createEvent = vi
        .fn()
        .mockRejectedValueOnce(new CarelogNetworkError('lost'))
        .mockRejectedValueOnce(new CarelogNetworkError('lost'));
      const { rerender } = render(tree('portrait', createEvent));
      fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
      fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
      fireEvent.change(screen.getByLabelText('제목'), { target: { value: '회전 후 재저장' } });
      await fillAndSave(createEvent, 1);

      rerender(tree('landscape', createEvent));
      expect(screen.getByLabelText('제목')).toHaveValue('회전 후 재저장');
      await fillAndSave(createEvent, 2);

      expect(keyOf(createEvent, 1)).toBe(keyOf(createEvent, 0));
    });

    it('uses a new key after the draft is discarded and a new form is started', async () => {
      const createEvent = vi.fn().mockRejectedValue(new CarelogNetworkError('lost'));
      render(tree('a', createEvent));
      fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
      fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
      fireEvent.change(screen.getByLabelText('제목'), { target: { value: '같은 제목' } });
      await fillAndSave(createEvent, 1);
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-form-cancel]')!);

      // 닫힘 애니메이션 중에는 제출 버튼도 같은 이름이라 상단 트리거를 data 속성으로 고른다.
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-add-event]')!);
      fireEvent.click(screen.getByRole('radio', { name: '지금 기록' }));
      fireEvent.change(screen.getByLabelText('제목'), { target: { value: '같은 제목' } });
      await fillAndSave(createEvent, 2);

      expect(keyOf(createEvent, 1)).not.toBe(keyOf(createEvent, 0));
    });
  });
});
