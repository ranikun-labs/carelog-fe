import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router';

import { EmptyState } from '@/components/common/EmptyState';
import { CustomerCard } from '@/components/customers/CustomerCard';
import {
  AdaptiveSurface,
  AdaptiveSurfaceContent,
  useOptionalAdaptiveHost,
} from '@/components/layout/adaptiveHostContext';
import { buttonVariants } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { buildAppCustomerCreatePath } from '@/constants/routes';
import { useTranslation } from '@/i18n/I18nContext';
import { getCarelogLoadMessageKey } from '@/integrations/carelog/errorMapping';
import { cn } from '@/lib/utils';
import { useCustomerStore } from '@/state/CustomerStoreContext';

export function CustomersPage() {
  const isPrimaryScrollPane = usePrimaryScrollPane();
  const { t } = useTranslation();
  const adaptiveHost = useOptionalAdaptiveHost();
  const customerStore = useCustomerStore();
  const { customers } = customerStore;
  const scrollSurfaceRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface || !adaptiveHost) return;
    scrollSurface.scrollTop = adaptiveHost.customers.listScrollTop;
  }, [adaptiveHost]);

  useEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;
    const updateScrollPosition = () => {
      adaptiveHost?.setCustomerListScrollTop(scrollSurface.scrollTop);
    };
    scrollSurface.addEventListener('scroll', updateScrollPosition, { passive: true });
    return () => scrollSurface.removeEventListener('scroll', updateScrollPosition);
  }, [adaptiveHost]);

  return (
    <AdaptiveSurface
      ref={scrollSurfaceRef}
      majorSurface="customer-list"
      data-customers-page
      data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
      data-root-scroll-surface="customers-list"
      className="h-full min-h-full overflow-y-auto p-4 pt-8 md:p-6 md:pt-10"
    >
      <AdaptiveSurfaceContent policy="scan">
        {/* 한 줄에 못 들어가면(글자 확대) 버튼이 다음 줄로 내려간다. 제목은 칸을 채우고 줄바꿈한다(RPL-624). */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex-1">
            <h1 className="type-page-title text-foreground break-keep">{t('customers.title')}</h1>
            <p className="type-supporting text-text-secondary mt-1 break-keep">
              {t('customers.description')}
            </p>
          </div>
          {customers.length > 0 ? (
            <Link
              to={buildAppCustomerCreatePath()}
              className={cn(
                buttonVariants({ variant: 'strong', size: 'sm' }),
                'ml-auto max-w-full shrink-0 text-center whitespace-normal',
              )}
              data-customer-add-cta
            >
              + {t('customers.add')}
            </Link>
          ) : null}
        </header>

        {customerStore.loadState === 'loading' ? (
          <p role="status" aria-busy="true" className="type-body text-text-secondary mt-6">
            {t('customers.loadingLabel')}
          </p>
        ) : customerStore.loadState === 'error' ? (
          <ErrorState
            className="mt-6"
            title={
              customerStore.error
                ? t(getCarelogLoadMessageKey(customerStore.error))
                : t('carelog.unknown')
            }
            action={
              <button
                type="button"
                className={buttonVariants({ variant: 'subtle' })}
                onClick={() => void customerStore.refresh().catch(() => undefined)}
              >
                {t('schedule.retry')}
              </button>
            }
          />
        ) : customers.length === 0 ? (
          <div data-customers-empty className="mt-6">
            <EmptyState
              title={t('customers.emptyTitle')}
              description={t('customers.emptyDescription')}
              action={
                <Link
                  to={buildAppCustomerCreatePath()}
                  className={cn(
                    buttonVariants({ variant: 'strong', size: 'lg' }),
                    // 글자 확대·영어에서 폭을 넘지 않게 줄바꿈한다(RPL-670).
                    'mt-2 max-w-full text-center whitespace-normal',
                  )}
                  data-first-customer-cta
                >
                  {t('customers.firstCustomerAction')}
                </Link>
              }
            />
          </div>
        ) : (
          <ul className="divide-border mt-6 divide-y">
            {customers.map((customer) => (
              <li key={customer.id}>
                <CustomerCard
                  customer={customer}
                  isSelected={adaptiveHost?.customers.selectedCustomerId === customer.id}
                  onSelect={
                    adaptiveHost ? () => adaptiveHost.selectCustomer(customer.id) : undefined
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </AdaptiveSurfaceContent>
    </AdaptiveSurface>
  );
}
