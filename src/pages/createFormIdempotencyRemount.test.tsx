import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  MemoryRouter,
  Outlet,
  Route,
  RouterProvider,
  Routes,
  createMemoryRouter,
} from 'react-router';
import { useEffect, useState } from 'react';
import { vi } from 'vitest';

import { LeaveGuardDataRouterScope } from '@/components/common/LeaveGuard';
import { I18nProvider } from '@/i18n/I18nContext';
import { CarelogNetworkError } from '@/integrations/carelog/errors';
import { createInMemoryCustomerPort } from '@/integrations/carelog/inMemoryPorts';
import { CustomerCreatePage } from '@/pages/CustomerCreatePage';
import { EventCreatePage } from '@/pages/EventCreatePage';
import { CustomerFormDraftProvider } from '@/state/CustomerFormDraftContext';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';
import { EventCreateActivationProvider } from '@/state/EventCreateActivationContext';
import { EventCreateDraftProvider } from '@/state/EventCreateDraftContext';
import { EventStoreProvider } from '@/state/EventStoreContext';
import { SaveSessionProvider } from '@/state/saveSessionContext';
import type { CustomerRecord } from '@/types/customer';

// RPL-255: 회전·재마운트로 같은 초안이 복원되면, 응답 유실(미확정) 뒤 재저장은 같은 Idempotency-Key여야
// 서버 중복 생성이 없다. 저장 시도는 초안과 같은 수명이다.
const customer: CustomerRecord = {
  id: 'customer-1',
  displayName: '박세입',
  workspace: { id: 'workspace-1', name: 'Carelog' },
};

const keyOf = (fn: ReturnType<typeof vi.fn>, index: number) =>
  (fn.mock.calls[index][1] as { idempotencyKey?: string } | undefined)?.idempotencyKey;

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const remountHandle: { bump: () => void } = { bump: () => undefined };
function Remountable({ render: element }: { render: (key: number) => React.ReactNode }) {
  const [key, setKey] = useState(0);
  useEffect(() => {
    remountHandle.bump = () => setKey((value) => value + 1);
  }, []);
  return <>{element(key)}</>;
}
const remount = () => act(() => remountHandle.bump());

describe('create form Idempotency-Key survives a remount that restores the draft', () => {
  it('customer create: same key after remount + resubmit of the restored draft', async () => {
    const create = vi.fn().mockRejectedValue(new CarelogNetworkError('lost'));
    const port = { ...createInMemoryCustomerPort([customer]), create };
    const router = createMemoryRouter(
      [
        {
          path: '/app',
          element: (
            <I18nProvider locale="ko">
              <CustomerStoreProvider initialCustomers={[customer]} port={port}>
                <CustomerFormDraftProvider>
                  <SaveSessionProvider>
                    <LeaveGuardDataRouterScope>
                      <Outlet />
                    </LeaveGuardDataRouterScope>
                  </SaveSessionProvider>
                </CustomerFormDraftProvider>
              </CustomerStoreProvider>
            </I18nProvider>
          ),
          children: [
            {
              path: 'customers/new',
              element: <Remountable render={(key) => <CustomerCreatePage key={key} />} />,
            },
          ],
        },
      ],
      { initialEntries: ['/app/customers/new'] },
    );
    render(<RouterProvider router={router} />);
    fireEvent.change(document.querySelector('[data-customer-field="displayName"]')!, {
      target: { value: '중복 금지 고객' },
    });
    fireEvent.click(document.querySelector('[data-customer-form-submit]')!);
    await flush();
    expect(create).toHaveBeenCalledTimes(1);

    remount();
    await flush();
    expect(document.querySelector('[data-customer-field="displayName"]')).toHaveValue(
      '중복 금지 고객',
    );
    fireEvent.click(document.querySelector('[data-customer-form-submit]')!);
    await flush();
    expect(create).toHaveBeenCalledTimes(2);
    expect(keyOf(create, 0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(create, 1)).toBe(keyOf(create, 0));
  });

  describe('event create', () => {
    const now = new Date(2026, 7, 11, 12, 0, 0);
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('same key after remount + resubmit of the restored draft', async () => {
      const create = vi.fn().mockRejectedValue(new CarelogNetworkError('lost'));
      const port = {
        list: vi.fn().mockResolvedValue([]),
        get: vi.fn(),
        create,
        edit: vi.fn(),
        occur: vi.fn(),
        cancel: vi.fn(),
      };
      render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/app/events/new',
              state: { adaptiveRoot: 'schedule', targetDateKey: '2026-08-15' },
            },
          ]}
        >
          <I18nProvider locale="ko">
            <EventCreateActivationProvider>
              <CustomerStoreProvider initialCustomers={[customer]}>
                <EventStoreProvider port={port} initialEvents={[]}>
                  <EventCreateDraftProvider>
                    <Routes>
                      <Route
                        path="/app/events/new"
                        element={
                          <Remountable render={(key) => <EventCreatePage key={key} now={now} />} />
                        }
                      />
                    </Routes>
                  </EventCreateDraftProvider>
                </EventStoreProvider>
              </CustomerStoreProvider>
            </EventCreateActivationProvider>
          </I18nProvider>
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByRole('button', { name: '박세입' }));
      fireEvent.change(screen.getByLabelText('제목'), { target: { value: '중복 금지 일정' } });
      fireEvent.change(screen.getByLabelText('예정 시각'), {
        target: { value: '2026-08-15T10:30' },
      });
      fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
      await flush();
      expect(create).toHaveBeenCalledTimes(1);

      remount();
      await flush();
      expect(screen.getByLabelText('제목')).toHaveValue('중복 금지 일정');
      fireEvent.click(screen.getByRole('button', { name: '일정 추가' }));
      await flush();
      expect(create).toHaveBeenCalledTimes(2);
      expect(keyOf(create, 1)).toBe(keyOf(create, 0));
    });
  });
});
