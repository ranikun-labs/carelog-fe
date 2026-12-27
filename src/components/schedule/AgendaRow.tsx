import { useId } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { buildAppCustomerDetailPath } from '@/constants/routes';
import {
  AGENDA_BODY_CELL,
  AGENDA_GRID_ROW,
  AGENDA_RAIL_CELL,
  AGENDA_TIME_CELL,
} from '@/components/schedule/agendaLayout';
import {
  formatAgendaTime,
  getAgendaCoordinate,
  getAgendaStatusPresentation,
  getEventTitle,
} from '@/components/schedule/agendaModel';
import type { CustomerEvent } from '@/domain/customerEvent';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';

interface AgendaRowProps {
  event: CustomerEvent;
  customerName: string;
  now: Date;
  onOpen: (event: CustomerEvent) => void;
  isHighlighted?: boolean;
  /** 오늘 남은 예정 가운데 가장 가까운 1건. 흰 면과 큰 글자로 도드라진다. */
  isNextVisit?: boolean;
}

/**
 * 일정 한 행. 구조: 시각 · 상태 레일(하루가 이어지는 한 줄) · 고객 이름과 상태 / 제목 / 메모 요약 1줄.
 * - 다음 방문 1건만 흰 면과 큰 글자. 끝난 일·취소는 시각과 이름을 보통 굵기로, 제목을 옅게 둔다.
 * - 배지는 정리 필요·취소됨만. 예정·기록됨은 글자 라벨이라 상태를 색만으로 전달하지 않는다.
 * - 행 전체가 상세로 가는 대상(오버레이 버튼), 고객 이름은 별도 44px 링크. 중첩 컨트롤 없음.
 * - 오버레이 버튼 이름은 제목만 담으므로 고객 이름·시각·상태는 aria-describedby로 함께 읽힌다.
 * - 넓은 화면(data-wide)에서는 상태와 메모를 이름 바로 옆 칸에 붙여 오른쪽 끝으로 떨어지지 않게 한다.
 */
