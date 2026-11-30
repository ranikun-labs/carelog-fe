import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { cn as sharedCn } from '@ranikun-labs/react-ui';
import { buttonVariants } from '@/components/ui/button';
import { cn as localCn } from '@/lib/utils';

import {
  CUSTOMER_FIXTURE_RECORDS,
  landlordTenantScenario,
  therapistPatientScenario,
} from '@/fixtures/scenarios';
import { I18nProvider } from '@/i18n/I18nContext';
import { CustomersPage } from '@/pages/CustomersPage';
import { CustomerStoreProvider } from '@/state/CustomerStoreContext';

function renderPage() {
  render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <CustomerStoreProvider initialCustomers={CUSTOMER_FIXTURE_RECORDS}>
          <CustomersPage />
        </CustomerStoreProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe('CustomersPage', () => {
  it('retains existing CTA classes when using the shared cn', () => {
    const variants = [
      [buttonVariants({ variant: 'strong', size: 'sm' }), 'shrink-0'],
      [buttonVariants({ variant: 'strong', size: 'lg' }), 'mt-2'],
    ];
    for (const classes of variants) {
      expect(sharedCn(...classes)).toBe(localCn(...classes));
    }
  });

  it('promotes the non-empty create entrypoint to the primary CTA', () => {
    renderPage();

    const cta = screen.getByRole('link', { name: '+ 고객 추가' });
    expect(cta).toHaveAttribute('href', '/app/customers/new');
    expect(cta).toHaveAttribute('data-customer-add-cta');
    // Foundation: strong 강조(bg-primary). 포커스는 전역 :focus-visible(2px brand, offset 2)이
    // 맡으므로 outline을 끄지 않는 것이 계약이다(실제 outline 값은 e2e가 검증).
    expect(cta).toHaveClass('bg-primary', 'min-h-11');
    expect(cta).not.toHaveClass('outline-none');
    expect(screen.queryByRole('link', { name: '첫 고객 추가' })).not.toBeInTheDocument();
  });

  it('lists both scenario customers with their workspace as a scenario badge', () => {
    renderPage();
    expect(screen.getByText(landlordTenantScenario.customer.displayName)).toBeVisible();
    expect(screen.getByText(therapistPatientScenario.customer.displayName)).toBeVisible();
    expect(screen.getByText(landlordTenantScenario.workspace.name)).toBeVisible();
    expect(screen.getByText(therapistPatientScenario.workspace.name)).toBeVisible();
  });

  it('links each customer to its detail route', () => {
    renderPage();
    const link = screen.getByRole('link', {
      name: new RegExp(landlordTenantScenario.customer.displayName),
    });
    expect(link).toHaveAttribute('href', `/app/customers/${landlordTenantScenario.customer.id}`);
  });

  it('renders the first-use empty state without injecting a fixture customer', () => {
    render(
      <MemoryRouter initialEntries={['/app/customers']}>
        <I18nProvider locale="ko">
          <CustomerStoreProvider initialCustomers={[]}>
            <CustomersPage />
          </CustomerStoreProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText('아직 고객이 없습니다')).toBeVisible();
    const cta = screen.getByRole('link', { name: '첫 고객 추가' });
    expect(cta).toHaveAttribute('href', '/app/customers/new');
    expect(cta).toHaveClass('bg-primary', 'min-h-[54px]');
    expect(screen.queryByRole('link', { name: '+ 고객 추가' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /고객 추가/ })).toHaveLength(1);
    expect(screen.queryByText(landlordTenantScenario.customer.displayName)).not.toBeInTheDocument();
  });
});
