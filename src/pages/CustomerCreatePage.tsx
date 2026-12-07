import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { useSaveAttempt } from '@/hooks/useSaveAttempt';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';

import {
  CustomerForm,
  type CustomerFormSubmitOptions,
  type CustomerFormValues,
} from '@/components/customers/CustomerForm';
import { PageHeader } from '@/components/common/PageHeader';
import { AdaptiveSurface } from '@/components/layout/adaptiveHostContext';
import { buildAppCustomerDetailPath, buildAppCustomersPath } from '@/constants/routes';
import { useTranslation } from '@/i18n/I18nContext';
import { useCustomerStore } from '@/state/CustomerStoreContext';
import { useOptionalCustomerFormDraft } from '@/state/CustomerFormDraftContext';
import { useOptionalSaveSession } from '@/state/saveSessionContext';

export function CustomerCreatePage() {
  const isPrimaryScrollPane = usePrimaryScrollPane();
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 저장 응답이 떠난 뒤 도착할 수 있다. 떠난 화면은 상세로 되돌리지 않는다.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const customerStore = useCustomerStore();
  // 저장 세션: 이 화면이 지금 보이는 업무 대상임을 공급자에 등록한다(떠나면 해제).
  const session = useOptionalSaveSession();
  const setActive = session?.setActive;
  useEffect(() => {
    if (!setActive) return;
    setActive('customer-create', true);
    return () => setActive('customer-create', false);
  }, [setActive]);

  // 이 폼의 저장 시도가 Idempotency-Key를 소유한다(미확정 실패 뒤 같은 본문 재제출만 같은 키).
  // 초안 저장소가 있으면 초안과 같은 수명(재마운트 복원 시 같은 키, 초안 폐기 시 새 키), 없으면 화면 인스턴스 수명.
  const fallbackSaveAttempt = useSaveAttempt();
  const draftStore = useOptionalCustomerFormDraft();

  async function handleSubmit(values: CustomerFormValues, options: CustomerFormSubmitOptions) {
    const saveAttempt = draftStore?.getFormSaveAttempt('create') ?? fallbackSaveAttempt;
    const customer = await saveAttempt.run(values, (idempotencyKey) =>
      customerStore.createCustomer(values, { idempotencyKey }),
    );
    const current = options.isCurrent ? options.isCurrent() : mountedRef.current;
    if (!current) return true;
    // 저장 성공을 확인한 뒤 상세로 옮기므로 이탈 보호를 먼저 놓는다.
    options.allowLeave();

    navigate(buildAppCustomerDetailPath(customer.id), {
      state: {
        adaptiveRoot: 'customers',
        adaptiveCustomerId: customer.id,
      },
    });
    return true;
  }

  return (
    <AdaptiveSurface
      majorSurface="customer-form"
      data-customer-create-page
      className="flex h-full flex-col"
    >
      <PageHeader
        title={t('customers.form.createTitle')}
        backLabel={t('customers.back')}
        onBack={() => navigate(buildAppCustomersPath())}
      />
      <div
        data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
        className="flex-1 scroll-pb-28 overflow-y-auto p-6"
      >
        <CustomerForm
          mode="create"
          draftKey="create"
          saveKey="customer-create"
          onSubmit={handleSubmit}
          onCancel={() => navigate(buildAppCustomersPath())}
        />
      </div>
    </AdaptiveSurface>
  );
}
