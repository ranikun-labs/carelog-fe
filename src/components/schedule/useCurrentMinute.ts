import { useEffect, useReducer } from 'react';

const MINUTE_MS = 60_000;

/**
 * 1분마다(정각 분에 맞춰), 그리고 앱으로 돌아올 때 화면을 다시 그린다. "지금" 선·정리 필요·오늘 표시가 낡지 않게 한다.
 * 가려진 동안에는 돌지 않는다. 시각을 고정해 넘기면(시험 등) 그 시각을 그대로 쓰고 돌지 않는다.
 */
export function useCurrentMinute(fixedNow?: Date): Date {
  const enabled = fixedNow === undefined;
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      timer = window.setTimeout(
        () => {
          redraw();
          schedule();
        },
        MINUTE_MS - (Date.now() % MINUTE_MS),
      );
    };
    const onVisibilityChange = () => {
      if (!document.hidden) redraw();
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled]);

  return fixedNow ?? new Date();
}
