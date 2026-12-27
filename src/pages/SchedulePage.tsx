import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { StateView } from '@ranikun-labs/react-ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { EmptyState } from '@/components/common/EmptyState';
import {
  AdaptiveSurface,
  AdaptiveSurfaceContent,
  useOptionalAdaptiveHost,
} from '@/components/layout/adaptiveHostContext';
import { AgendaSkeleton } from '@/components/schedule/AgendaSkeleton';
import { DateSection } from '@/components/schedule/DateSection';
import {
  buildAgendaSections,
  getAgendaDateKey,
  getDateKeyFromDate,
  getOverdueEvents,
  getWeekDaysForDate,
} from '@/components/schedule/agendaModel';
import { EventSavedNotice } from '@/components/schedule/EventSavedNotice';
import { OverdueCue } from '@/components/schedule/OverdueCue';
import { WeekStrip } from '@/components/schedule/WeekStrip';
import { Button, buttonVariants } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { Notice } from '@/components/ui/notice';
import {
  buildAppCustomerCreatePath,
  buildAppCustomersPath,
  buildAppEventCreatePath,
  buildAppEventDetailPath,
} from '@/constants/routes';
import type { CustomerEvent } from '@/domain/customerEvent';
import { getCarelogLoadMessageKey } from '@/integrations/carelog/errorMapping';
import { buildVisibleScheduleRange } from '@/integrations/carelog/timeRange';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';
import { useCustomerStore } from '@/state/CustomerStoreContext';
import { useOptionalEventCreateActivation } from '@/state/EventCreateActivationContext';
import { useOptionalEventStore } from '@/state/EventStoreContext';
import type { ScheduleCustomer } from '@/types/customer';

const MAX_POST_SAVE_SCROLL_ATTEMPTS = 20;

export type ScheduleLoadState = 'ready' | 'loading' | 'error';

export interface SchedulePageProps {
  events?: readonly CustomerEvent[];
  customers?: readonly ScheduleCustomer[];
  now?: Date;
  loadState?: ScheduleLoadState;
  scheduleMayBeTruncated?: boolean;
  onRetry?: () => void;
}

interface ScheduleNavigationState {
  targetEventId?: string;
  targetDateKey?: string;
  targetScrollTop?: number;
}

function readScheduleNavigationState(value: unknown): ScheduleNavigationState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const state = value as Record<string, unknown>;
  return {
    ...(typeof state.targetEventId === 'string' ? { targetEventId: state.targetEventId } : {}),
    ...(typeof state.targetDateKey === 'string' ? { targetDateKey: state.targetDateKey } : {}),
    ...(typeof state.targetScrollTop === 'number' && Number.isFinite(state.targetScrollTop)
      ? { targetScrollTop: Math.max(0, state.targetScrollTop) }
      : {}),
  };
}

