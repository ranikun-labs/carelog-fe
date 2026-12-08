import type { ReactNode } from 'react';
import { useNavigationType } from 'react-router';

import { usePrefersReducedMotion } from '@/components/common/motion';
import { routeEnterVariant } from '@/components/layout/routeEnterVariant';

/**
 * 화면 전환 래퍼. 호출하는 쪽이 `key`로 화면 단위를 넘기면, 그 키가 바뀔 때만 이 래퍼가 다시 마운트되어 애니메이션이 한 번 돈다.
 * 같은 화면 안의 이동(고객 A → B 등)에는 움직이지 않는다. 래퍼는 높이를 그대로 물려받아 자식의 h-full 체인을 유지한다.
 * 애니메이션은 `backwards` fill이라 끝나면 transform이 남지 않는다. 남으면 fixed 자식(저장 알림)의 기준이 바뀐다.
 * 입력·포커스·스크롤 위치는 막지 않는다(inert·pointer-events 없음).
 */
export function RouteEnterMotion({
  isTabRoot,
  children,
}: {
  isTabRoot: boolean;
  children: ReactNode;
}) {
  const navigationType = useNavigationType();
  const reduced = usePrefersReducedMotion();
  const variant = routeEnterVariant({ reduced, navigationType, isTabRoot });
  return (
    <div data-route-enter={variant} className={`route-enter-${variant} h-full min-h-0 min-w-0`}>
      {children}
    </div>
  );
}
