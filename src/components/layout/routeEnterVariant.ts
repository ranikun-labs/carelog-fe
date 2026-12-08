import { NavigationType } from 'react-router';

/**
 * 들어오는 화면의 움직임 종류.
 * - tab: 하단 탭 전환. fade만, 200ms ease-out.
 * - forward: 목록→상세 앞으로. 오른쪽 8px(--motion-travel)에서 제자리로 오며 fade, 200ms ease-out.
 * - back: 뒤로. 반대 방향(왼쪽 8px)에서 제자리로 오며 fade, 120ms ease-in.
 * - reduced: 감소 모드. 이동 없이 fade만, 120ms.
 */
export type RouteEnterVariant = 'tab' | 'forward' | 'back' | 'reduced';

interface RouteEnterInput {
  reduced: boolean;
  navigationType: NavigationType;
  isTabRoot: boolean;
}

/**
 * 뒤로(POP)는 탭 루트로 돌아가더라도 목록→상세의 뒤로 가기이므로 방향을 우선한다.
 * 탭 전환은 PUSH로 탭 루트에 들어올 때만 fade다.
 */
export function routeEnterVariant({
  reduced,
  navigationType,
  isTabRoot,
}: RouteEnterInput): RouteEnterVariant {
  if (reduced) return 'reduced';
  if (navigationType === NavigationType.Pop) return 'back';
  if (isTabRoot) return 'tab';
  return 'forward';
}