export function AgendaRow({
  event,
  customerName,
  now,
  onOpen,
  isHighlighted = false,
  isNextVisit = false,
}: AgendaRowProps) {
  const { locale, t } = useTranslation();
  const baseId = useId();
  const nameId = `${baseId}-name`;
  const timeId = `${baseId}-time`;
  const statusId = `${baseId}-status`;
  const presentation = getAgendaStatusPresentation(event, now);
  const coordinate = getAgendaCoordinate(event);
  const title = getEventTitle(event) ?? t('schedule.untitled');
  const statusLabel = t(`schedule.meta.${presentation.meta}`);
  const railClass = {
    planned: 'bg-accent-primary-rail',
    warning: 'bg-warning-rail',
    // 중립 레일은 border(구분선) 대신 input 색 — 상태 표식이라 면 위에서 3:1(비텍스트)이 필요하다.
    neutral: 'bg-input',
  }[presentation.rail];
  const isCancelled = event.status === 'CANCELLED';
  const isDone = isCancelled || event.status === 'OCCURRED';
  const leadType = isNextVisit ? 'type-page-title' : isDone ? 'type-body' : 'type-content-title';
  const rowPadding = isNextVisit ? 'py-4' : 'py-3';

  function activate() {
    onOpen(event);
  }

  return (
    <article
      data-agenda-row
      data-event-id={event.id}
      data-event-status={event.status}
      data-event-highlighted={isHighlighted ? 'true' : undefined}
      data-next-visit={isNextVisit ? true : undefined}
      className={cn(
        AGENDA_GRID_ROW,
        'hover:bg-control relative -mx-3 min-h-14 px-3 text-left transition-colors',
        isNextVisit ? 'bg-card rounded-card inset-ring-border inset-ring-1' : 'rounded-inset',
        isHighlighted && 'event-highlight',
      )}
    >
      <button
        type="button"
        aria-label={t('schedule.openEvent', { title })}
        aria-describedby={`${nameId} ${timeId} ${statusId}`}
        onClick={activate}
        className="focus-visible:outline-primary rounded-inset absolute inset-0 z-0 block h-full w-full cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2"
      />

      <time
        id={timeId}
        dateTime={coordinate}
        aria-hidden="true"
        className={cn(
          AGENDA_TIME_CELL,
          leadType,
          rowPadding,
          'group-data-[stacked]/schedule:pb-0',
          isDone ? 'text-text-secondary' : 'text-foreground',
        )}
      >
        {formatAgendaTime(coordinate, locale)}
      </time>

      <span
        aria-hidden="true"
        data-agenda-rail={presentation.rail}
        className={cn(AGENDA_RAIL_CELL, railClass)}
      />

      <div
        className={cn(
          AGENDA_BODY_CELL,
          rowPadding,
          'grid grid-cols-[minmax(0,1fr)_auto] content-start gap-x-2',
          'group-data-[stacked]/schedule:grid-cols-[minmax(0,1fr)] group-data-[stacked]/schedule:pt-1',
          'group-data-[wide]/schedule:gap-x-4',
          // 상태 칸은 가장 긴 상태 글자에 맞춰 고정한다. 행마다 다르면 메모가 시작하는 자리가 어긋난다.
          locale === 'ko'
            ? 'group-data-[wide]/schedule:grid-cols-[15rem_4rem_minmax(0,1fr)]'
            : 'group-data-[wide]/schedule:grid-cols-[15rem_7rem_minmax(0,1fr)]',
        )}
      >
        {/* 누르는 영역을 44px 이상으로 넓히고, 같은 크기의 음수 여백으로 줄 간격은 그대로 둔다.
            다음 방문은 카드 위 여백이 넉넉해 위로만 14px 넓힌다. 아래로 넓히면 제목을 눌러도 고객 상세로 간다. */}
        <Link
          id={nameId}
          to={buildAppCustomerDetailPath(event.customerId)}
          onClick={(clickEvent) => clickEvent.stopPropagation()}
          onKeyDown={(keyboardEvent) => keyboardEvent.stopPropagation()}
          className={cn(
            leadType,
            isNextVisit ? '-mt-[14px] self-baseline pt-[14px]' : '-my-[12px] py-[12px]',
            'text-brand-deep relative z-10 w-fit max-w-full min-w-11 wrap-anywhere break-keep underline-offset-2 hover:underline',
          )}
        >
          {customerName}
        </Link>

        <span
          id={statusId}
          aria-hidden="true"
          className={cn('flex', isNextVisit ? 'self-baseline' : 'self-start pt-0.5')}
        >
          {presentation.badge === 'overdue' ? (
            <>
              <Badge tone="overdue">{t('schedule.overdueBadge')}</Badge>{' '}
              <span className="sr-only">{statusLabel}</span>
            </>
          ) : presentation.badge === 'cancelled' ? (
            <Badge tone="cancelled">{t('eventDetail.statusCancelled')}</Badge>
          ) : (
            <span
              data-agenda-status={presentation.meta}
              className={cn(
                'type-label',
                presentation.meta === 'planned' ? 'text-info' : 'text-text-secondary',
              )}
            >
              {statusLabel}
            </span>
          )}
        </span>

        <h3
          aria-hidden="true"
          className={cn(
            'col-span-full wrap-anywhere break-keep group-data-[wide]/schedule:col-span-1 group-data-[wide]/schedule:row-start-2',
            isNextVisit ? 'type-content-title' : 'type-supporting',
            isDone ? 'text-text-tertiary' : 'text-text-secondary',
            isCancelled && 'line-through',
          )}
        >
          {title}
        </h3>

        {event.note && event.note !== title ? (
          <p
            className={cn(
              'type-supporting text-text-tertiary summary-clamp col-span-full break-keep',
              isNextVisit && 'mt-2 group-data-[wide]/schedule:mt-0',
              'group-data-[large-text]/schedule:block group-data-[large-text]/schedule:overflow-visible',
              'group-data-[wide]/schedule:col-span-1 group-data-[wide]/schedule:col-start-3 group-data-[wide]/schedule:row-span-2 group-data-[wide]/schedule:row-start-1 group-data-[wide]/schedule:self-center',
            )}
          >
            {event.note}
          </p>
        ) : null}
      </div>
    </article>
  );
}
