import { NavigationType } from 'react-router';
import { routeEnterVariant } from '@/components/layout/routeEnterVariant';

describe('routeEnterVariant', () => {
  it('감소 모드면 방향과 상관없이 fade만 쓴다', () => {
    expect(
      routeEnterVariant({ reduced: true, navigationType: NavigationType.Push, isTabRoot: false }),
    ).toBe('reduced');
    expect(
      routeEnterVariant({ reduced: true, navigationType: NavigationType.Pop, isTabRoot: true }),
    ).toBe('reduced');
  });

  it('목록→상세 앞으로(PUSH)는 forward, 뒤로(POP)는 back이다', () => {
    expect(
      routeEnterVariant({ reduced: false, navigationType: NavigationType.Push, isTabRoot: false }),
    ).toBe('forward');
    expect(
      routeEnterVariant({ reduced: false, navigationType: NavigationType.Pop, isTabRoot: false }),
    ).toBe('back');
  });

  it('탭 루트로 PUSH 전환하면 tab(fade)이고, 상세에서 목록으로 뒤로 가면 back이다', () => {
    expect(
      routeEnterVariant({ reduced: false, navigationType: NavigationType.Push, isTabRoot: true }),
    ).toBe('tab');
    expect(
      routeEnterVariant({ reduced: false, navigationType: NavigationType.Pop, isTabRoot: true }),
    ).toBe('back');
  });
});