export function SchedulePage({
  events,
  customers,
  now = new Date(),
  loadState,
  scheduleMayBeTruncated,
  onRetry,
}: SchedulePageProps) {
  const isPrimaryScrollPane = usePrimaryScrollPane();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const adaptiveHost = useOptionalAdaptiveHost();
  const eventCreateActivation = useOptionalEventCreateActivation();
  const customerStore = useCustomerStore();
  const eventStore = useOptionalEventStore();
  const loadSchedule = eventStore?.loadSchedule;
  const remoteReadsEnabled = eventStore?.remoteReadsEnabled ?? false;
  const scheduleCustomers: readonly ScheduleCustomer[] =
    customers ?? customerStore.customers.map(({ id, displayName }) => ({ id, displayName }));
  const hasNoCustomers = scheduleCustomers.length === 0;
  const sourceEvents = events ?? eventStore?.events ?? [];
  const effectiveLoadState = loadState ?? eventStore?.scheduleLoadState ?? 'ready';
  const mayBeTruncated = scheduleMayBeTruncated ?? eventStore?.scheduleMayBeTruncated ?? false;
  const scheduleNavigation = readScheduleNavigationState(location.state);
  const todayDateKey = getDateKeyFromDate(now);
  const [localSelectedDateKey, setLocalSelectedDateKey] = useState(
    adaptiveHost?.schedule.selectedDateKey ?? scheduleNavigation?.targetDateKey ?? todayDateKey,
  );
  const selectedDateKey = adaptiveHost?.schedule.selectedDateKey ?? localSelectedDateKey;
  const initialScrollTop =
    scheduleNavigation?.targetScrollTop ?? adaptiveHost?.schedule.scrollTop ?? 0;
  const initialAgendaTargetId =
    scheduleNavigation?.targetEventId ?? adaptiveHost?.schedule.selectedEventId ?? null;
  const [todayVisible, setTodayVisible] = useState(() =>
    scheduleNavigation?.targetScrollTop === undefined ? true : selectedDateKey === todayDateKey,
  );
  const [selectionRequest, setSelectionRequest] = useState(0);
  const scrollSurfaceRef = useRef<HTMLElement>(null);
  const stickyHeadRef = useRef<HTMLDivElement>(null);
  // 고정 머리가 목록을 가리는 높이(px). 고정이 풀리면 0. 날짜 제목 여백과 활성 날짜 계산이 같은 값을 쓴다.
  const [stickyHeadOffset, setStickyHeadOffset] = useState(0);
  const didInitialAnchor = useRef(false);
  const didSkipInitialScroll = useRef(false);
  const initialAnchor = useRef<{ top: number; height: number; at: number } | null>(null);
  const pendingAgendaTargetId = useRef<string | null>(initialAgendaTargetId);
  const shouldScrollToSelection = useRef(!(initialScrollTop > 0 && !initialAgendaTargetId));
  const explicitlySelectedDateKey = useRef<string | null>(null);
  const highlightedEventId = eventStore?.highlightedEventId ?? null;

  const setSelectedDateKey = useCallback(
    (dateKey: string) => {
      setLocalSelectedDateKey(dateKey);
      adaptiveHost?.setScheduleDate(dateKey);
    },
    [adaptiveHost],
  );

  const weekDays = useMemo(() => getWeekDaysForDate(selectedDateKey, now), [now, selectedDateKey]);
  const eventDateKeys = useMemo(
    () => new Set(sourceEvents.map((event) => getAgendaDateKey(event))),
    [sourceEvents],
  );
  const overdueEvents = useMemo(() => getOverdueEvents(sourceEvents, now), [now, sourceEvents]);
  const sections = useMemo(
    () => buildAgendaSections(sourceEvents, todayDateKey, selectedDateKey),
    [selectedDateKey, sourceEvents, todayDateKey],
  );
  const showTruncatedNotice =
    effectiveLoadState === 'ready' && !hasNoCustomers && mayBeTruncated && sourceEvents.length > 0;

  // 머리 높이는 안내·정리 필요가 생기거나 사라질 때, 폭이 바뀔 때, 글자 크기로 고정이 풀릴 때 다시 잰다.
  useLayoutEffect(() => {
    const head = stickyHeadRef.current;
    if (!head) return;
    const measure = () => {
      const sticky = getComputedStyle(head).position === 'sticky';
      const next = sticky ? Math.ceil(head.getBoundingClientRect().height) : 0;
      setStickyHeadOffset((current) => (current === next ? current : next));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(head);
    const mutations = new MutationObserver(measure);
    mutations.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-text-scaled', 'style', 'class'],
    });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  const showOverdueCue =
    effectiveLoadState === 'ready' &&
    !hasNoCustomers &&
    sourceEvents.length > 0 &&
    overdueEvents.length > 0;
  const sectionSignature = sections.map((section) => section.dateKey).join('|');

  useEffect(() => {
    if (!remoteReadsEnabled || !loadSchedule || events !== undefined) return;
    void loadSchedule(buildVisibleScheduleRange(selectedDateKey)).catch(() => undefined);
  }, [events, loadSchedule, remoteReadsEnabled, selectedDateKey]);

  const retrySchedule =
    onRetry ??
    (() => {
      if (!remoteReadsEnabled || !loadSchedule) return;
      void loadSchedule(buildVisibleScheduleRange(selectedDateKey)).catch(() => undefined);
    });

  useEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;

    if (!pendingAgendaTargetId.current && initialScrollTop > 0) {
      scrollSurface.scrollTop = initialScrollTop;
    }

    const updateScrollPosition = () => {
      adaptiveHost?.setScheduleScrollTop(scrollSurface.scrollTop);
    };
    scrollSurface.addEventListener('scroll', updateScrollPosition, { passive: true });
    return () => scrollSurface.removeEventListener('scroll', updateScrollPosition);
  }, [adaptiveHost, initialScrollTop]);

  useEffect(() => {
    if (effectiveLoadState !== 'ready' || sourceEvents.length === 0) return;
    if (!shouldScrollToSelection.current) return;
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;
    const targetEventId = pendingAgendaTargetId.current;
    const element = targetEventId
      ? Array.from(
          scrollSurface.querySelectorAll<HTMLElement>('[data-agenda-row][data-event-id]'),
        ).find((candidate) => candidate.dataset.eventId === targetEventId)
      : scrollSurface.querySelector<HTMLElement>(
          `[data-agenda-section][data-date-key="${selectedDateKey}"]`,
        );
    if (!element || typeof element.scrollIntoView !== 'function') return;

    const isInitialAnchor = !didInitialAnchor.current;
    const isPostSaveJump = Boolean(targetEventId) && didInitialAnchor.current;
    element.scrollIntoView({
      // smooth로 하면 스크롤 도중 레이아웃(scrollHeight)이 바뀌어 중단되고 재시도도 없다.
      behavior: 'auto',
      block: targetEventId || !didInitialAnchor.current ? 'center' : 'start',
    });
    if (isInitialAnchor) {
      initialAnchor.current = {
        top: scrollSurface.scrollTop,
        height: scrollSurface.scrollHeight,
        at: performance.now(),
      };
    }
    didInitialAnchor.current = true;

    if (!isPostSaveJump) {
      pendingAgendaTargetId.current = null;
      shouldScrollToSelection.current = false;
      return;
    }

    // 저장 직후 점프는 행이 스크롤 영역 안에 들어온 것을 확인한 뒤에만 목표를 지운다.
    // 레이아웃이 자리 잡는 몇 프레임 동안 어긋나면 같은 목표로 다시 맞춘다.
    let attempts = 0;
    let frame = 0;
    const settle = () => {
      const surfaceRect = scrollSurface.getBoundingClientRect();
      const rowRect = element.getBoundingClientRect();
      const isInside = rowRect.top >= surfaceRect.top && rowRect.bottom <= surfaceRect.bottom;
      if (isInside || attempts >= MAX_POST_SAVE_SCROLL_ATTEMPTS) {
        pendingAgendaTargetId.current = null;
        shouldScrollToSelection.current = false;
        return;
      }
      attempts += 1;
      element.scrollIntoView({ behavior: 'auto', block: 'center' });
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [
    effectiveLoadState,
    selectedDateKey,
    sectionSignature,
    selectionRequest,
    sourceEvents.length,
  ]);

  useEffect(() => {
    if (effectiveLoadState !== 'ready' || sourceEvents.length === 0) return;
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;

    const updateActiveDate = () => {
      if (didInitialAnchor.current && !didSkipInitialScroll.current) {
        didSkipInitialScroll.current = true;
        return;
      }

      // 첫 앵커 직후 글꼴·레이아웃이 자리 잡으며 스크롤 높이가 바뀌면 브라우저가 scroll 이벤트를 더 낸다.
      // 사용자가 움직인 게 아니므로 무시한다 — 안 그러면 가운데 정렬된 오늘이 위 날짜로 밀리거나
      // 맨 아래 보정으로 마지막 날짜가 선택돼 오늘이 풀린다. 이동량이 4px 이내이거나 높이 변화량으로
      // 설명되면 정착 이벤트로 보고 기준 위치를 새로 잡는다(높이 변화보다 크게 움직인 사용자 스크롤은 통과).
      const anchor = initialAnchor.current;
      if (anchor && performance.now() - anchor.at < 1000) {
        const settleTolerance = Math.max(4, Math.abs(scrollSurface.scrollHeight - anchor.height));
        if (Math.abs(scrollSurface.scrollTop - anchor.top) <= settleTolerance) {
          initialAnchor.current = {
            ...anchor,
            top: scrollSurface.scrollTop,
            height: scrollSurface.scrollHeight,
          };
          return;
        }
      }

      const surfaceRect = scrollSurface.getBoundingClientRect();
      // 고정 머리 아래에서 시작하는 첫 날짜. 스크롤 맞춤(scroll-margin)과 같은 값이다.
      const headBottom = surfaceRect.top + stickyHeadOffset;
      const sectionElements = Array.from(
        scrollSurface.querySelectorAll<HTMLElement>('[data-agenda-section][data-date-key]'),
      );
      const sectionRects = sectionElements
        .map((element) => ({
          dateKey: element.dataset.dateKey ?? '',
          top: element.getBoundingClientRect().top,
        }))
        .filter(({ dateKey }) => dateKey.length > 0);

      const isAtBottom =
        scrollSurface.scrollHeight > scrollSurface.clientHeight &&
        scrollSurface.scrollTop + scrollSurface.clientHeight >= scrollSurface.scrollHeight - 1;
      const nearest = isAtBottom
        ? sectionRects.at(-1)
        : (sectionRects.find(({ top }) => top >= headBottom) ?? sectionRects.at(-1));

      if (!nearest) return;
      shouldScrollToSelection.current = false;
      setSelectedDateKey(nearest.dateKey);
      setTodayVisible(nearest.dateKey === todayDateKey);
    };

    scrollSurface.addEventListener('scroll', updateActiveDate, { passive: true });

    return () => scrollSurface.removeEventListener('scroll', updateActiveDate);
  }, [
    effectiveLoadState,
    sectionSignature,
    setSelectedDateKey,
    sourceEvents.length,
    stickyHeadOffset,
    todayDateKey,
  ]);

  useEffect(() => {
    if (effectiveLoadState !== 'ready' || sourceEvents.length === 0) return;
    const scrollSurface = scrollSurfaceRef.current;
    const todayAnchor = scrollSurface?.querySelector<HTMLElement>('[data-today-anchor]');
    if (!scrollSurface || !todayAnchor || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setTodayVisible(entry.isIntersecting);
      },
      { root: scrollSurface, threshold: 0.35 },
    );
    observer.observe(todayAnchor);
    return () => observer.disconnect();
  }, [effectiveLoadState, sectionSignature, sourceEvents.length, todayDateKey]);

  useEffect(() => {
    if (!eventStore || !highlightedEventId) return;
    const timeoutId = window.setTimeout(() => {
      eventStore.clearHighlight(highlightedEventId);
    }, 1600);
    return () => window.clearTimeout(timeoutId);
  }, [eventStore, highlightedEventId]);

  const selectDate = useCallback(
    (dateKey: string, targetEventId?: string) => {
      explicitlySelectedDateKey.current = dateKey;
      pendingAgendaTargetId.current = targetEventId ?? null;
      shouldScrollToSelection.current = true;
      setSelectionRequest((request) => request + 1);
      setSelectedDateKey(dateKey);
      setTodayVisible(dateKey === todayDateKey);
    },
    [setSelectedDateKey, todayDateKey],
  );

  // 같은 화면에서 새 목표 이동(저장 뒤 등)을 처리한다. 마운트 시점 초기값만 보면 재마운트가 없을 때 대상을 놓친다.
  // 처리한 location.key는 기록해 같은 이동을 다시 처리하지 않는다(사용자의 수동 스크롤을 빼앗지 않음).
  // 요청 생명주기: 예약(effect) → 실행(프레임 콜백, 여기서만 완료 표시) → 취소(cleanup, 완료 표시 없음 → 재예약 가능).
  // 새 이동(location.key 변경)이 오면 이전 예약은 cleanup으로 취소되어 마지막 이동이 이긴다.
  const handledNavigationKeyRef = useRef(location.key);
  useEffect(() => {
    if (handledNavigationKeyRef.current === location.key) return;
    const target = readScheduleNavigationState(location.state);
    if (!target?.targetEventId && !target?.targetDateKey) {
      handledNavigationKeyRef.current = location.key;
      return;
    }
    // 다음 프레임에 처리한다. 이동 직후 렌더와 겹치면 스크롤 대상 행이 아직 없을 수 있다.
    const frameId = window.requestAnimationFrame(() => {
      handledNavigationKeyRef.current = location.key;
      selectDate(target.targetDateKey ?? selectedDateKey, target.targetEventId);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [location.key, location.state, selectDate, selectedDateKey]);

  const openEvent = useCallback(
    (event: CustomerEvent) => {
      const targetDateKey = getAgendaDateKey(event);
      if (adaptiveHost) {
        adaptiveHost.selectEvent(event.id, { root: 'schedule', targetDateKey });
        return;
      }
      navigate(buildAppEventDetailPath(event.id));
    },
    [adaptiveHost, navigate],
  );

  const openEventCreate = useCallback(() => {
    eventCreateActivation?.beginCreateSession();
    const renderedSelectedDateKey = scrollSurfaceRef.current?.querySelector<HTMLElement>(
      '[data-week-strip] button[aria-current="date"]',
    )?.dataset.dateKey;
    const entryDateKey =
      explicitlySelectedDateKey.current ?? renderedSelectedDateKey ?? selectedDateKey;
    const entryScrollTop =
      scrollSurfaceRef.current?.scrollTop ?? adaptiveHost?.schedule.scrollTop ?? 0;
    if (adaptiveHost) {
      adaptiveHost.setScheduleDate(entryDateKey);
      adaptiveHost.setScheduleScrollTop(entryScrollTop);
    }

    navigate(buildAppEventCreatePath(), {
      state: {
        adaptiveRoot: 'schedule',
        targetDateKey: entryDateKey,
        targetScrollTop: entryScrollTop,
      },
    });
  }, [adaptiveHost, eventCreateActivation, navigate, selectedDateKey]);

  const jumpToLatestOverdue = useCallback(() => {
    const latestOverdue = overdueEvents[0];
    if (!latestOverdue) return;
    selectDate(getAgendaDateKey(latestOverdue), latestOverdue.id);
  }, [overdueEvents, selectDate]);

  return (
    <AdaptiveSurface
      ref={scrollSurfaceRef}
      majorSurface="schedule"
      data-schedule-page
      data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
      data-root-scroll-surface="schedule"
      className="h-full min-h-full overflow-y-auto"
    >
      {/* scan 폭 720: 1024~1179 가로·1280 세로에서 행이 944px 이상으로 늘어나 한눈에 읽기 어려운 문제를 막는다. */}
      <AdaptiveSurfaceContent policy="scan" className="max-w-[45rem] xl:max-w-[45rem]">
        <header className="flex items-start justify-between gap-4 px-4 pt-8 pb-3 md:px-6 md:pt-10">
          <div className="min-w-0">
            <h1 className="type-page-title text-foreground break-keep">{t('schedule.title')}</h1>
            <p className="type-supporting text-text-secondary mt-1 break-keep">
              {t('schedule.description')}
            </p>
          </div>
        </header>

        {/* 고정 영역: "+ 일정"·정리 필요 안내·주간 띠. 오늘로 자동 스크롤돼 열려도 항상 화면 안에 있다(F3 C-03). */}
        <div ref={stickyHeadRef} data-schedule-sticky className="bg-page schedule-sticky-head">
          <div className="flex items-center gap-2 px-4 pt-2 md:px-6">
            {showOverdueCue ? (
              <OverdueCue count={overdueEvents.length} onSelect={jumpToLatestOverdue} />
            ) : (
              <div className="min-w-0 flex-1" />
            )}
            {/* 훑어보러 오는 화면이라 "+ 일정"은 Subtle(Strong 0). 고객 0명 빈 상태 CTA만 Strong 1. */}
            <Button
              type="button"
              variant="subtle"
              size="sm"
              className="shrink-0"
              aria-label={t('schedule.addEvent')}
              data-schedule-add-event
              onClick={openEventCreate}
            >
              {t('schedule.addEvent')}
            </Button>
          </div>
          {/* 100건 상한 안내는 주간 띠 바로 위 고정 영역에 둔다. 아래 목록 끝에 두면 처음 열 때 화면 밖에 있다. */}
          {showTruncatedNotice ? (
            <div className="px-4 pb-2 md:px-6">
              <Notice tone="info">{t('schedule.truncatedNotice')}</Notice>
            </div>
          ) : null}
          <WeekStrip
            days={weekDays}
            selectedDateKey={selectedDateKey}
            eventDateKeys={eventDateKeys}
            onSelect={selectDate}
          />
          {/* 저장 알림은 떠 있는 요소라 본문을 밀지 않는다(설계 §1.6). 목록 행 위치가 바뀌지 않는다. */}
          <EventSavedNotice />
        </div>

        {effectiveLoadState === 'loading' ? (
          <AgendaSkeleton />
        ) : effectiveLoadState === 'error' ? (
          <ErrorState
            className="mx-4 mt-4 md:mx-6"
            title={t('schedule.errorTitle')}
            description={
              eventStore?.error
                ? t(getCarelogLoadMessageKey(eventStore.error))
                : t('schedule.errorDescription')
            }
            action={
              <button
                type="button"
                className={buttonVariants({ variant: 'subtle' })}
                onClick={retrySchedule}
              >
                {t('schedule.retry')}
              </button>
            }
          />
        ) : hasNoCustomers ? (
          <div className="bg-card rounded-card mx-4 mt-4 md:mx-6">
            <StateView
              kind="empty"
              title={t('schedule.emptyCustomersTitle')}
              description={t('schedule.emptyCustomersDescription')}
              action={{
                label: t('schedule.emptyCustomersFirstAction'),
                href: buildAppCustomerCreatePath(),
                render: (props) => (
                  <Link
                    to={props.href}
                    className={cn(props.className, 'mt-2 min-h-(--control-h)')}
                    data-slot={props['data-slot']}
                    data-schedule-first-customer-cta
                    aria-label={t('schedule.emptyCustomersFirstAction')}
                  >
                    {props.children}
                  </Link>
                ),
              }}
            />
          </div>
        ) : sourceEvents.length === 0 ? (
          <div className="bg-card rounded-card mx-4 mt-4 md:mx-6">
            <EmptyState
              title={t('schedule.emptyTitle')}
              description={t('schedule.emptyDescription')}
              action={
                <Link
                  to={buildAppCustomersPath()}
                  className={cn(buttonVariants({ variant: 'subtle' }), 'mt-2')}
                  aria-label={t('schedule.emptyCustomersAction')}
                >
                  {t('schedule.emptyCustomersAction')}
                </Link>
              }
            />
          </div>
        ) : (
          <>
            {!todayVisible ? (
              <div className="px-4 pt-2 md:px-6">
                <button
                  type="button"
                  onClick={() => selectDate(todayDateKey)}
                  className={buttonVariants({ variant: 'text', size: 'sm' })}
                >
                  {t('schedule.todayReturn')}
                </button>
              </div>
            ) : null}

            <div data-agenda className="mt-4 flex flex-col gap-6 px-4 pb-8 md:px-6">
              {sections.map((section) => (
                <DateSection
                  key={section.dateKey}
                  section={section}
                  customers={scheduleCustomers}
                  now={now}
                  onOpen={openEvent}
                  highlightedEventId={highlightedEventId}
                  mayBeTruncated={mayBeTruncated}
                  scrollMarginTop={stickyHeadOffset}
                />
              ))}
            </div>
          </>
        )}
      </AdaptiveSurfaceContent>
    </AdaptiveSurface>
  );
}
