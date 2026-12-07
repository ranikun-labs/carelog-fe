import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { CustomerContextSection } from '@/components/customers/CustomerContextSection';
import { CustomerMemo } from '@/components/customers/CustomerMemo';
import { CustomerTimeline } from '@/components/customers/CustomerTimeline';
import { CustomerUpcoming } from '@/components/customers/CustomerUpcoming';
import {
  getOverdueCustomerEvents,
  getUpcomingCustomerEvents,
} from '@/components/customers/customerDetailModel';
import { MotionPanel } from '@/components/common/MotionPanel';
import { PageHeader } from '@/components/common/PageHeader';
import {
  AdaptiveSurface,
  AdaptiveSurfaceContent,
  useOptionalAdaptiveHost,
} from '@/components/layout/adaptiveHostContext';
import { EventSavedNotice } from '@/components/schedule/EventSavedNotice';
import { EventForm, type EventFormSubmitValues } from '@/components/schedule/EventForm';
import { Button, buttonVariants } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import {
  buildAppAssistantPath,
  buildAppCustomerEditPath,
  buildAppCustomersPath,
} from '@/constants/routes';
import type { AssistantNavigationState } from '@/assistant/assistantTypes';
import type { CustomerEvent } from '@/domain/customerEvent';
import { getCarelogLoadMessageKey } from '@/integrations/carelog/errorMapping';
import { useTranslation } from '@/i18n/I18nContext';
import { AppNotFoundPage } from '@/pages/AppNotFoundPage';
import { useCustomerStore } from '@/state/CustomerStoreContext';
import { useOptionalCustomerFormDraft } from '@/state/CustomerFormDraftContext';
import type { EventFormDraft } from '@/state/EventCreateDraftContext';
import { useOptionalEventCreateActivation } from '@/state/EventCreateActivationContext';
import { useOptionalEventStore } from '@/state/EventStoreContext';
import { useOptionalSaveSession } from '@/state/saveSessionContext';
import { useSaveAttempt } from '@/hooks/useSaveAttempt';
import type { IdempotentCreateOptions } from '@/integrations/carelog/idempotency';
import type { EventCreationInput } from '@/state/eventStore';

export interface CustomerDetailPageProps {
  customerId?: string;
  events?: readonly CustomerEvent[];
  now?: Date;
  /** Explicit customer-level memo evidence; legacy context is intentionally not a fallback. */
  memo?: string;
  onCreateEvent?: (
    input: EventCreationInput,
    options?: IdempotentCreateOptions,
  ) => CustomerEvent | undefined | Promise<CustomerEvent>;
}

