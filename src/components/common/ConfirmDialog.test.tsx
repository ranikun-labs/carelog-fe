import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { MOTION_EXIT_MS } from '@/components/common/motion';

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function Harness({
  onCancel = () => undefined,
  onConfirm = () => undefined,
  initialOpen = false,
}: {
  onCancel?: () => void;
  onConfirm?: () => void;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <div>
      <input aria-label="메모" />
      <button type="button" onClick={() => setOpen(true)}>
        열기
      </button>
      <ConfirmDialog
        open={open}
        title="작성 중인 내용이 사라져요"
        description="나가면 입력한 내용이 지워져요."
        cancelLabel="계속 작성"
        confirmLabel="나가기"
        restoreFocusTo={() => document.querySelector('input')}
        onCancel={() => {
          onCancel();
          setOpen(false);
        }}
        onConfirm={() => {
          onConfirm();
          setOpen(false);
        }}
      />
    </div>
  );
}

function getDialog() {
  return document.querySelector<HTMLDialogElement>('[data-confirm-dialog]');
}

describe('ConfirmDialog motion and behavior', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is not rendered while closed', () => {
    render(<Harness />);
    expect(getDialog()).toBeNull();
  });

  it('opens with enter state, focuses the safe (cancel) button, and uses rise motion', () => {
    render(<Harness />);
    act(() => {
      screen.getByRole('button', { name: '열기' }).click();
    });
    const dialog = getDialog();
    expect(dialog).not.toBeNull();
    expect(dialog).toHaveAttribute('data-motion-state', 'enter');
    expect(dialog).toHaveAttribute('data-motion', 'rise');
    expect(screen.getByRole('button', { name: '계속 작성' })).toHaveFocus();
  });

  it('stays in the DOM during the exit (200ms), then closes and restores focus', () => {
    render(<Harness initialOpen />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });

    const dialog = getDialog();
    expect(dialog).not.toBeNull();
    expect(dialog).toHaveAttribute('data-motion-state', 'exit');
    expect(screen.getByText('작성 중인 내용이 사라져요')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS - 1);
    });
    expect(getDialog()).not.toBeNull();
    expect(screen.getByRole('button', { name: '계속 작성' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(getDialog()).toBeNull();
    expect(screen.getByLabelText('메모')).toHaveFocus();
  });

  it('ignores Esc while exiting so cancel runs only once', () => {
    const onCancel = vi.fn();
    render(<Harness initialOpen onCancel={onCancel} />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    const dialog = getDialog()!;
    act(() => {
      fireEvent(dialog, new Event('cancel', { cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('reopening during the exit keeps a single dialog and returns to enter', () => {
    render(<Harness initialOpen />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    act(() => {
      screen.getByRole('button', { name: '열기' }).click();
    });

    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS * 2);
    });
    expect(document.querySelectorAll('[data-confirm-dialog]')).toHaveLength(1);
    expect(getDialog()).toHaveAttribute('data-motion-state', 'enter');
    expect(screen.getByRole('button', { name: '계속 작성' })).toHaveFocus();
  });

  it('switches to opacity-only (fade) when reduced motion is preferred', () => {
    stubReducedMotion(true);
    render(<Harness />);
    act(() => {
      screen.getByRole('button', { name: '열기' }).click();
    });
    expect(getDialog()).toHaveAttribute('data-motion', 'fade');

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    expect(getDialog()).toHaveAttribute('data-motion', 'fade');
    expect(getDialog()).toHaveAttribute('data-motion-state', 'exit');
  });

  it('confirm path still calls onConfirm and leaves through the exit state', () => {
    const onConfirm = vi.fn();
    render(<Harness initialOpen onConfirm={onConfirm} />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '나가기' }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(getDialog()).toHaveAttribute('data-motion-state', 'exit');
    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS);
    });
    expect(getDialog()).toBeNull();
  });

  it('ignores the confirm click during the exit after cancel, so the draft is kept', () => {
    const onConfirm = vi.fn();
    render(<Harness initialOpen onConfirm={onConfirm} />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    // 취소 직후(닫힘 200ms 안) 확인 버튼을 눌러도 확정되지 않는다.
    expect(getDialog()).toHaveAttribute('data-motion-state', 'exit');
    expect(screen.getByRole('button', { name: '나가기' })).toHaveAttribute('aria-disabled', 'true');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '나가기' }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps focus inside the dialog while exiting (not on body)', () => {
    render(<Harness initialOpen />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    const active = document.activeElement;
    expect(active).not.toBe(document.body);
    expect(getDialog()).toContainElement(active as HTMLElement);
    expect(active).toBe(screen.getByRole('button', { name: '계속 작성' }));
  });

  it('keeps both buttons focusable while closing: no disabled attribute, aria-disabled set, dialog not inert', () => {
    // disabled를 쓰면 포커스가 body로 빠진다(ConfirmDialog.tsx). 닫는 중에도 두 버튼은 disabled가 없고 aria-disabled로만 표시한다.
    render(<Harness initialOpen />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    expect(getDialog()).toHaveAttribute('data-motion-state', 'exit');

    const cancelButton = screen.getByRole('button', { name: '계속 작성' });
    const confirmButton = screen.getByRole('button', { name: '나가기' });
    expect(cancelButton).not.toBeDisabled();
    expect(cancelButton).not.toHaveAttribute('disabled');
    expect(cancelButton).toHaveAttribute('aria-disabled', 'true');
    expect(confirmButton).not.toBeDisabled();
    expect(confirmButton).not.toHaveAttribute('disabled');
    expect(confirmButton).toHaveAttribute('aria-disabled', 'true');
    expect(getDialog()).not.toHaveAttribute('inert');
    expect(getDialog()?.closest('[inert]')).toBeNull();
  });

  it('does not run cancel twice when the cancel button is clicked again while exiting', () => {
    const onCancel = vi.fn();
    render(<Harness initialOpen onCancel={onCancel} />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS);
    });
    expect(screen.getByLabelText('메모')).toHaveFocus();
  });
});
