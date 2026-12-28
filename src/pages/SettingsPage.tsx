import { Check } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { Locale } from '@/constants/routes';
import { useAuth } from '@/auth/AuthProvider';
import { usePrimaryScrollPane } from '@/components/layout/adaptiveHostContext';
import { useAppLocale } from '@/i18n/AppLocaleProvider';
import { useTranslation } from '@/i18n/I18nContext';
import { cn } from '@/lib/utils';
import { useTheme } from '@/theme/ThemeProvider';
import type { ThemePreference } from '@/theme/themePreference';

export function SettingsPage() {
  const isPrimaryScrollPane = usePrimaryScrollPane();
  const { locale, setLocale } = useAppLocale();
  const { t } = useTranslation();
  const { logout } = useAuth();
  const { preference, setPreference } = useTheme();
  const themeOptions: readonly [ThemePreference, string][] = [
    ['system', t('settings.themeSystem')],
    ['light', t('settings.themeLight')],
    ['dark', t('settings.themeDark')],
  ];
  const options: readonly [Locale, string][] = [
    ['ko', t('settings.korean')],
    ['en', t('settings.english')],
  ];
  return (
    // 바깥 main이 스크롤 영역이다. 부모(AdaptiveHost)는 overflow-hidden이라 여기서 넘치면 잘리고 스크롤되지 않는다(RPL-63).
    // relative: 라디오(sr-only, absolute)의 기준을 이 영역으로 묶어 초점 이동이 앱 껍데기를 밀지 않게 한다.
    // grid 레이아웃은 안쪽 div에 둔다. 바깥 main에 grid와 h-full을 같이 주면 남는 높이가 행에 배분돼 버튼이 늘어난다.
    // scroll-pb-28: Tab으로 라디오에 초점이 가면 브라우저가 이 여백만큼 띄워 맞춘다. 하단 고정 메뉴(약 57px+safe area) 뒤로 라벨이 들어가지 않게 한다(RPL-670).
    <main
      data-scroll-surface={isPrimaryScrollPane ? '' : undefined}
      className="relative h-full min-h-0 scroll-pb-28 overflow-y-auto"
    >
      <div className="grid gap-8 p-6 pt-10">
        <div>
          <h1 className="type-page-title text-foreground">{t('auth.account.title')}</h1>
          <p className="type-body text-text-secondary mt-2">{t('auth.account.description')}</p>
        </div>
        <section className="grid gap-4">
          <h2 className="type-section-title text-foreground">{t('settings.title')}</h2>
          <p className="type-body text-text-secondary">{t('settings.description')}</p>
          <p className="type-content-title text-foreground mt-4">
            {t('settings.currentLanguage')}: {locale.toUpperCase()}
          </p>
          {/* 선택 표시는 행동 강도(Strong)가 아니라 brand-subtle 면 + 체크로 한다(M6). 단일 선택은 native radio. */}
          <fieldset className="grid min-w-0 gap-2">
            <legend className="sr-only">{t('settings.currentLanguage')}</legend>
            {options.map(([value, label]) => {
              const selected = locale === value;
              return (
                <label
                  key={value}
                  data-locale-option={value}
                  className={cn(
                    'rounded-control type-body flex min-h-12 cursor-pointer items-center justify-between gap-3 px-4 font-semibold',
                    'has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2',
                    selected ? 'bg-brand-subtle text-brand-deep' : 'bg-inset text-foreground',
                  )}
                >
                  <input
                    type="radio"
                    name="app-locale"
                    value={value}
                    checked={selected}
                    onChange={() => setLocale(value)}
                    className="sr-only"
                  />
                  <span className="min-w-0 wrap-anywhere break-keep">{label}</span>
                  {selected ? <Check aria-hidden="true" className="size-5 shrink-0" /> : null}
                </label>
              );
            })}
          </fieldset>
        </section>
        <section className="grid gap-4">
          <h2 className="type-section-title text-foreground">{t('settings.themeTitle')}</h2>
          <fieldset className="grid min-w-0 gap-2">
            <legend className="sr-only">{t('settings.themeTitle')}</legend>
            {themeOptions.map(([value, label]) => {
              const selected = preference === value;
              return (
                <label
                  key={value}
                  data-theme-option={value}
                  className={cn(
                    'rounded-control type-body flex min-h-12 cursor-pointer items-center justify-between gap-3 px-4 font-semibold',
                    'has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2',
                    selected ? 'bg-brand-subtle text-brand-deep' : 'bg-inset text-foreground',
                  )}
                >
                  <input
                    type="radio"
                    name="app-theme"
                    value={value}
                    checked={selected}
                    onChange={() => setPreference(value)}
                    className="sr-only"
                  />
                  <span className="min-w-0 wrap-anywhere break-keep">{label}</span>
                  {selected ? <Check aria-hidden="true" className="size-5 shrink-0" /> : null}
                </label>
              );
            })}
          </fieldset>
        </section>
        <Button
          type="button"
          variant="outline"
          onClick={() => void logout()}
          className="w-full sm:w-fit"
        >
          {t('auth.account.logout')}
        </Button>
      </div>
    </main>
  );
}
