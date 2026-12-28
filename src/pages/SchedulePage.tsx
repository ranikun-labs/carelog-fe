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
import { useCurrentMinute } from '@/components/schedule/useCurrentMinute';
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
/** 날짜·초점을 맞출 때 고정 머리와 그 아래 내용 사이에 두는 간격(px). */
const HEAD_GAP_PX = 8;
/** 고정 머리 아래 이만큼 안에 날짜 제목이 들어오면 그 날짜를 보고 있는 것으로 본다(px). */
const VIEWED_DATE_LINE_PX = 48;
/** 처음 열 때 다음 방문 카드와 화면 아래 끝 사이에 두는 간격(px). */
const NEXT_VISIT_GAP_PX = 12;

/** 고정 머리가 실제로 가리는 아래 끝. 머리를 고정하지 않는 화면(휴대폰의 큰 글자)에서는 스크롤 영역의 위 끝이다. */
function getHeadBottom(scrollSurface: HTMLElement): number {
  const { top } = scrollSurface.getBoundingClientRect();
  const head = scrollSurface.querySelector<HTMLElement>('[data-schedule-sticky]');
  if (!head || getComputedStyle(head).position === 'static') return top;
  return top + head.offsetHeight;
}

/**
 * 머리 높이는 안내 유무·폭·글자 크기로 바뀐다. 날짜 이동과 Tab 초점이 모두 머리 아래에 멈추도록 목록 요소에 알린다.
 * 스크롤 영역의 scroll-padding-top으로 두면 머리 안의 버튼도 "가려진 것"으로 계산돼, 버튼에 초점만 가도 목록이 위로 밀린다.
 * 그래서 목록 안의 날짜·행·링크에만 scroll-margin-top으로 준다.
 */
function syncHeadCover(scrollSurface: HTMLElement) {
  const covered = getHeadBottom(scrollSurface) - scrollSurface.getBoundingClientRect().top;
  scrollSurface.style.setProperty('--schedule-head-cover', `${covered + HEAD_GAP_PX}px`);
}

/** 큰 글자에서 머리가 화면을 다 차지하는 크기(글자 크기의 배수). 이보다 좁거나 낮으면 머리를 고정하지 않는다. */
const PINNED_HEAD_MIN_WIDTH_EM = 19;
const PINNED_HEAD_MIN_HEIGHT_EM = 20;
const DEFAULT_FONT_SIZE_PX = 16;
/** 이보다 좁은 화면에서는 머리의 버튼이 한 줄에 다 들어가지 않는다(px). */
const NARROW_SCREEN_PX = 640;

/**
 * 글자 크기 설정에 맞춘 배치. 루트 글자만 커지는 방식과 실제 글자가 커지는 방식 모두, 글자 크기를 따로 정하지 않은
 * 스크롤 영역이 물려받은 글자 크기로 드러난다.
 */
function readHeadLayout(scrollSurface: HTMLElement) {
  const fontSize = Number.parseFloat(getComputedStyle(scrollSurface).fontSize);
  const isLargeText = fontSize > DEFAULT_FONT_SIZE_PX;
  const isStacked =
    isLargeText &&
    (scrollSurface.clientWidth < fontSize * PINNED_HEAD_MIN_WIDTH_EM ||
      scrollSurface.clientHeight < fontSize * PINNED_HEAD_MIN_HEIGHT_EM);
  return { isLargeText, isStacked, isNarrow: window.innerWidth < NARROW_SCREEN_PX };
}

const getDateSection = (scrollSurface: HTMLElement, dateKey: string) =>
  scrollSurface.querySelector<HTMLElement>(`[data-agenda-section][data-date-key="${dateKey}"]`);

