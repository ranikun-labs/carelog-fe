import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { MemoryRouter } from 'react-router';

import { AppRouter } from '@/app/AppRouter';
import { AUTH_STATE } from '@/auth/authTypes';
import { useOptionalAuth } from '@/auth/AuthProvider';
import { createInMemoryAuthPort } from '@/auth/inMemoryAuthAdapter';
import { FixtureStateProviders } from '@/components/layout/FixtureStateProviders';
import type {
  ProductStateProvider,
  ProductStateProviderProps,
} from '@/components/layout/ProductionStateProviders';
import { CarelogHttpError } from '@/integrations/carelog/errors';
import { toAuthFailure } from '@/integrations/carelog/errorMapping';
import type { CustomerPort } from '@/integrations/carelog/customerPort';
import { SCHEDULE_FIXTURE } from '@/fixtures/schedule';
import { CUSTOMER_FIXTURE_RECORDS } from '@/fixtures/scenarios';
import { CustomerFormDraftProvider } from '@/state/CustomerFormDraftContext';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';
import { EventCreateDraftProvider } from '@/state/EventCreateDraftContext';
import { EventStoreProvider } from '@/state/EventStoreContext';

const CUSTOMER_ROUTE = '/app/customers/customer-tenant-1';

function createPostLoginStateProviders(customerPort: CustomerPort): ProductStateProvider {
  return function PostLoginStateProviders({ children }: ProductStateProviderProps) {
    const auth = useOptionalAuth();
    const remoteReadsEnabled = auth?.authState.status === AUTH_STATE.AUTHENTICATED;
    const reportFailure = auth?.reportFailure;
    const onFailure = useMemo(
      () => (error: unknown) => {
        const failure = toAuthFailure(error);
        if (failure) reportFailure?.(failure);
      },
      [reportFailure],
    );

    return (
      <CustomerStoreProvider
        port={customerPort}
        remoteReadsEnabled={remoteReadsEnabled}
        onFailure={onFailure}
      >
        <EventStoreProvider initialEvents={SCHEDULE_FIXTURE.events}>
          <CustomerFormDraftProvider>
            <EventCreateDraftProvider>{children}</EventCreateDraftProvider>
          </CustomerFormDraftProvider>
        </EventStoreProvider>
      </CustomerStoreProvider>
    );
  };
}

describe('저장 1건 실패와 전역 인증 배너', () => {
  afterEach(() => {
    delete window.__CARELOG_TEST_INITIALIZATION__;
  });

  it.each(['SERVER', 'NETWORK'] as const)(
    '일정 저장 %s 실패는 폼 안 안내 한 곳만 보이고 전역 배너를 켜지 않는다',
    async (eventCreateFailure) => {
      window.__CARELOG_TEST_INITIALIZATION__ = { eventCreateFailure };
      render(
        <MemoryRouter initialEntries={[CUSTOMER_ROUTE]}>
          <AppRouter
            authPort={createInMemoryAuthPort({ bootstrap: 'authenticated' })}
            stateProviders={FixtureStateProviders}
          />
        </MemoryRouter>,
      );

      fireEvent.click(await screen.findByRole('button', { name: '일정 추가' }));
      const form = document.querySelector<HTMLElement>('[data-event-form]');
      if (!form) throw new Error('Expected the event form to be open.');
      fireEvent.change(form.querySelector('[data-event-field="descriptor"]') as HTMLElement, {
        target: { value: `save failure ${eventCreateFailure}` },
      });
      fireEvent.change(form.querySelector('[data-event-field="scheduledAt"]') as HTMLElement, {
        target: { value: '2099-12-01T10:00' },
      });
      await act(async () => {
        fireEvent.click(form.querySelector('[data-event-form-submit]') as HTMLElement);
      });

      const notice = await waitFor(() => {
        const found = form.querySelector<HTMLElement>('[data-event-form-error]');
        if (!found) throw new Error('Expected the in-form save notice.');
        return found;
      });
      expect(notice).toBeVisible();
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(document.querySelector('[data-auth-operation-error]')).toBeNull();
    },
  );

  it('고객 목록 읽기 503처럼 앱 전체를 쓸 수 없으면 전역 배너를 그대로 표시한다', async () => {
    const list = vi.fn<CustomerPort['list']>(() => Promise.reject(new CarelogHttpError(503)));
    const customerPort: CustomerPort = {
      list,
      get: async (customerId) => {
        const customer = CUSTOMER_FIXTURE_RECORDS.find((candidate) => candidate.id === customerId);
        if (!customer) throw new Error(`Unknown test customer: ${customerId}`);
        return customer;
      },
      create: async (input) => ({ id: 'created-test-customer', displayName: input.displayName }),
      edit: async (customerId, current, input) => ({
        ...current,
        id: customerId,
        displayName: input.displayName,
      }),
    };
    render(
      <MemoryRouter initialEntries={['/app/customers']}>
        <AppRouter
          authPort={createInMemoryAuthPort({ bootstrap: 'authenticated' })}
          stateProviders={createPostLoginStateProviders(customerPort)}
        />
      </MemoryRouter>,
    );

    await waitFor(() => expect(list).toHaveBeenCalled());
    const banner = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-auth-operation-error]');
      if (!found) throw new Error('Expected the app-wide operation banner.');
      return found;
    });
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('서비스가 잠시 응답하지 않아요');
  });
});