export function CustomerDetailPage({
  customerId: customerIdProp,
  events,
  now = new Date(),
  memo,
  onCreateEvent,
}: CustomerDetailPageProps) {
  const isPrimaryScrollPane = usePrimaryScrollPane();
  const { customerId: routeCustomerId = '' } = useParams();
  const customerId = customerIdProp ?? routeCustomerId;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const adaptiveHost = useOptionalAdaptiveHost();
  const eventCreateActivation = useOptionalEventCreateActivation();
  const customerStore = useCustomerStore();
  const eventStore = useOptionalEventStore();
  const loadCustomer = customerStore.loadCustomer;
  const loadCustomerDetail = eventStore?.loadCustomerDetail;
  const remoteReadsEnabled = eventStore?.remoteReadsEnabled ?? false;
  const [creatingCustomerId, setCreatingCustomerId] = useState<string | null>(null);
  const [retriedCustomerId, setRetriedCustomerId] = useState<string | null>(null);
  // 새 작성 세션마다 값을 올린다. 닫는 중 다시 열면 같은 패널을 쓰되, 폼 인스턴스는 새로 시작해 버린 값이 되살아나지 않는다.
  const [createSession, setCreateSession] = useState(0);
  // 인라인 일정 폼의 열림·입력값은 draft에도 둔다. 회전으로 1단↔2단이 바뀌어 화면이 다시 마운트돼도 이어 쓴다.
  const draftStore = useOptionalCustomerFormDraft();
  const inlineEventDraft = draftStore?.getInlineEventDraft(customerId);
  // 인라인 생성이 이 방문에서 성공했으면(재마운트 포함) 폼을 다시 열지 않는다. 같은 입력의 재제출을 막는다.
  // 인라인 일정 폼의 저장 시도가 Idempotency-Key를 소유한다(다른 화면과 키 비공유).
  // 초안 저장소가 있으면 초안과 같은 수명(회전·재마운트 복원 시 같은 키), 없으면 이 화면 인스턴스 수명.
  const fallbackSaveAttempt = useSaveAttempt();
  const saveSession = useOptionalSaveSession();
  const inlineSaveKey = `inline-event:${customerId}`;
  const inlineCompleted = saveSession?.saveRecordFor(inlineSaveKey)?.status === 'completed';
  const isCreating =
    !inlineCompleted && (creatingCustomerId === customerId || inlineEventDraft !== undefined);
  useEffect(() => {
    if (inlineCompleted && inlineEventDraft !== undefined) {
      draftStore?.clearInlineEventDraft(customerId);
    }
  }, [customerId, draftStore, inlineCompleted, inlineEventDraft]);
  const handleInlineDraftChange = useCallback(
    (draft: EventFormDraft) => draftStore?.setInlineEventDraft(customerId, draft),
    [customerId, draftStore],
  );
  const currentViewRef = useRef({ customerId, generation: 0 });
  const mountedRef = useRef(true);
  const addEventTriggerRef = useRef<HTMLButtonElement>(null);
  const loadingStatusRef = useRef<HTMLParagraphElement>(null);
  const retryFocusRef = useRef(false);
  const scrollSurfaceRef = useRef<HTMLDivElement>(null);
  const customer = customerStore.getCustomer(customerId);
  const queryNowRef = useRef(now);

  useLayoutEffect(() => {
    retryFocusRef.current = false;
    currentViewRef.current = {
      customerId,
      generation: currentViewRef.current.generation + 1,
    };
  }, [customerId]);

  useEffect(() => {
    if (eventStore?.detailCustomerId !== customerId || !retryFocusRef.current) return;
    const destination =
      loadingStatusRef.current ??
      scrollSurfaceRef.current?.querySelector<HTMLElement>(
        '[role="alert"], [data-customer-upcoming] h2',
      );
    if (!destination) return;
    retryFocusRef.current = false;
    destination.tabIndex = -1;
    destination.focus();
  }, [customerId, eventStore?.detailCustomerId, eventStore?.detailLoadState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!customerStore.remoteReadsEnabled || customer || customerId === '') return;
    if (customerStore.detailLoadState !== 'idle') return;
    void loadCustomer(customerId).catch(() => undefined);
  }, [
    customer,
    customerId,
    customerStore.detailLoadState,
    customerStore.remoteReadsEnabled,
    loadCustomer,
  ]);

  useEffect(() => {
    if (!customer || !remoteReadsEnabled || !loadCustomerDetail || events !== undefined) return;
    void loadCustomerDetail(customer.id, queryNowRef.current).catch(() => undefined);
  }, [customer, events, loadCustomerDetail, remoteReadsEnabled]);

  useLayoutEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface || !adaptiveHost) return;
    scrollSurface.scrollTop = adaptiveHost.customers.detailScrollTop;
  }, [adaptiveHost]);

  useEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;
    const updateScrollPosition = () => {
      adaptiveHost?.setCustomerDetailScrollTop(scrollSurface.scrollTop);
    };
    scrollSurface.addEventListener('scroll', updateScrollPosition, { passive: true });
    return () => scrollSurface.removeEventListener('scroll', updateScrollPosition);
  }, [adaptiveHost]);

  if (!customer) {
    if (customerStore.detailLoadState === 'loading' || customerStore.loadState === 'loading') {
      return (
        <div role="status" aria-busy="true" className="type-body text-text-secondary p-4 md:p-6">
          {t('schedule.loadingLabel')}
        </div>
      );
    }
    if (customerStore.error) {
      return <ErrorState title={t(getCarelogLoadMessageKey(customerStore.error))} />;
    }
    return <AppNotFoundPage />;
  }
  const currentCustomer = customer;
  const snapshot = eventStore?.getCustomerSnapshot(currentCustomer.id);
  const remoteDetail = remoteReadsEnabled && events === undefined;
  const detailMatchesCustomer = eventStore?.detailCustomerId === currentCustomer.id;
  const detailLoading =
    remoteDetail &&
    (!detailMatchesCustomer ||
      eventStore?.detailLoadState === 'idle' ||
      eventStore?.detailLoadState === 'loading');
  const detailFailed =
    remoteDetail && detailMatchesCustomer && eventStore?.detailLoadState === 'error';
  const knownEvents =
    detailFailed && !snapshot
      ? (eventStore?.events ?? []).filter((event) => event.customerId === currentCustomer.id)
      : [];
  const hasDetailData = !remoteDetail || snapshot !== undefined;
  const sourceEvents =
    events ??
    (eventStore?.remoteReadsEnabled
      ? snapshot
        ? [...snapshot.upcoming, ...snapshot.history]
        : knownEvents
      : (eventStore?.events ?? []));
  const customerEvents = [
    ...new Map(
      sourceEvents
        .filter((event) => event.customerId === currentCustomer.id)
        .map((event) => [event.id, event]),
    ).values(),
  ];
  const createEvent = onCreateEvent ?? (eventStore ? eventStore.createEvent : undefined);
  const explicitMemo = memo ?? currentCustomer.customerMemo;

  const openEvent = adaptiveHost
    ? (event: CustomerEvent, options?: { openOccurrence?: boolean }) =>
        adaptiveHost.selectCustomerEvent(currentCustomer.id, event.id, options)
    : undefined;

  const assistantNavigation: AssistantNavigationState = {
    context: { kind: 'customer', customerId: currentCustomer.id },
    returnTo: { kind: 'customer-detail', customerId: currentCustomer.id },
  };

  function openAssistant() {
    if (adaptiveHost) {
      adaptiveHost.openAssistant(assistantNavigation);
      return;
    }
    navigate(buildAppAssistantPath(), {
      state: {
        adaptiveRoot: 'customers',
        adaptiveCustomerId: currentCustomer.id,
        assistant: assistantNavigation,
      },
    });
  }

  // 행동 강도: 조회 화면이라 Subtle. Strong 0.
  const addEventButton = (
    <Button
      ref={addEventTriggerRef}
      type="button"
      variant="subtle"
      className="w-full"
      disabled={!createEvent || eventStore?.mutationPending}
      data-add-event
      onClick={() => {
        saveSession?.clearRecord(inlineSaveKey);
        eventCreateActivation?.beginCreateSession();
        // 이미 열린 폼(응답 유실 뒤 입력이 남은 상태 포함)은 저장 시도·입력·폼 key를 모두 유지한다(#73).
        // 닫혀 있거나 닫히는 중(isCreating=false)이면 초안 폐기로 보고 새 빈 폼(#77 createSession)과 새 시도를 시작한다.
        if (!isCreating) {
          draftStore?.resetInlineSaveAttempt(currentCustomer.id);
          fallbackSaveAttempt.reset();
          setCreateSession((session) => session + 1);
        }
        setCreatingCustomerId(currentCustomer.id);
      }}
    >
      {t('customers.detail.addEvent')}
    </Button>
  );

  async function handleCreate(values: EventFormSubmitValues) {
    if (!createEvent) return;
    const viewGeneration = currentViewRef.current.generation;

    const input: EventCreationInput =
      values.status === 'PLANNED'
        ? {
            status: 'PLANNED',
            customerId: currentCustomer.id,
            scheduledAt: values.scheduledAt ?? '',
            ...(values.descriptor ? { descriptor: values.descriptor } : {}),
            ...(values.note ? { note: values.note } : {}),
          }
        : {
            status: 'OCCURRED',
            customerId: currentCustomer.id,
            occurredAt: values.occurredAt ?? '',
            ...(values.descriptor ? { descriptor: values.descriptor } : {}),
            ...(values.note ? { note: values.note } : {}),
          };

    let createdEvent: CustomerEvent | undefined;
    try {
      const saveAttempt =
        draftStore?.getInlineSaveAttempt(currentCustomer.id) ?? fallbackSaveAttempt;
      createdEvent = await saveAttempt.run(input, async (idempotencyKey) =>
        createEvent(input, { idempotencyKey }),
      );
    } catch (error) {
      if (mountedRef.current && currentViewRef.current.generation === viewGeneration) {
        eventCreateActivation?.clearCreateReturnProvenance();
      }
      throw error;
    }
    if (!mountedRef.current || currentViewRef.current.generation !== viewGeneration) return;
    if (createdEvent) {
      eventCreateActivation?.armCreateReturn({
        kind: 'customer-detail',
        customerId: currentCustomer.id,
        eventId: createdEvent.id,
      });
      if (remoteDetail && !snapshot) {
        void loadCustomerDetail?.(currentCustomer.id, queryNowRef.current).catch(() => undefined);
      }
    } else {
      eventCreateActivation?.clearCreateReturnProvenance();
    }
    draftStore?.clearInlineEventDraft(currentCustomer.id);
    setCreatingCustomerId(null);
  }

  return (
    <AdaptiveSurface
      majorSurface="customer-detail"
      data-customer-detail-page
      data-selected-customer-id={currentCustomer.id}
      className="flex h-full flex-col"
    >
      <PageHeader
        title={currentCustomer.displayName}
        backLabel={t('customers.back')}
        onBack={() => navigate(buildAppCustomersPath())}
        trailing={
          <Link
            to={buildAppCustomerEditPath(currentCustomer.id)}
            className={buttonVariants({ variant: 'text', size: 'sm' })}
            data-edit-customer
          >
            {t('customers.detail.edit')}
          </Link>
        }
      />
      <div
        ref={scrollSurfaceRef}
        data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
        data-root-scroll-surface="customers-detail"
        className="flex-1 overflow-y-auto p-4 md:p-6"
      >
        <AdaptiveSurfaceContent policy="readable">
          <section data-customer-identity aria-label={t('customers.detail.title')}>
            {currentCustomer.workspace?.name ? (
              <p className="type-supporting text-text-secondary wrap-anywhere break-keep">
                {currentCustomer.workspace.name}
              </p>
            ) : null}
            {/* "AI에게 물어보기"는 머리 안 Neutral small. 다음 일정(Key Block)보다 약하게, 하지만 현행 위치 맥락은 유지한다. */}
            <Button
              type="button"
              variant="neutral"
              size="sm"
              className="mt-3"
              data-assistant-entry="customer"
              onClick={openAssistant}
            >
              {t('customers.detail.askAssistant')}
            </Button>
            <CustomerContextSection context={currentCustomer.context} />
          </section>

          {detailLoading || (remoteDetail && retriedCustomerId === currentCustomer.id) ? (
            <p
              ref={loadingStatusRef}
              role="status"
              tabIndex={-1}
              className="type-body text-text-secondary mt-8"
            >
              {detailLoading
                ? t('schedule.loadingLabel')
                : detailFailed
                  ? t('schedule.errorTitle')
                  : t('customers.detail.eventsLoaded')}
            </p>
          ) : null}
          {detailFailed ? (
            <div className="bg-card rounded-inset mt-8 space-y-3 p-4">
              <p role="alert" className="type-body text-danger font-semibold break-keep">
                {eventStore?.detailError
                  ? t(getCarelogLoadMessageKey(eventStore.detailError))
                  : t('schedule.errorDescription')}
              </p>
              {snapshot ? (
                <p className="type-body text-text-secondary break-keep">
                  {t('customers.detail.staleEvents')}
                </p>
              ) : null}
              {!snapshot && knownEvents.length > 0 ? (
                <p className="type-body text-text-secondary break-keep">
                  {t('customers.detail.partialEvents')}
                </p>
              ) : null}
              <Button
                type="button"
                variant="neutral"
                onClick={() => {
                  retryFocusRef.current = true;
                  setRetriedCustomerId(currentCustomer.id);
                  void loadCustomerDetail?.(currentCustomer.id, queryNowRef.current).catch(
                    () => undefined,
                  );
                }}
              >
                {t('schedule.retry')}
              </Button>
            </div>
          ) : null}
          <EventSavedNotice customerId={customerId} />
          {/* 로딩·실패로 다음 일정을 못 그려도 "일정 추가"는 같은 자리(같은 DOM)에 남는다. */}
          <CustomerUpcoming
            events={customerEvents}
            now={now}
            onOpenEvent={openEvent}
            action={addEventButton}
            ready={
              hasDetailData ||
              getUpcomingCustomerEvents(knownEvents, now).length > 0 ||
              getOverdueCustomerEvents(knownEvents, now).length > 0
            }
          />

          {/* 닫힘 애니메이션(200ms) 동안 폼을 유지하려고 열림 여부만 패널에 넘긴다. 닫힌 뒤에는 폼이 마운트되지 않는다. */}
          {/* 고객이 바뀌면 key로 즉시 새로 마운트해, 이전 고객의 폼이 닫힘 애니메이션으로 남지 않게 한다. */}
          <MotionPanel key={currentCustomer.id} open={isCreating && Boolean(createEvent)}>
            {createEvent ? (
              <EventForm
                key={createSession}
                mode="create"
                customerName={currentCustomer.displayName}
                now={now}
                initialValues={inlineEventDraft}
                // 닫는 중(isCreating=false)에는 draft를 다시 쓰지 않는다. 쓰면 방금 지운 draft가 되살아난다.
                onDraftChange={isCreating ? handleInlineDraftChange : undefined}
                onDiscard={() => draftStore?.clearInlineEventDraft(currentCustomer.id)}
                saveKey={inlineSaveKey}
                onSubmit={handleCreate}
                onValidationFailure={() => eventCreateActivation?.clearCreateReturnProvenance()}
                onCancel={() => {
                  eventCreateActivation?.clearCreateReturnProvenance();
                  draftStore?.clearInlineEventDraft(currentCustomer.id);
                  setCreatingCustomerId(null);
                  addEventTriggerRef.current?.focus();
                }}
              />
            ) : null}
          </MotionPanel>

          <CustomerMemo memo={explicitMemo} />
          {hasDetailData ? (
            <CustomerTimeline events={customerEvents} onOpenEvent={openEvent} />
          ) : null}
        </AdaptiveSurfaceContent>
      </div>
    </AdaptiveSurface>
  );
}