/** 처음 여는 위치. 날짜 제목을 머리 바로 아래에 맞추고, 다음 방문이 화면 아래로 밀리면 카드가 다 보일 만큼만 더 내린다. */
function alignFirstOpen(scrollSurface: HTMLElement, section: HTMLElement) {
  section.scrollIntoView({ behavior: 'auto', block: 'start' });
  const nextVisit = section.querySelector<HTMLElement>('[data-next-visit]');
  if (!nextVisit) return;
  const card = nextVisit.getBoundingClientRect();
  const hiddenBelow =
    card.bottom + NEXT_VISIT_GAP_PX - scrollSurface.getBoundingClientRect().bottom;
  // 카드 위쪽이 머리에 가려질 만큼은 내리지 않는다.
  const roomAbove = card.top - getHeadBottom(scrollSurface) - HEAD_GAP_PX;
  if (hiddenBelow > 0) scrollSurface.scrollTop += Math.min(hiddenBelow, Math.max(0, roomAbove));
}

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
  now: fixedNow,
  loadState,
  scheduleMayBeTruncated,
  onRetry,
}: SchedulePageProps) {
  const now = useCurrentMinute(fixedNow);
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
  const [selectionRequest, setSelectionRequest] = useState(0);
  const [{ isLargeText, isStacked, isNarrow }, setHeadLayout] = useState({
    isLargeText: false,
    isStacked: false,
    isNarrow: false,
  });
  // 두 칸을 열 수 있는 넓은 화면에서 상세를 아직 열지 않았을 때만 본문을 넓힌다.
  const isWide = adaptiveHost?.mode === 'two-pane' && !adaptiveHost.isCoVisible && !isLargeText;
  const scrollSurfaceRef = useRef<HTMLElement>(null);
  const didInitialAnchor = useRef(false);
  const didSkipInitialScroll = useRef(false);
  const scrollAnchor = useRef<{ top: number; height: number; at: number } | null>(null);
  const pendingAgendaTargetId = useRef<string | null>(initialAgendaTargetId);
  // 돌아올 때 되살릴 스크롤 위치. 목록이 준비되면 그 자리에 닿을 때까지만 쓴다. 계속 다시 쓰면 사용자의 스크롤을 되돌린다.
  const pendingScrollTop = useRef<number | null>(initialScrollTop > 0 ? initialScrollTop : null);
  const shouldScrollToSelection = useRef(!(initialScrollTop > 0 && !initialAgendaTargetId));
  const explicitlySelectedDateKey = useRef<string | null>(null);
  // 화면이 옮겨 온 날짜의 제목이 머리 아래 기준선까지 오지 못했을 때, 그 날짜와 도착한 자리. 사용자가 다른 날짜로 넘어가면 지운다.
  const landingDate = useRef<{ dateKey: string; top: number } | null>(null);
  // 처음 맞춘 날짜. 사용자가 움직이거나 날짜를 고르면 지운다. 남아 있는 동안 머리 높이가 바뀌면 한 번 다시 맞춘다.
  const untouchedFirstOpenDateKey = useRef<string | null>(null);
  // 정리 필요를 누르면 초점도 도착한 일정으로 옮긴다.
  const shouldFocusTarget = useRef(false);
  const shouldFocusToday = useRef(false);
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

  const recordLanding = useCallback((scrollSurface: HTMLElement, dateKey: string) => {
    const top = getDateSection(scrollSurface, dateKey)?.getBoundingClientRect().top;
    const isBelowLine =
      top !== undefined && top > getHeadBottom(scrollSurface) + VIEWED_DATE_LINE_PX;
    landingDate.current = isBelowLine ? { dateKey, top } : null;
  }, []);

  useEffect(() => {
    const scrollTop = pendingScrollTop.current;
    if (scrollTop === null || pendingAgendaTargetId.current || isListBeingReplaced.current) return;
    if (effectiveLoadState !== 'ready' || hasNoCustomers || sourceEvents.length === 0) return;
    const scrollSurface = scrollSurfaceRef.current;
    if (!scrollSurface) return;
    scrollSurface.scrollTop = scrollTop;
    markScrollAnchor(scrollSurface);
    recordLanding(scrollSurface, selectedDateKey);
    // 목록이 아직 짧아 다 못 내려갔으면 남겨 두고, 버튼 등으로 길어진 뒤 다시 맞춘다. 사용자가 움직이면 버린다.
    if (scrollSurface.scrollTop >= scrollTop - 1) pendingScrollTop.current = null;
  }, [
    effectiveLoadState,
    hasNoCustomers,
    markScrollAnchor,
    recordLanding,
    selectedDateKey,
    sectionSignature,
    selectionRequest,
    sourceEvents.length,
  ]);

  useEffect(() => {
    if (isListBeingReplaced.current) {
      if (effectiveLoadState === 'loading') isListBeingReplaced.current = false;
      return;
    }
    if (effectiveLoadState !== 'ready' || sourceEvents.length === 0) return;
    // 일정이 고객보다 먼저 오면 목록이 아직 없다. 고객이 온 뒤 처음 위치를 맞춘다.
    if (hasNoCustomers || !shouldScrollToSelection.current) return;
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
      : getDateSection(scrollSurface, selectedDateKey);
    if (!element || typeof element.scrollIntoView !== 'function') return;

    // 크기 관찰은 한 박자 늦다. 날짜 제목이 머리 바로 아래에 오도록 맞추기 직전에 다시 잰다.
    syncHeadCover(scrollSurface);

    // 일정·날짜로 이동하면 떠나기 전 자리는 버린다. 남겨 두면 나중에 그 자리로 되돌아간다.
    pendingScrollTop.current = null;
    const isPostSaveJump = Boolean(targetEventId) && didInitialAnchor.current;
    const isFirstOpen = !targetEventId && explicitlySelectedDateKey.current === null;
    if (isFirstOpen) {
      alignFirstOpen(scrollSurface, element);
    } else {
      element.scrollIntoView({
        // smooth로 하면 스크롤 도중 레이아웃(scrollHeight)이 바뀌어 중단되고 재시도도 없다.
        behavior: 'auto',
        block: targetEventId ? 'center' : 'start',
      });
    }
    untouchedFirstOpenDateKey.current = isFirstOpen ? selectedDateKey : null;
    recordLanding(scrollSurface, selectedDateKey);
    if (shouldFocusTarget.current && targetEventId) {
      element.querySelector('button')?.focus({ preventScroll: true });
    }
    shouldFocusTarget.current = false;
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
      recordLanding(scrollSurface, selectedDateKey);
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [
    effectiveLoadState,
    hasNoCustomers,
    markScrollAnchor,
    recordLanding,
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
          return;
        }
      }

      const viewedLine = getHeadBottom(scrollSurface) + VIEWED_DATE_LINE_PX;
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

      const last = sectionRects.at(-1);
      if (!last) return;
      const remaining =
        scrollSurface.scrollHeight - scrollSurface.clientHeight - scrollSurface.scrollTop;

      pendingScrollTop.current = null;
      shouldScrollToSelection.current = false;
      untouchedFirstOpenDateKey.current = null;
      // 머리를 고정하지 않으면 "+ 일정"과 주간 띠를 쓰려고 맨 위로 올라와야 한다. 스크롤을 따라가면 그 사이 늘 첫 날짜로 바뀌므로,
      // 이때는 직접 고른 날짜만 선택으로 남긴다.
      if (isStacked) return;

      // 보고 있는 날짜 = 제목이 기준선까지 올라온 마지막 날짜. 긴 날짜 안에서는 끝까지 그 날짜가 남는다.
      // 목록 끝의 짧은 날짜들은 끝까지 내려도 기준선에 닿지 않는다. 끝에 다가가는 만큼 기준선을 내려 차례로 잡는다.
      // 실제로 내린 거리보다 더 내리지는 않는다. 한 화면을 조금 넘는 짧은 목록에서 살짝 움직였다고 마지막 날짜로 튀지 않는다.
      const reachForEnd = Math.min(
        last.top - remaining - viewedLine - remaining,
        scrollSurface.scrollTop,
      );
      const line = viewedLine + Math.max(0, reachForEnd);
      const viewed = sectionRects.filter(({ top }) => top <= line).at(-1) ?? sectionRects[0];
      const landing = landingDate.current;
      if (landing?.dateKey === selectedDateKey) {
        // 일정으로 옮겨 온 날짜는 제목이 화면 중간에 있을 수 있다. 조금 움직이거나 그 날짜 쪽으로 더 내려가는 동안은 선택을 지키고,
        // 보이는 목록의 1/4 넘게 벗어나면 보고 있는 날짜로 넘긴다.
        const section = sectionRects.find(({ dateKey }) => dateKey === landing.dateKey);
        // 목록 끝에서는 제목이 기준선 아래인데도 이 날짜로 잡힌다. 이때 기억을 지우면 되돌아 조금만 올라가도 전날로 바뀐다.
        if (viewed.dateKey === selectedDateKey && section && section.top > viewedLine) return;
        const slack =
          (scrollSurface.getBoundingClientRect().bottom - getHeadBottom(scrollSurface)) / 4;
        const moved = section ? section.top - landing.top : Number.POSITIVE_INFINITY;
        const isStillNear =
          Math.abs(moved) <= slack || (moved < 0 && viewed.dateKey < landing.dateKey);
        if (viewed.dateKey !== selectedDateKey && isStillNear) return;
      }
      landingDate.current = null;
      if (viewed.dateKey !== selectedDateKey) setSelectedDateKey(viewed.dateKey);
    };

    scrollSurface.addEventListener('scroll', updateActiveDate, { passive: true });

    return () => scrollSurface.removeEventListener('scroll', updateActiveDate);
  }, [
    effectiveLoadState,
    isStacked,
    sectionSignature,
    selectedDateKey,
    setSelectedDateKey,
    sourceEvents.length,
    visibleWeekFrom,
  ]);

  useLayoutEffect(() => {
    const scrollSurface = scrollSurfaceRef.current;
    const head = scrollSurface?.querySelector<HTMLElement>('[data-schedule-sticky]');
    if (!scrollSurface || !head) return;
    const syncHeadLayout = () => {
      const next = readHeadLayout(scrollSurface);
      setHeadLayout((current) =>
        current.isLargeText === next.isLargeText &&
        current.isStacked === next.isStacked &&
        current.isNarrow === next.isNarrow
          ? current
          : next,
      );
    };
    syncHeadLayout();
    syncHeadCover(scrollSurface);
    if (typeof ResizeObserver === 'undefined') return;
    let headHeight = head.offsetHeight;
    const observer = new ResizeObserver(() => {
      syncHeadLayout();
      syncHeadCover(scrollSurface);
      // 좁은 화면에서 "오늘로 돌아가기"가 한 줄 늘어나며 방금 초점이 간 행을 덮으면, 머리 아래로 다시 내린다.
      const focused = document.activeElement;
      if (
        focused?.closest('[data-agenda]') &&
        scrollSurface.contains(focused) &&
        head.offsetHeight > headHeight &&
        focused.getBoundingClientRect().top < getHeadBottom(scrollSurface)
      ) {
        focused.scrollIntoView({ block: 'nearest' });
      }
      const firstOpenDateKey = untouchedFirstOpenDateKey.current;
      const section = firstOpenDateKey ? getDateSection(scrollSurface, firstOpenDateKey) : null;
      if (firstOpenDateKey && section && head.offsetHeight !== headHeight) {
        // 늦게 온 글꼴로 머리 높이가 바뀌면 처음 맞춘 제목이 머리에서 떨어진다.
        untouchedFirstOpenDateKey.current = null;
        alignFirstOpen(scrollSurface, section);
        recordLanding(scrollSurface, firstOpenDateKey);
      }
      headHeight = head.offsetHeight;
      // 글자 크기·안내·시각 표시로 내용 높이가 바뀌면 브라우저가 스스로 스크롤을 옮긴다. 사용자가 움직인 것으로 보지 않는다.
      markScrollAnchor(scrollSurface);
    });
    // 4px 이내의 움직임은 scroll만으로 사용자인지 알 수 없다. 손을 댄 순간부터는 다시 맞추지 않는다.
    const markTouched = () => {
      untouchedFirstOpenDateKey.current = null;
    };
    const touches = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const type of touches)
      scrollSurface.addEventListener(type, markTouched, { passive: true });
    observer.observe(scrollSurface);
    observer.observe(head);
    if (scrollSurface.firstElementChild) observer.observe(scrollSurface.firstElementChild);
    return () => {
      observer.disconnect();
      for (const type of touches) scrollSurface.removeEventListener(type, markTouched);
    };
    // 머리 고정 여부가 바뀌면 가리는 높이도 바뀐다.
  }, [isStacked, markScrollAnchor, recordLanding]);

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
      landingDate.current = null;
      untouchedFirstOpenDateKey.current = null;
      pendingAgendaTargetId.current = targetEventId ?? null;
      pendingScrollTop.current = null;
      shouldScrollToSelection.current = true;
      setSelectionRequest((request) => request + 1);
      setSelectedDateKey(dateKey);
    },
    [setSelectedDateKey],
  );

  const hasAgenda = effectiveLoadState === 'ready' && !hasNoCustomers && sourceEvents.length > 0;

  // 누르면 버튼이 사라지므로 초점을 주간 띠의 오늘로 옮긴다. 주간 띠는 불러오는 중이나 실패했을 때도 있다.
  // 머리를 고정하지 않은 화면에서는 주간 띠가 화면 밖으로 나가므로, 도착한 오늘 제목으로 옮긴다. 목록이 없으면 주간 띠로 간다.
  const returnToToday = useCallback(() => {
    shouldFocusToday.current = true;
    selectDate(todayDateKey);
  }, [selectDate, todayDateKey]);
  useEffect(() => {
    if (!shouldFocusToday.current) return;
    if (isStacked && (effectiveLoadState === 'loading' || isListBeingReplaced.current)) return;
    const today = scrollSurfaceRef.current?.querySelector<HTMLElement>(
      isStacked && hasAgenda
        ? `[data-agenda-section][data-date-key="${todayDateKey}"] h2`
        : `[data-week-strip] button[data-date-key="${todayDateKey}"]`,
    );
    if (!today) return;
    shouldFocusToday.current = false;
    today.focus({ preventScroll: true });
  }, [effectiveLoadState, hasAgenda, isStacked, selectedDateKey, selectionRequest, todayDateKey]);
  // 다른 주에서는 목록이 비었거나 불러오는 중이거나 실패해도 돌아갈 길을 둔다. 고객이 없으면 첫 고객 추가만 보여 준다.
  const showTodayReturn = isTodayInAnotherWeek
    ? !(effectiveLoadState === 'ready' && hasNoCustomers)
    : hasAgenda && selectedDateKey !== todayDateKey;

  // 응답이 오지 않는 조회에 갇히지 않게, 불러오는 중에 날짜를 직접 누르면 다시 부른다. 앞 응답은 늦게 와도 버려진다.
  const tapDate = useCallback(
    (dateKey: string) => {
      shouldFocusToday.current = false;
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
    shouldFocusTarget.current = true;
    selectDate(getAgendaDateKey(latestOverdue), latestOverdue.id);
  }, [overdueEvents, selectDate]);

  // 좁은 화면에서 정리 필요 안내까지 있으면 "오늘로 돌아가기"는 다음 줄에 놓인다. Tab 순서도 보이는 순서와 같게 자리를 옮긴다.
  const isReturnBelow = isNarrow && showOverdueCue;
  const todayReturn = showTodayReturn ? (
    <Button
      type="button"
      variant="text"
      size="sm"
      className={cn('shrink-0', isReturnBelow && 'basis-full')}
      onClick={returnToToday}
    >
      {t('schedule.todayReturn')}
    </Button>
  ) : null;

  return (
    <AdaptiveSurface
      ref={scrollSurfaceRef}
      majorSurface="schedule"
      data-schedule-page
      data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
      data-root-scroll-surface="schedule"
      data-large-text={isLargeText ? '' : undefined}
      data-stacked={isStacked ? '' : undefined}
      data-wide={isWide ? '' : undefined}
      className="group/schedule h-full min-h-full overflow-y-auto"
    >
      {/* scan 폭 720: 1024~1179 가로·두 칸에서 행이 늘어나 한눈에 읽기 어려운 문제를 막는다. 넓은 한 면에서만 본문 960(+좌우 여백). */}
      <AdaptiveSurfaceContent
        policy="scan"
        className={isWide ? 'max-w-[63rem] xl:max-w-[63rem]' : 'max-w-[45rem] xl:max-w-[45rem]'}
      >
        {/* 고정 영역: 제목·정리 필요 안내·"오늘로 돌아가기"·"+ 일정"·주간 띠. 오늘로 자동 스크롤돼 열려도 항상 화면 안에 있다(F3 C-03).
            휴대폰에서 글자를 크게 쓰면 머리가 화면을 다 덮으므로 고정하지 않는다. */}
        <div
          data-schedule-sticky
          className={cn(
            'bg-page border-border z-20 border-b',
            isStacked ? 'static' : 'sticky top-0',
          )}
        >
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-1 md:px-6">
            <h1 className="type-page-title text-foreground mr-auto break-keep">
              {t('schedule.title')}
            </h1>
            {isReturnBelow ? null : todayReturn}
            {showOverdueCue ? (
              <OverdueCue count={overdueEvents.length} onSelect={jumpToLatestOverdue} />
            ) : null}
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
            {isReturnBelow ? todayReturn : null}
          </div>
          {/* 100건 상한 안내는 주간 띠 바로 위 고정 영역에 둔다. 아래 목록 끝에 두면 처음 열 때 화면 밖에 있다. */}
          {showTruncatedNotice ? (
            <div className="px-4 py-1 md:px-6">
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

        <p className="type-supporting text-text-secondary px-4 pt-3 break-keep md:px-6">
          {t('schedule.description')}
        </p>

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
                    className={cn(
                      props.className,
                      // 글자 확대·영어에서 폭을 넘지 않게 줄바꿈한다(RPL-670).
                      'mt-2 min-h-(--control-h) max-w-full text-center whitespace-normal',
                    )}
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
          <div
            data-agenda
            className="mt-4 flex flex-col gap-6 px-4 pb-8 md:px-6 [&_:is(section,article,a,button)]:scroll-mt-(--schedule-head-cover)"
          >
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
