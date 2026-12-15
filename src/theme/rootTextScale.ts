/**
 * 루트 글자 크기가 기본(16px)보다 커지면 <html data-text-scaled>를 켠다(RPL-491).
 * 기본 크기에서는 요약 1줄 말줄임을 유지하고, 확대 시에만 줄바꿈해 내용 손실을 막는다(WCAG 1.4.4).
 * 기준은 뷰포트/컨테이너 폭이 아니라 루트 font-size다. 1rem 폭의 숨김 probe를 ResizeObserver로
 * 관찰하므로 OS/브라우저 글자 크기가 실행 중 바뀌어도 반응한다.
 */
export const TEXT_SCALED_ATTRIBUTE = 'data-text-scaled';
const DEFAULT_ROOT_FONT_SIZE_PX = 16;

export function isRootTextScaled(root: HTMLElement = document.documentElement): boolean {
  const size = Number.parseFloat(getComputedStyle(root).fontSize);
  return Number.isFinite(size) && size > DEFAULT_ROOT_FONT_SIZE_PX;
}

export function syncRootTextScale(root: HTMLElement = document.documentElement): void {
  if (isRootTextScaled(root)) root.setAttribute(TEXT_SCALED_ATTRIBUTE, '');
  else root.removeAttribute(TEXT_SCALED_ATTRIBUTE);
}

/** 관찰을 시작하고 정리 함수를 돌려준다. ResizeObserver가 없으면 한 번만 동기화한다. */
export function observeRootTextScale(doc: Document = document): () => void {
  const root = doc.documentElement;
  syncRootTextScale(root);
  if (typeof ResizeObserver === 'undefined' || !doc.body) return () => undefined;

  const probe = doc.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:1rem;height:0;visibility:hidden;pointer-events:none;';
  doc.body.appendChild(probe);
  const sync = () => syncRootTextScale(root);
  const observer = new ResizeObserver(sync);
  observer.observe(probe);
  // 스타일 주입·html style 변경은 마이크로태스크로 즉시 반영해 ResizeObserver 지연 구간을 없앤다.
  const mutations = new MutationObserver(sync);
  mutations.observe(doc.head, { childList: true, subtree: true, characterData: true });
  mutations.observe(root, { attributes: true, attributeFilter: ['style', 'class'] });
  return () => {
    observer.disconnect();
    mutations.disconnect();
    probe.remove();
    root.removeAttribute(TEXT_SCALED_ATTRIBUTE);
  };
}
