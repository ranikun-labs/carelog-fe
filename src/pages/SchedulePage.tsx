import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { StateView } from '@ranikun-labs/react-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
/** 날짜로 맞춘 뒤 고정 머리와 날짜 제목 사이에 두는 간격(px). */
const DATE_TITLE_GAP_PX = 8;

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
  const didInitialAnchor = useRef(false);
  const didSkipInitialScroll = useRef(false);
  const scrollAnchor = useRef<{ top: number; height: number; at: number } | null>(null);
  const pendingAgendaTargetId = useRef<string | null>(initialAgendaTargetId);
  // 돌아올 때 되살릴 스크롤 위치. 목록이 준비되면 그 자리에 닿을 때까지만 쓴다. 계속 다시 쓰면 사용자의 스크롤을 되돌린다.
  const pendingScrollTop = useRef<number | null>(initialScrollTop > 0 ? initialScrollTop : null);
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
  const showOverdueCue =
    effectiveLoadState === 'ready' &&
    !hasNoCustomers &&
    sourceEvents.length > 0 &&
    overdueEvents.length > 0;
  const sectionSignature = sections.map((section) => section.dateKey).join('|');

  // 지금 화면이 불러왔거나 불러오는 중인 주. 실패하거나 버려진 조회는 지워, 같은 주의 다른 날짜로도 다시 부를 수 있게 한다.
  const requestedWeek = useRef<{ from: string; load: typeof loadSchedule } | null>(null);
  // 주 조회를 시작했고 아직 이전 목록이 보이는 동안 참. 곧 사라질 목록에서 이동을 끝내지 않고 새 목록에서 이동한다.
  const isListBeingReplaced = useRef(false);
  const readsWeeks = remoteReadsEnabled && loadSchedule !== undefined && events === undefined;
  // 주 단위로 불러올 때만 화면의 주가 정해진다. 목록에는 다른 주의 오늘(빈 날짜)이 섞일 수 있다.
  const visibleWeekFrom = readsWeeks ? buildVisibleScheduleRange(selectedDateKey).from : null;
  const isTodayInAnotherWeek =
    visibleWeekFrom !== null && buildVisibleScheduleRange(todayDateKey).from !== visibleWeekFrom;

  const readWeek = useCallback(
    (dateKey: string) => {
      if (!remoteReadsEnabled || !loadSchedule) return;
      const range = buildVisibleScheduleRange(dateKey);
      const request = { from: range.from, load: loadSchedule };
      requestedWeek.current = request;
      const forget = () => {
        if (requestedWeek.current === request) requestedWeek.current = null;
      };
      void loadSchedule(range).then((isPublished) => {
        isListBeingReplaced.current = false;
        if (!isPublished) forget();
      }, forget);
    },
    [loadSchedule, remoteReadsEnabled],
  );

  // 같은 주 안에서는 다시 부르지 않는다. 부르면 목록이 뼈대로 바뀌며 스크롤이 월요일로 돌아간다.
  useEffect(() => {
    if (!remoteReadsEnabled || !loadSchedule || events !== undefined) return;
    const current = requestedWeek.current;
    const { from } = buildVisibleScheduleRange(selectedDateKey);
    if (current?.from === from && current.load === loadSchedule) return;
    isListBeingReplaced.current = true;
    readWeek(selectedDateKey);
  }, [events, loadSchedule, readWeek, remoteReadsEnabled, selectedDateKey]);

  const retrySchedule =
    onRetry ??
    (() => {
      readWeek(selectedDateKey);
    });

  useEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;

    const updateScrollPosition = () => {
      adaptiveHost?.setScheduleScrollTop(scrollSurface.scrollTop);
    };
    scrollSurface.addEventListener('scroll', updateScrollPosition, { passive: true });
    return () => scrollSurface.removeEventListener('scroll', updateScrollPosition);
  }, [adaptiveHost]);

  // 화면이 스스로 맞춘 스크롤의 기준. 이 자리의 scroll 이벤트는 사용자가 움직인 게 아니라 선택을 바꾸지 않는다.
  const markScrollAnchor = useCallback((scrollSurface: HTMLElement) => {
    scrollAnchor.current = {
      top: scrollSurface.scrollTop,
      height: scrollSurface.scrollHeight,
      at: performance.now(),
    };
  }, []);

  useEffect(() => {
    const scrollTop = pendingScrollTop.current;
    if (scrollTop === null || pendingAgendaTargetId.current || isListBeingReplaced.current) return;
    if (effectiveLoadState !== 'ready' || hasNoCustomers || sourceEvents.length === 0) return;
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;
    scrollSurface.scrollTop = scrollTop;
    markScrollAnchor(scrollSurface);
    // 목록이 아직 짧아 다 못 내려갔으면 남겨 두고, 버튼 등으로 길어진 뒤 다시 맞춘다. 사용자가 움직이면 버린다.
    if (scrollSurface.scrollTop >= scrollTop - 1) pendingScrollTop.current = null;
  }, [
    effectiveLoadState,
    hasNoCustomers,
    markScrollAnchor,
    sectionSignature,
    selectionRequest,
    sourceEvents.length,
    todayVisible,
  ]);

  useEffect(() => {
    if (isListBeingReplaced.current) {
      if (effectiveLoadState === 'loading') isListBeingReplaced.current = false;
      return;
    }
    if (effectiveLoadState !== 'ready' || sourceEvents.length === 0) return;
    if (!shouldScrollToSelection.current) return;
    // 누른 날짜가 아직 화면에 반영되기 전이면 기다린다. 직전 선택의 늦은 effect가 이동 요청을 써 버리지 않게 한다.
    const requestedDateKey = explicitlySelectedDateKey.current;
    if (requestedDateKey !== null && requestedDateKey !== selectedDateKey) return;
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

    // 고정 머리 높이는 안내·정리 필요 유무와 폭에 따라 달라진다. 날짜 제목이 머리 바로 아래에 오도록 맞추기 직전에 잰다.
    const stickyHead = scrollSurface.querySelector<HTMLElement>('[data-schedule-sticky]');
    if (!targetEventId && stickyHead) {
      element.style.scrollMarginTop = `${stickyHead.offsetHeight + DATE_TITLE_GAP_PX}px`;
    }

    // 일정·날짜로 이동하면 떠나기 전 자리는 버린다. 남겨 두면 나중에 그 자리로 되돌아간다.
    pendingScrollTop.current = null;
    const isPostSaveJump = Boolean(targetEventId) && didInitialAnchor.current;
    element.scrollIntoView({
      // smooth로 하면 스크롤 도중 레이아웃(scrollHeight)이 바뀌어 중단되고 재시도도 없다.
      behavior: 'auto',
      // 직접 누른 날짜는 항상 제목을 머리 아래로 맞춘다. 고객보다 일정이 먼저 오면 처음 맞춤이 실행되지 않으므로
      // "처음 맞춤을 했는지"로 판단하면 첫 누름이 가운데 정렬돼 긴 날짜의 제목이 머리 위로 넘어간다.
      block: targetEventId || explicitlySelectedDateKey.current === null ? 'center' : 'start',
    });
    // 누른 날짜로 맞춘 스크롤도 사용자가 움직인 게 아니다. 기준을 남겨 아래 활성 날짜 계산이 선택을 바꾸지 않게 한다.
    markScrollAnchor(scrollSurface);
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
      markScrollAnchor(scrollSurface);
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [
    effectiveLoadState,
    markScrollAnchor,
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
      // 곧 사라질 목록의 늦은 scroll 이벤트가 새 목록에서 할 이동을 취소하지 않게 한다.
      if (isListBeingReplaced.current) return;
      if (didInitialAnchor.current && !didSkipInitialScroll.current) {
        didSkipInitialScroll.current = true;
        return;
      }

      // 화면이 스스로 맞춘 스크롤 직후 글꼴·레이아웃이 자리 잡으며 스크롤 높이가 바뀌면 브라우저가 scroll 이벤트를 더 낸다.
      // 사용자가 움직인 게 아니므로 무시한다 — 안 그러면 가운데 정렬된 오늘이 위 날짜로 밀리거나
      // 맨 아래 보정으로 마지막 날짜가 선택돼 오늘이 풀린다. 이동량이 4px 이내이거나 높이 변화량으로
      // 설명되면 정착 이벤트로 보고 기준 위치를 새로 잡는다(높이 변화보다 크게 움직인 사용자 스크롤은 통과).
      const anchor = scrollAnchor.current;
      if (anchor && performance.now() - anchor.at < 1000) {
        const settleTolerance = Math.max(4, Math.abs(scrollSurface.scrollHeight - anchor.height));
        if (Math.abs(scrollSurface.scrollTop - anchor.top) <= settleTolerance) {
          scrollAnchor.current = {
            ...anchor,
            top: scrollSurface.scrollTop,
            height: scrollSurface.scrollHeight,
          };
          // 다른 날짜가 선택돼 있으면 버튼을 남긴다. 오늘이 조금 보인다고 숨기면 목록이 짧아져 되살린 자리가 밀린다.
          if (selectedDateKey !== todayDateKey) setTodayVisible(false);
          return;
        }
      }

      const surfaceRect = scrollSurface.getBoundingClientRect();
      const weekStripBottom =
        scrollSurface.querySelector<HTMLElement>('[data-schedule-sticky]')?.getBoundingClientRect()
          .bottom ?? surfaceRect.top;
      const sectionElements = Array.from(
        scrollSurface.querySelectorAll<HTMLElement>('[data-agenda-section][data-date-key]'),
      );
      const sectionRects = sectionElements
        .map((element) => ({
          dateKey: element.dataset.dateKey ?? '',
          top: element.getBoundingClientRect().top,
        }))
        .filter(
          ({ dateKey }) =>
            dateKey.length > 0 &&
            // 스크롤만으로 다른 주를 불러오지 않는다. 다른 주의 오늘로는 "오늘로 돌아가기"로 간다.
            (visibleWeekFrom === null ||
              buildVisibleScheduleRange(dateKey).from === visibleWeekFrom),
        );

      const isAtBottom =
        scrollSurface.scrollHeight > scrollSurface.clientHeight &&
        scrollSurface.scrollTop + scrollSurface.clientHeight >= scrollSurface.scrollHeight - 1;
      const nearest = isAtBottom
        ? sectionRects.at(-1)
        : (sectionRects.find(({ top }) => top >= Math.max(surfaceRect.top, weekStripBottom)) ??
          sectionRects.at(-1));

      if (!nearest) return;
      pendingScrollTop.current = null;
      shouldScrollToSelection.current = false;
      setSelectedDateKey(nearest.dateKey);
      setTodayVisible(nearest.dateKey === todayDateKey);
    };

    scrollSurface.addEventListener('scroll', updateActiveDate, { passive: true });

    return () => scrollSurface.removeEventListener('scroll', updateActiveDate);
  }, [
    effectiveLoadState,
    sectionSignature,
    selectedDateKey,
    setSelectedDateKey,
    sourceEvents.length,
    todayDateKey,
    visibleWeekFrom,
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
      pendingScrollTop.current = null;
      shouldScrollToSelection.current = true;
      setSelectionRequest((request) => request + 1);
      setSelectedDateKey(dateKey);
      setTodayVisible(dateKey === todayDateKey);
    },
    [setSelectedDateKey, todayDateKey],
  );

  // 누르면 버튼이 사라지므로 초점을 주간 띠의 오늘로 옮긴다. 주간 띠는 불러오는 중이나 실패했을 때도 있다.
  const shouldFocusToday = useRef(false);
  const returnToToday = useCallback(() => {
    shouldFocusToday.current = true;
    selectDate(todayDateKey);
  }, [selectDate, todayDateKey]);
  useEffect(() => {
    if (!shouldFocusToday.current) return;
    const today = scrollSurfaceRef.current?.querySelector<HTMLElement>(
      `[data-week-strip] button[data-date-key="${todayDateKey}"]`,
    );
    if (!today) return;
    shouldFocusToday.current = false;
    today.focus({ preventScroll: true });
  }, [selectedDateKey, selectionRequest, todayDateKey]);
  const hasAgenda = effectiveLoadState === 'ready' && !hasNoCustomers && sourceEvents.length > 0;
  // 다른 주에서는 목록이 비었거나 불러오는 중이거나 실패해도 돌아갈 길을 둔다. 고객이 없으면 첫 고객 추가만 보여 준다.
  const showTodayReturn = isTodayInAnotherWeek
    ? !(effectiveLoadState === 'ready' && hasNoCustomers)
    : hasAgenda && !todayVisible;

  // 응답이 오지 않는 조회에 갇히지 않게, 불러오는 중에 날짜를 직접 누르면 다시 부른다. 앞 응답은 늦게 와도 버려진다.
  const tapDate = useCallback(
    (dateKey: string) => {
      if (readsWeeks && effectiveLoadState === 'loading') readWeek(dateKey);
      selectDate(dateKey);
    },
    [effectiveLoadState, readWeek, readsWeeks, selectDate],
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
      if (!target.targetEventId && target.targetScrollTop) {
        // 일정 추가를 취소하고 돌아오면 날짜 제목이 아니라 떠나기 전 자리로 되돌린다.
        shouldScrollToSelection.current = false;
        pendingScrollTop.current = target.targetScrollTop;
      }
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
    // 새 일정의 기본 날짜는 화면에 선택된 날짜다. 전에 누른 날짜를 쓰면 스크롤로 바뀐 선택과 어긋난다.
    const entryDateKey = renderedSelectedDateKey ?? selectedDateKey;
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
        <div data-schedule-sticky className="bg-page sticky top-0 z-20">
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
            onSelect={tapDate}
          />
          {/* 저장 알림은 떠 있는 요소라 본문을 밀지 않는다(설계 §1.6). 목록 행 위치가 바뀌지 않는다. */}
          <EventSavedNotice />
        </div>

        {showTodayReturn ? (
          <div className="px-4 pt-2 md:px-6">
            <button
              type="button"
              onClick={returnToToday}
              className={buttonVariants({ variant: 'text', size: 'sm' })}
            >
              {t('schedule.todayReturn')}
            </button>
          </div>
        ) : null}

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
              />
            ))}
          </div>
        )}
      </AdaptiveSurfaceContent>
    </AdaptiveSurface>
  );
}
