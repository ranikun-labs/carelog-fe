import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { PageHeader } from '@/components/common/PageHeader';
import { BottomNavigation } from '@/components/layout/BottomNavigation';
import { SideNavigationRail } from '@/components/layout/SideNavigationRail';
import { I18nProvider } from '@/i18n/I18nContext';

function renderAt(path: string, ui: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider locale="ko">{ui}</I18nProvider>
    </MemoryRouter>,
  );
}

describe.each([
  ['BottomNavigation', '[data-bottom-navigation]', <BottomNavigation key="b" />],
  ['SideNavigationRail', '[data-side-navigation]', <SideNavigationRail key="s" />],
])('%s', (_name, hook, element) => {
  it('keeps the e2e hook and marks only the current destination', () => {
    const { container } = renderAt('/app/customers', element);
    expect(container.querySelector(hook)).not.toBeNull();
    const current = screen.getAllByRole('link').filter((l) => l.getAttribute('aria-current'));
    expect(current.map((l) => l.textContent)).toEqual(['고객']);
  });

  it('marks the account entry as current on settings', () => {
    renderAt('/app/settings', element);
    const current = screen.getAllByRole('link').filter((l) => l.getAttribute('aria-current'));
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute('href', '/app/settings');
  });

  it('marks the current destination with a primary inset ring and a bold label, others stay plain (WCAG 1.4.1)', () => {
    renderAt('/app/customers', element);
    const links = screen.getAllByRole('link');
    const current = links.find((l) => l.getAttribute('aria-current'))!;
    const others = links.filter((l) => l !== current);
    const ringHost = (l: HTMLElement) =>
      l.matches('.inset-ring-primary') ? l : l.querySelector<HTMLElement>('.inset-ring-primary');
    expect(ringHost(current)).toHaveClass('inset-ring-2', 'inset-ring-primary');
    expect(within(current).getByText('고객')).toHaveClass('font-bold');
    for (const link of others) {
      expect(ringHost(link)).toBeNull();
      expect(link.querySelector('.font-bold')).toBeNull();
    }
  });

  it('has no 11px labels, no inline focus override, and uses the inset (not subtle) hover surface', () => {
    const { container } = renderAt('/app/schedule', element);
    const html = container.innerHTML;
    expect(html).not.toMatch(/text-\[0\.6875rem\]|text-xs|text-\[11px\]/);
    expect(html).not.toContain('outline-color');
    expect(html).not.toContain('bg-subtle');
    // transition-colors would animate outline-color and make the focus ring read mid-transition.
    expect(html).not.toContain('transition-colors');
    for (const link of screen.getAllByRole('link')) {
      expect(link.className).toMatch(/min-h-1[24]|min-h-14/);
    }
  });
});

describe('BottomNavigation single row (F1-G4, RPL-624)', () => {
  it('puts schedule, customers and account in a wrapping row of equal cells that never shrink below their names', () => {
    const { container } = renderAt('/app/schedule', <BottomNavigation />);
    const nav = container.querySelector('[data-bottom-navigation]')!;
    expect(nav.querySelectorAll('ul')).toHaveLength(1);
    // 남은 폭을 똑같이 나눈 한 줄. 이름이 안 들면 계정 칸이 다음 줄로 간다(min-w-max로 겹침·잘림 방지).
    expect(nav.querySelector('ul')).toHaveClass('flex', 'flex-wrap');
    for (const li of nav.querySelectorAll('li')) {
      expect(li).toHaveClass('basis-0', 'grow', 'min-w-max', 'p-[4px]');
    }
    const links = screen.getAllByRole('link');
    expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['일정', '/app/schedule'],
      ['고객', '/app/customers'],
      ['계정', '/app/settings'],
    ]);
    // 별도 계정 줄(border-t 링크)이 없어야 한다.
    expect(nav.querySelectorAll(':scope > a')).toHaveLength(0);
    // 하단 safe area는 nav가 맡는다.
    expect(nav.className).toContain('pb-[env(safe-area-inset-bottom)]');
  });
});

describe('SideNavigationRail width contract', () => {
  it('stays 80px (w-20): it defines the AdaptiveHost availableWidth threshold (1180 viewport = 1100 available)', () => {
    const { container } = renderAt('/app', <SideNavigationRail />);
    expect(container.querySelector('[data-side-navigation]')).toHaveClass('w-20');
  });
});

describe('PageHeader', () => {
  it('renders a 44px neutral icon back button and the page-title role', () => {
    const onBack = vi.fn();
    render(<PageHeader title="제목" backLabel="뒤로" onBack={onBack} />);
    const back = screen.getByRole('button', { name: '뒤로' });
    expect(back).toHaveClass('size-11');
    expect(back.querySelector('svg')).not.toBeNull();
    expect(back).not.toHaveTextContent('←');
    expect(screen.getByRole('heading', { level: 1, name: '제목' })).toHaveClass('type-page-title');
    back.click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('omits the back button without onBack', () => {
    render(<PageHeader title="제목" backLabel="뒤로" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
