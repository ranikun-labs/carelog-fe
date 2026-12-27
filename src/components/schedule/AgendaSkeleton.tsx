import { AGENDA_GRID, AGENDA_GRID_ROW } from '@/components/schedule/agendaLayout';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';

/** 로딩 자리. DateSection과 같은 시각·레일·내용 배치라 불러온 뒤 레이아웃이 튀지 않는다. */
export function AgendaSkeleton() {
  const { t } = useTranslation();
  return (
    <section
      role="status"
      aria-busy="true"
      aria-label={t('schedule.loadingLabel')}
      className="px-4 pt-4 pb-6 md:px-6"
    >
      <div className={AGENDA_GRID} aria-hidden="true">
        {[1, 2, 3, 4].map((item) => (
          <div key={item} className={cn(AGENDA_GRID_ROW, 'min-h-16 motion-safe:animate-pulse')}>
            <div className="py-3 group-data-[stacked]/schedule:hidden">
              <div className="bg-control rounded-badge h-5" />
            </div>
            <div className="bg-control" />
            <div className="flex flex-col gap-1 py-3">
              <div className="bg-control rounded-badge h-5 w-[5.5rem]" />
              <div className="bg-control rounded-badge h-4 w-3/5" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
