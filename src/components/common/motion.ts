import { useEffect, useState } from 'react';

/**
 * 움직임 시간 토큰. CSS 쪽 값은 globals.css `:root`의 `--motion-*`과 같아야 한다.
 * 시간 값은 120·200·280ms 세 가지만 쓴다. 열림은 280ms ease-out, 닫힘은 200ms ease-in.
 * 닫힘 애니메이션이 끝나야 unmount하므로, 닫힘 값은 unmount 타이머에도 그대로 쓰인다.
 */
export const MOTION_ENTER_MS = 280;
export const MOTION_EXIT_MS = 200;

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function readPrefersReducedMotion(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

/**
 * 감소 모드(prefers-reduced-motion)면 true. 이동 없이 opacity만 쓰는 분기에 쓴다.
 * 마운트 시점에 한 번 읽는다. 열린 뒤 설정이 바뀌어도 그 열림 동안은 그대로 둬서 애니메이션이 중간에 바뀌지 않게 한다.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced] = useState(readPrefersReducedMotion);
  return reduced;
}

/**
 * 감소 모드를 마운트 뒤에도 따라간다. 항상 떠 있는 영역(저장 알림 등)처럼 OS 설정이 바뀌는 동안 살아 있는 곳에 쓴다.
 * 열림·닫힘 한 번에 묶인 애니메이션에는 쓰지 않는다(중간에 분기가 바뀌면 애니메이션이 끊긴다).
 */
export function useLivePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readPrefersReducedMotion);
  useEffect(() => {
    let query: MediaQueryList | undefined;
    try {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      query = window.matchMedia(REDUCED_MOTION_QUERY);
    } catch {
      return;
    }
    if (!query) return;
    const target = query;
    const sync = () => setReduced(target.matches);
    sync();
    target.addEventListener?.('change', sync);
    return () => target.removeEventListener?.('change', sync);
  }, []);
  return reduced;
}
