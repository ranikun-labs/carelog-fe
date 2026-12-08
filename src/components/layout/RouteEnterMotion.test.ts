import { NavigationType } from 'react-router';
import { createFirstLoadTracker, routeEnterVariant } from '@/components/layout/routeEnterVariant';

describe('routeEnterVariant', () => {
  it('감소 모드면 방향과 상관없이 fade만 쓴다', () => {
    expect(
      routeEnterVariant({
        reduced: true,
        navigationType: NavigationType.Push,
        isTabRoot: false,
        firstLoad: false,
      }),
    ).toBe('reduced');
    expect(
      routeEnterVariant({
        reduced: true,
        navigationType: NavigationType.Pop,
        isTabRoot: true,
        firstLoad: true,
      }),
    ).toBe('reduced');
  });

  it('목록→상세 앞으로(PUSH)는 forward, 뒤로(POP)는 back이다', () => {
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Push,
        isTabRoot: false,
        firstLoad: false,
      }),
    ).toBe('forward');
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Pop,
        isTabRoot: false,
        firstLoad: false,
      }),
    ).toBe('back');
  });

  it('탭 루트로 PUSH 전환하면 tab(fade)이고, 상세에서 목록으로 뒤로 가면 back이다', () => {
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Push,
        isTabRoot: true,
        firstLoad: false,
      }),
    ).toBe('tab');
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Pop,
        isTabRoot: true,
        firstLoad: false,
      }),
    ).toBe('back');
  });

  it('첫 로드(새로고침·직접 진입)는 POP이어도 back을 재생하지 않고 initial(fade)이다', () => {
    for (const isTabRoot of [true, false]) {
      expect(
        routeEnterVariant({
          reduced: false,
          navigationType: NavigationType.Pop,
          isTabRoot,
          firstLoad: true,
        }),
      ).toBe('initial');
    }
  });

  it('주 목록 칸(fadeOnly)은 탭 전환(PUSH로 탭 루트)에만 fade하고, 상세 이동·뒤로에는 움직이지 않는다', () => {
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Push,
        isTabRoot: true,
        firstLoad: false,
        fadeOnly: true,
      }),
    ).toBe('tab');
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Push,
        isTabRoot: false,
        firstLoad: false,
        fadeOnly: true,
      }),
    ).toBe('none');
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Pop,
        isTabRoot: true,
        firstLoad: false,
        fadeOnly: true,
      }),
    ).toBe('none');
  });

  it('주 목록 칸은 감소 모드여도 상세 이동에는 움직이지 않고, 탭 전환·첫 로드는 reduced 또는 initial이다', () => {
    expect(
      routeEnterVariant({
        reduced: true,
        navigationType: NavigationType.Push,
        isTabRoot: false,
        firstLoad: false,
        fadeOnly: true,
      }),
    ).toBe('none');
    expect(
      routeEnterVariant({
        reduced: true,
        navigationType: NavigationType.Push,
        isTabRoot: true,
        firstLoad: false,
        fadeOnly: true,
      }),
    ).toBe('reduced');
    expect(
      routeEnterVariant({
        reduced: false,
        navigationType: NavigationType.Pop,
        isTabRoot: true,
        firstLoad: true,
        fadeOnly: true,
      }),
    ).toBe('initial');
  });
});

describe('createFirstLoadTracker', () => {
  it('처음 보는 키는 첫 로드이고, 앱 안에서 키가 바뀌면 그 뒤로는 첫 로드가 아니다', () => {
    const isFirstLoad = createFirstLoadTracker();
    expect(isFirstLoad('default')).toBe(true);
    expect(isFirstLoad('default')).toBe(true);
    expect(isFirstLoad('abc123')).toBe(false);
  });

  it('앱 안에서 처음 있던 항목으로 뒤로 돌아와도(키가 다시 default) 첫 로드가 아니다', () => {
    const isFirstLoad = createFirstLoadTracker();
    expect(isFirstLoad('default')).toBe(true);
    expect(isFirstLoad('abc123')).toBe(false);
    expect(isFirstLoad('default')).toBe(false);
  });

  it('새 문서(새로고침)는 새 추적기로 다시 첫 로드가 된다', () => {
    const before = createFirstLoadTracker();
    before('default');
    before('abc123');
    const reloaded = createFirstLoadTracker();
    expect(reloaded('abc123')).toBe(true);
  });
});
