import { useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { formatAgendaWeekday, type WeekDay } from '@/components/schedule/agendaModel';
import { useTranslation } from '@/i18n/I18nContext';

interface WeekStripProps {
  days: readonly WeekDay[];
  selectedDateKey: string;
  eventDateKeys: ReadonlySet<string>;
  onSelect: (dateKey: string) => void;
}

/**
 * 주간 띠. 페이지 면(page) 위에 가장자리까지 펼쳐 7칸이 좌우 여백 없이 나눠 갖는다 —
 * 320 폭에서도 칸 너비가 44 이상(7칸 × 45.7)이 되게 하려는 것이다. 칸 사이 gap·좌우 padding을 두지 않는다.
 * 요일 글자는 12px(type-label) 하한을 지킨다. 선택 칸은 brand-subtle 면 + primary inset 테두리 + deep 글자 + aria-current/pressed.
 * 요일 이름(en "Wed")이 칸에 안 들어가면 7칸 모두 두 글자("We")로 바꾼다. 글자를 줄이거나 말줄임하지 않는다.
 * 글자 크기 설정(기기 배율·브라우저)과 늦게 온 글꼴까지 반영하려고 고정 폭 기준 대신 실제 이름 폭을 잰다.
 */
export function WeekStrip({ days, selectedDateKey, eventDateKeys, onSelect }: WeekStripProps) {
  const { locale, t } = useTranslation();
  const firstDateKey = days[0]?.dateKey;
  const listRef = useRef<HTMLOListElement>(null);
  const [isCompact, setIsCompact] = useState(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => setIsCompact(hasOverflowingWeekday(list));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    // 화면 폭이 그대로여도 글자 크기·글꼴이 바뀌면 이름 폭이 바뀐다.
    list.querySelectorAll('[data-weekday-measure]').forEach((name) => observer.observe(name));
    return () => observer.disconnect();
  }, [firstDateKey, locale]);

  return (
    <nav aria-label={t('schedule.weekStripLabel')} data-week-strip className="py-2">
      <ol ref={listRef} className="grid grid-cols-7">
        {days.map((day) => {
          const active = day.dateKey === selectedDateKey;
          const hasEvents = eventDateKeys.has(day.dateKey);
          const weekday = formatAgendaWeekday(day.dateKey, locale);
          const shortWeekday = weekday.slice(0, 2);
          const hasShortWeekday = shortWeekday !== weekday;
          return (
            <li key={day.dateKey} data-weekday-cell className="relative">
              <button
                type="button"
                data-date-key={day.dateKey}
                aria-current={active ? 'date' : undefined}
                aria-pressed={active}
                aria-label={`${weekday} ${day.dayOfMonth}${day.isToday ? `, ${t('schedule.today')}` : ''}${hasEvents ? `, ${t('schedule.hasEvents')}` : ''}`}
                onClick={() => onSelect(day.dateKey)}
                className={cn(
                  'rounded-control relative flex min-h-14 w-full min-w-[44px] flex-col items-center justify-center gap-0.5 px-1 transition-colors',
                  active
                    ? 'bg-brand-subtle text-brand-deep inset-ring-primary inset-ring-2'
                    : 'text-foreground hover:bg-inset',
                )}
              >
                <span
                  className={cn(
                    'type-label font-semibold',
                    active ? 'text-brand-deep' : 'text-text-tertiary',
                  )}
                >
                  {isCompact ? shortWeekday : weekday}
                </span>
                <span className="type-content-title font-semibold">{day.dayOfMonth}</span>
                <span aria-hidden="true" className="flex h-2 items-center justify-center gap-0.5">
                  {hasEvents ? (
                    <span data-event-dot className="bg-primary h-1 w-1 rounded-full" />
                  ) : null}
                  {day.isToday ? (
                    <span
                      data-today-indicator
                      className="border-primary h-1.5 w-1.5 rounded-full border"
                    />
                  ) : null}
                </span>
              </button>
              {/* 보이지 않는 측정용 이름. 표시 글자가 두 글자로 바뀌어도 원래 이름 폭을 계속 잰다. */}
              {hasShortWeekday ? (
                <span
                  aria-hidden="true"
                  className="invisible absolute top-0 left-0 size-0 overflow-hidden"
                >
                  <span
                    data-weekday-measure
                    className="type-label block w-max font-semibold whitespace-nowrap"
                  >
                    {weekday}
                  </span>
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** 이름 하나라도 칸(버튼 좌우 안쪽 여백 제외)보다 넓으면 true. 7칸 표기를 섞지 않으려고 주 단위로 판단한다. */
function hasOverflowingWeekday(list: HTMLOListElement): boolean {
  return [...list.querySelectorAll<HTMLElement>('[data-weekday-cell]')].some((cell) => {
    const name = cell.querySelector<HTMLElement>('[data-weekday-measure]');
    const button = cell.querySelector('button');
    if (!name || !button) return false;
    const style = getComputedStyle(button);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    return name.getBoundingClientRect().width > cell.getBoundingClientRect().width - padding;
  });
}
