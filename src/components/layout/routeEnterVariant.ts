import { NavigationType } from 'react-router';

/**
 * 들어오는 화면의 움직임 종류.
 * - tab: 하단 탭 전환. fade만, 200ms ease-out.
 * - forward: 목록→상세 앞으로. 오른쪽 8px(--motion-travel)에서 제자리로 오며 fade, 200ms ease-out.
 * - back: 뒤로. 반대 방향(왼쪽 8px)에서 제자리로 오며 fade, 120ms ease-in.
 * - initial: 새로고침·직접 진입 첫 화면. 이동 없이 fade만, 200ms ease-out(뒤로 방향을 재생하지 않는다).
 * - reduced: 감소 모드. 이동 없이 fade만, 120ms.
 * - none: 움직이지 않음. 넓은 화면의 주 목록 칸이 상세로 이동할 때(목록은 그대로 둔다).
 */
export type RouteEnterVariant = 'tab' | 'forward' | 'back' | 'initial' | 'reduced' | 'none';

interface RouteEnterInput {
  reduced: boolean;
  navigationType: NavigationType;
  isTabRoot: boolean;
  /** 이 문서에서 앱 안 이동이 한 번도 없었으면 true(createFirstLoadTracker 참고). */
  firstLoad: boolean;
  /**
   * 주 목록 칸 자리. 방향 없이 fade만 쓰고, 하단 탭 전환(PUSH로 탭 루트 도착)과 첫 로드에만 움직인다.
   * 상세 이동·뒤로에는 움직이지 않는다(라우트 트리 때문에 호스트가 다시 마운트되어도 목록은 fade하지 않는다).
   */
  fadeOnly?: boolean;
}

/**
 * 뒤로(POP)는 탭 루트로 돌아가더라도 목록→상세의 뒤로 가기이므로 방향을 우선한다.
 * 탭 전환은 PUSH로 탭 루트에 들어올 때만 fade다.
 * 첫 로드는 POP으로 보여도 "뒤로"가 아니므로 back을 쓰지 않는다.
 */
export function routeEnterVariant({
  reduced,
  navigationType,
  isTabRoot,
  firstLoad,
  fadeOnly = false,
}: RouteEnterInput): RouteEnterVariant {
  if (fadeOnly) {
    const tabSwitch = navigationType === NavigationType.Push && isTabRoot;
    if (!firstLoad && !tabSwitch) return 'none';
    if (reduced) return 'reduced';
    return firstLoad ? 'initial' : 'tab';
  }
  if (reduced) return 'reduced';
  if (navigationType === NavigationType.Pop) return firstLoad ? 'initial' : 'back';
  if (isTabRoot) return 'tab';
  return 'forward';
}

/**
 * 첫 로드 판정 추적기. 문서(탭) 단위로 한 번 만든다.
 *
 * 왜 navigationType·history.state만으로 판정하지 않는가:
 * - 새로고침·직접 진입도 POP으로 들어오므로 navigationType만으로는 뒤로 가기와 구분되지 않는다.
 * - 첫 진입 항목의 history.state.idx는 null이고, 앱 안에서 처음 있던 항목으로 뒤로 돌아올 때도 null이다.
 *   그래서 state로 판정하면 실제 뒤로 가기를 첫 로드로 잘못 고른다.
 * 그래서 "이 문서에서 location.key가 처음 값에서 한 번이라도 바뀌었는가"로 본다.
 * 한 번도 안 바뀌었으면 첫 로드다. 새로고침하면 모듈이 새로 만들어지므로 다시 첫 로드가 된다.
 */
export function createFirstLoadTracker(): (locationKey: string) => boolean {
  let initialKey: string | null = null;
  let navigated = false;
  return (locationKey: string) => {
    if (initialKey === null) {
      initialKey = locationKey;
    } else if (locationKey !== initialKey) {
      navigated = true;
    }
    return !navigated;
  };
}
