import { useEffect, useState, type ReactNode } from 'react';

import { MOTION_EXIT_MS, usePrefersReducedMotion } from '@/components/common/motion';

interface MotionPanelProps {
  open: boolean;
  children: ReactNode;
}

/**
 * 인라인 패널의 열림(280ms ease-out, opacity + 8px 이동)·닫힘(200ms ease-in) 래퍼.
 * 닫힘 애니메이션이 끝난 뒤에만 children을 unmount한다. 닫는 중 다시 열면 같은 노드를 이어 쓰므로 하나만 보인다.
 * 감소 모드에서는 이동 없이 opacity만 바뀐다. transform·opacity만 쓰고 크기는 건드리지 않는다.
 */
export function MotionPanel({ open, children }: MotionPanelProps) {
  const reduced = usePrefersReducedMotion();
  const [mounted, setMounted] = useState(open);

  // 열리는 순간 같은 렌더에서 children을 올린다(effect 한 틱 늦으면 첫 프레임이 비어 보인다).
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), MOTION_EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  if (!open && !mounted) return null;

  const exiting = !open;
  return (
    <div
      data-motion={reduced ? 'fade' : 'rise'}
      data-motion-state={exiting ? 'exit' : 'enter'}
      // 닫는 중에는 입력을 막아 제출·취소가 두 번 실행되지 않게 한다.
      inert={exiting}
    >
      {children}
    </div>
  );
}
