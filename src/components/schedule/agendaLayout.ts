/**
 * 일정 행·"지금" 선·불러오는 자리가 함께 쓰는 세로 배치: 시각 · 상태 레일 · 내용.
 * 시각 칸은 그날 가장 긴 시각에 맞춰 늘어나므로 "10:00 AM"이나 큰 글자도 줄바꿈되지 않고 레일이 어긋나지 않는다.
 * 일정 화면(group/schedule)이 data-stacked이면 시각을 내용 위로 올린다(휴대폰의 큰 글자).
 */
export const AGENDA_GRID =
  'grid gap-x-3 grid-cols-[minmax(4rem,max-content)_var(--status-rail-width)_minmax(0,1fr)] group-data-[stacked]/schedule:grid-cols-[var(--status-rail-width)_minmax(0,1fr)]';

/** AGENDA_GRID의 칸을 그대로 이어 쓰는 한 줄. */
export const AGENDA_GRID_ROW = 'col-span-full grid grid-cols-subgrid';

export const AGENDA_TIME_CELL =
  'text-right whitespace-nowrap group-data-[stacked]/schedule:col-start-2 group-data-[stacked]/schedule:row-start-1 group-data-[stacked]/schedule:text-left';

export const AGENDA_RAIL_CELL =
  'group-data-[stacked]/schedule:col-start-1 group-data-[stacked]/schedule:row-span-2 group-data-[stacked]/schedule:row-start-1';

export const AGENDA_BODY_CELL =
  'min-w-0 group-data-[stacked]/schedule:col-start-2 group-data-[stacked]/schedule:row-start-2';
