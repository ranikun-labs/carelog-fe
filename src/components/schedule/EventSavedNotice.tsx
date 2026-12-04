import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleCheck } from 'lucide-react';

import { formatAgendaDateTime, getAgendaCoordinate } from '@/components/schedule/agendaModel';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';
import {
  SAVED_NOTICE_MAX_AGE_MS,
  useOptionalEventStore,
  type SavedNoticeRequest,
} from '@/state/EventStoreContext';

const NOTICE_VISIBLE_MS = 6000;
// 디자인 시스템 §1: 등장은 CSS(200ms ease-out, globals.css), 퇴장은 120ms ease-in 뒤에 unmount한다.
const NOTICE_EXIT_MS = 120;
// 디자인 시스템 v1.1 §1.6·§1.7: 떠 있는 알림은 폰에서 하단 메뉴 바로 위 space-8, 넓은 화면에서 화면 아래 space-16에 둔다.
// 폰의 아래 기준은 실제 메뉴 요소의 윗선이다(높이를 상수로 두지 않는다). 메뉴가 안 보이면(넓은 화면) CSS 기본값을 쓴다.
const SPACE_8_PX = 8;
const PAGE_GUTTER_PX = 16; // layout-page-gutter (Compact)
const WIDE_SCREEN_MIN_PX = 768; // md
const WIDE_NOTICE_MAX_WIDTH_PX = 360; // §1.7 넓은 화면 최대 폭

type ShownNotice = { seq: number; customerId: string | undefined; text: string };
type NoticePhase = 'enter' | 'exit';

/** 감소 모드면 이동 없이 opacity만 쓴다. 판독 불가(matchMedia 없음 등)면 기본 모션. */
function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** 이 영역이 이 요청을 받을 수 있는지. 고객 상세는 그 고객만, 일정 화면(고객 미지정)은 모두. */
function isInScope(notice: SavedNoticeRequest, customerId: string | undefined): boolean {
  return customerId === undefined || notice.customerId === customerId;
}

function isExpired(notice: SavedNoticeRequest): boolean {
  return Date.now() - notice.createdAt >= SAVED_NOTICE_MAX_AGE_MS;
}

const NOTICE_OWNER_SELECTOR = '[data-adaptive-pane], [data-adaptive-main], [data-app-content]';

type NoticeBox = { left: number; width: number; bottom: number | null };

