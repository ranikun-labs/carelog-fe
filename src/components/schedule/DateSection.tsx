import { Fragment } from 'react';

import {
  AGENDA_BODY_CELL,
  AGENDA_GRID,
  AGENDA_GRID_ROW,
  AGENDA_RAIL_CELL,
  AGENDA_TIME_CELL,
} from '@/components/schedule/agendaLayout';
import {
  formatAgendaDate,
  formatAgendaTime,
  getAgendaCoordinate,
  getDateKeyFromDate,
  getCustomerName,
  getNextVisit,
  type AgendaSection,
} from '@/components/schedule/agendaModel';
import type { ScheduleCustomer } from '@/types/customer';
import { AgendaRow } from '@/components/schedule/AgendaRow';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';

interface DateSectionProps {
  section: AgendaSection;
  customers: readonly ScheduleCustomer[];
  now: Date;
  onOpen: (event: AgendaSection['events'][number]) => void;
  highlightedEventId?: string | null;
  /** 서버 응답이 상한에 닿아 뒤쪽 날짜가 빠졌을 수 있을 때 true. 빈 날짜 문구를 "불러온"으로 좁힌다. */
  mayBeTruncated?: boolean;
}

/** 지난 일과 남은 일 사이의 "지금" 선. 위는 지난 일의 중립 레일, 아래는 남은 예정의 레일로 이어진다. */
function NowLine({ now, isFirst, isLast }: { now: Date; isFirst: boolean; isLast: boolean }) {
  const { locale, t } = useTranslation();
  const coordinate = now.toISOString();
  return (
    <li data-now-line className={cn(AGENDA_GRID_ROW, 'text-brand-deep items-center')}>
      <time
        dateTime={coordinate}
        className={cn(AGENDA_TIME_CELL, 'type-content-title py-1 font-bold')}
      >
        {formatAgendaTime(coordinate, locale)}
      </time>
      <span aria-hidden="true" className={cn(AGENDA_RAIL_CELL, 'relative self-stretch')}>
        {isFirst ? null : <span className="bg-input absolute inset-x-0 top-0 bottom-1/2" />}
        {isLast ? null : (
          <span className="bg-accent-primary-rail absolute inset-x-0 top-1/2 bottom-0" />
        )}
        <span className="bg-primary absolute top-1/2 left-1/2 size-[11px] -translate-1/2 rounded-full" />
      </span>
      <span
        className={cn(
          AGENDA_BODY_CELL,
          'type-label after:bg-primary flex items-center gap-2 font-bold after:h-0.5 after:flex-1',
        )}
      >
        {t('schedule.now')}
      </span>
    </li>
  );
}

/**
 * 날짜별 섹션. 날짜 머리 아래에 그날의 일정을 페이지 면 위 한 줄기(이어진 레일)로 펼친다.
 * 오늘은 "지금" 선으로 지난 일과 남은 일을 나누고, 다음 방문 1건만 흰 면으로 도드라진다.
 * 오늘 표식은 글자(오늘)로 남긴다.
 */
export function DateSection({
  section,
  customers,
  now,
  onOpen,
  highlightedEventId,
  mayBeTruncated = false,
}: DateSectionProps) {
  const { locale, t } = useTranslation();
  const isToday = section.dateKey === getDateKeyFromDate(now);
  const nextVisitId = isToday ? getNextVisit(section.events, now)?.id : undefined;
  // 지금과 같거나 뒤인 첫 일정 앞. 모두 지났으면 맨 끝이다.
  const upcomingIndex = section.events.findIndex(
    (event) => Date.parse(getAgendaCoordinate(event)) >= now.getTime(),
  );
  const nowIndex = upcomingIndex === -1 ? section.events.length : upcomingIndex;
  const nowLine = (
    <NowLine now={now} isFirst={nowIndex === 0} isLast={nowIndex === section.events.length} />
  );
  const headingId = `agenda-date-${section.dateKey}`;

  return (
    <section
      aria-labelledby={headingId}
      data-agenda-section
      data-date-key={section.dateKey}
      data-today-anchor={isToday ? true : undefined}
    >
      <header className="pb-2">
        <h2
          id={headingId}
          // "오늘로 돌아가기"로 도착한 자리를 알리려고 초점을 받을 수 있게 둔다. Tab으로는 멈추지 않는다.
          tabIndex={isToday ? -1 : undefined}
          className={cn(
            'break-keep',
            isToday
              ? 'type-section-title text-foreground'
              : 'type-content-title text-text-secondary',
          )}
        >
          {formatAgendaDate(section.dateKey, locale)}
          {isToday ? (
            <>
              {' '}
              <span className="text-brand-deep">{t('schedule.today')}</span>
            </>
          ) : null}
        </h2>
        {section.events.length === 0 ? (
          <p className="type-supporting text-text-secondary break-keep">
            {t(mayBeTruncated ? 'schedule.noLoadedEventsDate' : 'schedule.noEventsDate')}
          </p>
        ) : null}
      </header>

      {section.events.length > 0 || isToday ? (
        <ol className={AGENDA_GRID}>
          {section.events.map((event, index) => (
            <Fragment key={event.id}>
              {isToday && index === nowIndex ? nowLine : null}
              <li className={AGENDA_GRID_ROW}>
                <AgendaRow
                  event={event}
                  customerName={
                    getCustomerName(customers, event.customerId) ?? t('schedule.unknownCustomer')
                  }
                  now={now}
                  onOpen={onOpen}
                  isHighlighted={event.id === highlightedEventId}
                  isNextVisit={event.id === nextVisitId}
                />
              </li>
            </Fragment>
          ))}
          {isToday && nowIndex === section.events.length ? nowLine : null}
        </ol>
      ) : null}
    </section>
  );
}
