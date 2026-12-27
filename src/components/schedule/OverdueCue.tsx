import { ChevronRight } from 'lucide-react';

import { formatOverdueCount } from '@/components/schedule/agendaModel';
import { useTranslation } from '@/i18n/I18nContext';

interface OverdueCueProps {
  count: number;
  onSelect: () => void;
}

/**
 * 정리 필요 안내. 주간 띠와 같은 고정 영역("+ 일정" 옆)의 warning 버튼(폭은 글자만큼) — 누르면 불러온 일정 가운데 가장 최근에 지난 일정으로 간다.
 * 진입 직후 오늘로 자동 스크롤돼도 화면 안에 남아야 한다(F3 C-03).
 * 문장에 건수가 이미 들어 있어 건수 배지는 중복이라 두지 않는다(상태는 글자 + 아이콘으로 전달).
 */
export function OverdueCue({ count, onSelect }: OverdueCueProps) {
  const { t } = useTranslation();
  if (count === 0) return null;

  const label =
    count === 1
      ? t('schedule.overdueCueLabelOne')
      : t('schedule.overdueCueLabel', { count: formatOverdueCount(count) });
  return (
    <div data-overdue-cue className="min-w-0 flex-1 basis-40">
      <button
        type="button"
        aria-label={label}
        onClick={onSelect}
        className="bg-warning-bg text-warning rounded-control type-label ml-auto flex min-h-11 w-fit items-center gap-1 px-3 py-2 text-left transition-colors hover:brightness-95"
      >
        <span className="break-keep">{label}</span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
      </button>
    </div>
  );
}
