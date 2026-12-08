import { useState, type ReactNode } from 'react';
import { useLocation, useNavigationType } from 'react-router';

import { usePrefersReducedMotion } from '@/components/common/motion';
import { createFirstLoadTracker, routeEnterVariant } from '@/components/layout/routeEnterVariant';

/** 문서 단위 첫 로드 판정. 모듈 하나를 모든 래퍼가 함께 쓴다(routeEnterVariant.ts 참고). */
const isFirstLoad = createFirstLoadTracker();

/**
 * 화면 전환 래퍼. 호출하는 쪽이 `key`로 화면 단위를 넘기면, 그 키가 바뀔 때만 이 래퍼가 다시 마운트되어 애니메이션이 한 번 돈다.
 * 같은 화면 안의 이동(고객 A → B 등)에는 움직이지 않는다. 래퍼는 높이를 그대로 물려받아 자식의 h-full 체인을 유지한다.
 * 애니메이션은 `backwards` fill이라 끝나면 transform이 남지 않는다. 남으면 fixed 자식(저장 알림)의 기준이 바뀐다.
 * 입력·포커스·스크롤 위치는 막지 않는다(inert·pointer-events 없음).
 * 움직임 종류는 마운트 때 정하고 그 뒤 바뀌지 않는다(중간에 바뀌면 애니메이션이 다시 시작된다).
 * fadeOnly는 방향 없이 fade만 쓴다(넓은 화면의 주 목록 칸은 탭 전환을 fade로만 보인다).
 */
export function RouteEnterMotion({
  isTabRoot,
  fadeOnly = false,
  children,
}: {
  isTabRoot: boolean;
  fadeOnly?: boolean;
  children: ReactNode;
}) {
  const navigationType = useNavigationType();
  const { key: locationKey } = useLocation();
  const reduced = usePrefersReducedMotion();
  // 추적기는 매 렌더 호출해 모든 앱 안 이동을 본다. 종류(variant)는 마운트 시 한 번 정한다.
  // 같은 래퍼 안에서 나중에 종류가 바뀌면 CSS animation-name이 바뀌어 애니메이션이 다시 돈다.
  const firstLoad = isFirstLoad(locationKey);
  const [variant] = useState(() =>
    routeEnterVariant({ reduced, navigationType, isTabRoot, firstLoad, fadeOnly }),
  );
  return (
    <div data-route-enter={variant} className={`route-enter-${variant} h-full min-h-0 min-w-0`}>
      {children}
    </div>
  );
}
