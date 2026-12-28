import { Link, useLocation } from 'react-router';
import { UserRound } from 'lucide-react';

import { BOTTOM_TABS } from '@/constants/navigation';
import { buildAppSettingsPath } from '@/constants/routes';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';

/**
 * 폰(<768) 하단 내비. 일정·고객·계정을 한 줄 3칸으로 둬 높이를 약 57px(+safe area)로 줄인다(F1-G4).
 * 계정은 BOTTOM_TABS(주요 목적지 2개)에 넣지 않고 같은 줄의 별도 칸으로만 둔다 — 계정 진입·라우트 불변.
 * 칸은 남은 폭을 똑같이 나눈다(basis-0 grow, 100%에서는 1/3씩). 이름(max-content)보다 좁아지지 않는다(min-w-max). 글자를 키워 이름이 칸에 안 들면
 * 줄이 넘어가며 계정 칸이 다음 줄로 간다. 그래서 이름끼리 겹치거나 잘리지 않는다(RPL-624). 화면 폭·언어로 나누지 않는다.
 * 활성 표시는 색 외 단서(primary 테두리 + 굵은 선 + 굵은 라벨)를 함께 쓴다(WCAG 1.4.1). 포커스는 전역 규칙.
 * 칸마다 4px 안쪽 여백(p-[4px])을 둔다. 여백은 rem이 아니라 px 고정이다(브라우저 글자 200%에서 rem이면 세 칸 합이 폭을 넘어 두 줄이 된다, RPL-624). 전역 초점선(2px 실선, 바깥 간격 2px)이 칸 안에 네 변 다 들어가게 하려는 것이다.
 * 링크 최소 높이는 48px로 줄여 칸 합계를 56px(+1px 경계선)으로 유지한다. 링크는 칸 안쪽 여백을 뺀 폭(320 기준 약 99)·높이 48이라 44 이상이다.
 * 하단 safe-area는 이 컴포넌트가, 상·좌우는 AppShell 프레임이 맡는다.
 */
export function BottomNavigation() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const accountActive = pathname.startsWith(buildAppSettingsPath());
  const destinations = [
    ...BOTTOM_TABS.map((tab) => ({
      id: tab.id,
      href: tab.href,
      label: t(tab.labelKey),
      Icon: tab.icon,
      active: tab.match(pathname),
    })),
    {
      id: 'account',
      href: buildAppSettingsPath(),
      label: t('auth.account.entry'),
      Icon: UserRound,
      active: accountActive,
    },
  ];
  return (
    <nav
      aria-label={t('navigation.ariaLabel')}
      data-bottom-navigation
      className="bg-surface border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="flex flex-wrap">
        {destinations.map(({ id, href, label, Icon, active }) => (
          <li key={id} className="min-w-max grow basis-0 p-[4px]">
            <Link
              to={href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'type-label flex h-full min-h-12 flex-col items-center justify-center gap-0.5',
                active ? 'text-brand-deep' : 'text-text-secondary',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'rounded-badge flex h-7 w-12 items-center justify-center',
                  active && 'bg-brand-subtle inset-ring-primary inset-ring-2',
                )}
              >
                <Icon className="size-5" strokeWidth={active ? 2.5 : 2} />
              </span>
              <span className={active ? 'font-bold' : 'font-medium'}>{label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
