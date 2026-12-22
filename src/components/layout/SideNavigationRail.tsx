import { Link, useLocation } from 'react-router';
import { UserRound } from 'lucide-react';

import { BOTTOM_TABS } from '@/constants/navigation';
import { buildAppSettingsPath } from '@/constants/routes';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';

/**
 * 태블릿·가로(>=768) 좌측 레일. 폭 80px은 AdaptiveHost의 availableWidth(>=1100 가로 2단) 계약을
 * 결정하므로 바꾸지 않는다(1180 가로 = 레일 80 + 가용 1100). 라벨 12px, 활성 = brand-subtle + deep + primary inset 테두리 + 굵은 라벨.
 * 좌우 안쪽 여백은 영어 "Customers"(굵은 라벨)가 잘리지 않게 최소로 둔다(nav 4 + 항목 2).
 * 포커스는 전역 :focus-visible 규칙만 쓴다(개별 outline 지정 없음).
 */
const railLinkClass =
  'type-label flex min-h-14 flex-col items-center justify-center gap-1 rounded-control px-0.5 text-center transition-[background-color,color]';

export function SideNavigationRail() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const accountActive = pathname.startsWith(buildAppSettingsPath());

  return (
    <aside data-side-navigation className="bg-surface hidden w-20 shrink-0 border-r md:block">
      <nav aria-label={t('navigation.ariaLabel')} className="h-full px-1 py-4">
        <ul className="flex h-full flex-col gap-2">
          {BOTTOM_TABS.map((tab) => {
            const active = tab.match(pathname);
            const Icon = tab.icon;
            return (
              <li key={tab.id}>
                <Link
                  to={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    railLinkClass,
                    active
                      ? 'bg-brand-subtle text-brand-deep inset-ring-primary inset-ring-2'
                      : 'text-text-secondary hover:bg-inset',
                  )}
                >
                  <Icon className="size-5" aria-hidden="true" strokeWidth={active ? 2.5 : 2} />
                  <span className={cn('max-w-full truncate', active ? 'font-bold' : 'font-medium')}>
                    {t(tab.labelKey)}
                  </span>
                </Link>
              </li>
            );
          })}
          <li className="mt-auto">
            <Link
              to={buildAppSettingsPath()}
              aria-current={accountActive ? 'page' : undefined}
              className={cn(
                railLinkClass,
                accountActive
                  ? 'bg-brand-subtle text-brand-deep inset-ring-primary inset-ring-2'
                  : 'text-text-secondary hover:bg-inset',
              )}
            >
              <UserRound
                className="size-5"
                aria-hidden="true"
                strokeWidth={accountActive ? 2.5 : 2}
              />
              <span
                className={cn('max-w-full truncate', accountActive ? 'font-bold' : 'font-medium')}
              >
                {t('auth.account.entry')}
              </span>
            </Link>
          </li>
        </ul>
      </nav>
    </aside>
  );
}