function sameBox(a: NoticeBox | null | undefined, b: NoticeBox | null): boolean {
  if (a === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.left === b.left && a.width === b.width && a.bottom === b.bottom;
}

/**
 * 알림의 가로 범위와 폰의 아래 기준을 잰다.
 * - 칸: 알림이 들어 있는 칸(두 칸이면 행동이 일어난 칸, 한 칸이면 본문 영역)을 그 순간 다시 찾는다.
 *   폭은 칸 폭 − 2×페이지 여백, 넓은 화면에서는 최대 360, 가운데 맞춤.
 * - 하단 메뉴(폰에서만 보임): 실제 윗선에서 space-8 위. 메뉴 높이를 가정하지 않는다.
 */
function measureNoticeBox(container: HTMLElement | null): NoticeBox | null {
  const owner = container?.closest<HTMLElement>(NOTICE_OWNER_SELECTOR);
  if (!owner) return null;
  const rect = owner.getBoundingClientRect();
  const available = rect.width - PAGE_GUTTER_PX * 2;
  const isWide = window.innerWidth >= WIDE_SCREEN_MIN_PX;
  const width = Math.max(0, isWide ? Math.min(available, WIDE_NOTICE_MAX_WIDTH_PX) : available);
  const nav = document.querySelector<HTMLElement>('[data-bottom-navigation]');
  const navVisible = nav !== null && nav.getClientRects().length > 0;
  const bottom = navVisible
    ? document.documentElement.clientHeight - nav.getBoundingClientRect().top + SPACE_8_PX
    : null;
  return { left: rect.left + (rect.width - width) / 2, width, bottom };
}

/**
 * 저장 직후 `role=status` 한 문장("8월 12일 (수) 10:00 일정을 저장했어요.").
 *
 * 요청의 상태 전이:
 * 1. 생성: 실제 저장이 성공한 뒤에만 스토어가 요청을 만든다(seq 단조 증가, createdAt 기록).
 * 2. 확인: 표시 프레임을 예약하기 전에 범위(고객)와 수명을 확인한다. 범위 밖 요청은 건드리지 않고 남긴다.
 * 3. 표시 확정: 문장이 실제로 렌더된 뒤에야 전역 요청을 소비한다. 그 전에는 지우지 않는다.
 * 4. 표시 전 이탈: 프레임 전에 영역이 unmount되면 예약을 취소하므로 요청이 남아 다음 진입에서 뜬다.
 * 5. 재진입: 소비된 요청은 다시 뜨지 않는다.
 * 6. 고객 전환: 같은 영역에서 고객이 바뀌면 이전 고객의 문장을 즉시 지운다.
 * 7·8. 수명: 스토어 타이머가 `SAVED_NOTICE_MAX_AGE_MS` 뒤 요청을 지우고, 표시 직전에도 한 번 더 확인한다.
 *
 * 컨테이너는 항상 렌더한다(높이 0). 라이브 영역이 나중에 생기면 스크린리더가 놓치기 때문이다.
 */
export function EventSavedNotice({ customerId }: { customerId?: string }) {
  const { locale, t } = useTranslation();
  const store = useOptionalEventStore();
  const notice = store?.savedNotice ?? null;
  const consume = store?.consumeSavedNotice;
  const getEvent = store?.getEvent;
  const [shown, setShown] = useState<ShownNotice | null>(null);
  const [phase, setPhase] = useState<NoticePhase>('enter');
  const containerRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<NoticeBox | null>(null);

  // 6. 고객이 바뀌면 이전 고객의 문장을 지운다. render 중 조정이라 effect 안 setState가 아니다.
  if (shown && shown.customerId !== customerId) setShown(null);

  // 2·4. 표시 프레임을 예약한다. 프레임 전에 바뀌거나 unmount되면 예약을 취소하고 요청은 그대로 둔다.
  useEffect(() => {
    if (!notice || !isInScope(notice, customerId)) return;
    if (isExpired(notice)) {
      consume?.(notice.seq);
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      if (isExpired(notice)) return;
      const event = getEvent?.(notice.eventId);
      if (!event) {
        consume?.(notice.seq);
        return;
      }
      setPhase('enter');
      setShown({
        seq: notice.seq,
        customerId,
        text: t('eventForm.savedNotice', {
          when: formatAgendaDateTime(getAgendaCoordinate(event), locale),
        }),
      });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [consume, customerId, getEvent, locale, notice, t]);

  // 3·5. 문장이 렌더된 뒤에 전역 요청을 소비한다. 소비 뒤에는 같은 요청이 다시 예약되지 않는다.
  useEffect(() => {
    if (shown) consume?.(shown.seq);
  }, [consume, shown]);

  // 6초가 지나면 퇴장으로 바꾸고, 퇴장이 끝나면 unmount한다. 퇴장 중 새 요청이 오면 phase가 enter로 바뀌어 두 타이머가 정리되므로 퇴장이 취소된다.
  useEffect(() => {
    if (!shown || phase !== 'enter') return;
    const timeoutId = window.setTimeout(() => setPhase('exit'), NOTICE_VISIBLE_MS);
    return () => window.clearTimeout(timeoutId);
  }, [shown, phase]);

  useEffect(() => {
    if (!shown || phase !== 'exit') return;
    const timeoutId = window.setTimeout(() => setShown(null), NOTICE_EXIT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [shown, phase]);

  // 알림이 보이는 동안 칸과 레이아웃의 변화를 따라간다. 칸 크기가 바뀌면 ResizeObserver가, 칸이 바뀌어 창 크기는 그대로인
  // 경우(두 칸이 닫히는 경우 등)는 DOM 변경을 보는 MutationObserver가 알린다. 같은 값이면 다시 그리지 않는다.
  useLayoutEffect(() => {
    if (!shown) return;
    let observedOwner: Element | null = null;
    // jsdom 등 ResizeObserver가 없는 환경에서는 DOM 변경 관찰만 쓴다(브라우저는 둘 다 쓴다).
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    const measure = () => {
      const next = measureNoticeBox(containerRef.current);
      setBox((previous) => (sameBox(previous, next) ? previous : next));
      const owner = containerRef.current?.closest(NOTICE_OWNER_SELECTOR) ?? null;
      if (owner !== observedOwner) {
        if (observedOwner) resizeObserver?.unobserve(observedOwner);
        if (owner) resizeObserver?.observe(owner);
        observedOwner = owner;
      }
    };
    resizeObserver?.observe(document.documentElement);
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(document.body, { subtree: true, childList: true, attributes: true });
    measure();
    return () => {
      resizeObserver?.disconnect();
      mutationObserver.disconnect();
    };
  }, [shown]);

  // 컨테이너는 높이 0이라 본문 흐름을 밀지 않는다. 문장은 fixed로 떠서 본문 위에 놓이고 클릭은 통과한다.
  // 밀면 방금 누른 자리의 행이 바뀌어 잘못 고르게 되므로 흐름 밖에 둔다. 위치는 설계 §1.6을 따르고, 제목·버튼을 가리지 않는지는 e2e로 확인한다.
  const reduceMotion = prefersReducedMotion();
  const motionClass =
    phase === 'enter'
      ? reduceMotion
        ? 'event-saved-notice-fade-in'
        : 'event-saved-notice-rise-in'
      : reduceMotion
        ? 'event-saved-notice-fade-out'
        : 'event-saved-notice-rise-out';

  return (
    <div role="status" data-event-saved-notice ref={containerRef} className="h-0">
      {shown ? (
        <p
          key={shown.seq}
          data-phase={phase}
          style={
            box
              ? {
                  left: box.left,
                  width: box.width,
                  ...(box.bottom !== null ? { bottom: box.bottom } : {}),
                }
              : undefined
          }
          className={cn(
            'bg-surface-overlay text-foreground type-body rounded-inset shadow-overlay pointer-events-none fixed z-30 flex items-center gap-2 px-4 py-3 font-semibold break-keep',
            motionClass,
            box ? null : 'inset-x-4',
            // 기본(넓은 화면, 또는 측정 전): 화면 아래 space-16 + 안전 영역. 폰은 위 style.bottom(메뉴 윗선 기준)이 이긴다.
            'bottom-[calc(16px+env(safe-area-inset-bottom))]',
          )}
        >
          <CircleCheck aria-hidden="true" className="text-success size-5 shrink-0" />
          {shown.text}
        </p>
      ) : null}
    </div>
  );
}
