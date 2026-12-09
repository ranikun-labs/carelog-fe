import {
  TEXT_SCALED_ATTRIBUTE,
  isRootTextScaled,
  observeRootTextScale,
} from '@/theme/rootTextScale';

let trigger: () => void = () => undefined;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        trigger = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.style.fontSize = '';
  document.documentElement.removeAttribute(TEXT_SCALED_ATTRIBUTE);
});

describe('root text scale', () => {
  it('기본 16px에서는 켜지지 않고 확대하면 켜진다', () => {
    document.documentElement.style.fontSize = '16px';
    expect(isRootTextScaled()).toBe(false);
    document.documentElement.style.fontSize = '17px';
    expect(isRootTextScaled()).toBe(true);
  });

  it('크기가 바뀌면 속성이 따라 바뀌고 정리하면 제거된다', () => {
    document.documentElement.style.fontSize = '16px';
    const stop = observeRootTextScale();
    expect(document.documentElement.hasAttribute(TEXT_SCALED_ATTRIBUTE)).toBe(false);
    document.documentElement.style.fontSize = '32px';
    trigger();
    expect(document.documentElement.hasAttribute(TEXT_SCALED_ATTRIBUTE)).toBe(true);
    document.documentElement.style.fontSize = '16px';
    trigger();
    expect(document.documentElement.hasAttribute(TEXT_SCALED_ATTRIBUTE)).toBe(false);
    document.documentElement.style.fontSize = '32px';
    trigger();
    stop();
    expect(document.documentElement.hasAttribute(TEXT_SCALED_ATTRIBUTE)).toBe(false);
  });
});
