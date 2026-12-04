import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MotionPanel } from '@/components/common/MotionPanel';
import { MOTION_ENTER_MS, MOTION_EXIT_MS } from '@/components/common/motion';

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

let mountCount = 0;

function Probe({ open }: { open: boolean }) {
  // 마운트 횟수를 세서 "닫힘 뒤 unmount"와 "재오픈 때 같은 노드 재사용"을 구분한다.
  const [id] = useState(() => ++mountCount);
  return (
    <MotionPanel open={open}>
      <p data-testid="panel-body">패널 {id}</p>
    </MotionPanel>
  );
}

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        토글
      </button>
      <Probe open={open} />
    </div>
  );
}

describe('MotionPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mountCount = 0;
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders nothing while closed and keeps the 280/200ms motion timings in one place', () => {
    render(<Probe open={false} />);
    expect(screen.queryByTestId('panel-body')).not.toBeInTheDocument();
    expect(MOTION_ENTER_MS).toBe(280);
    expect(MOTION_EXIT_MS).toBe(200);
  });

  it('opens with the enter state and rise motion, not reduced', () => {
    render(<Probe open />);
    const body = screen.getByTestId('panel-body');
    const wrapper = body.parentElement as HTMLElement;
    expect(wrapper).toHaveAttribute('data-motion-state', 'enter');
    expect(wrapper).toHaveAttribute('data-motion', 'rise');
    expect(wrapper).not.toHaveAttribute('inert');
  });

  it('keeps content mounted for the exit animation, then unmounts after 200ms', () => {
    const { rerender } = render(<Probe open />);
    rerender(<Probe open={false} />);

    const body = screen.getByTestId('panel-body');
    const wrapper = body.parentElement as HTMLElement;
    expect(wrapper).toHaveAttribute('data-motion-state', 'exit');
    expect(wrapper).toHaveAttribute('inert');

    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS - 1);
    });
    expect(screen.getByTestId('panel-body')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('panel-body')).not.toBeInTheDocument();
  });

  it('reopening during the exit keeps a single node and returns to enter', () => {
    const { rerender } = render(<Probe open />);
    const first = screen.getByTestId('panel-body');
    rerender(<Probe open={false} />);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender(<Probe open />);

    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS * 2);
    });
    const bodies = screen.getAllByTestId('panel-body');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toBe(first);
    expect(bodies[0].parentElement).toHaveAttribute('data-motion-state', 'enter');
    expect(bodies[0].parentElement).not.toHaveAttribute('inert');
  });

  it('switches to opacity-only (fade) when reduced motion is preferred', () => {
    stubReducedMotion(true);
    const { rerender } = render(<Probe open />);
    expect(screen.getByTestId('panel-body').parentElement).toHaveAttribute('data-motion', 'fade');

    rerender(<Probe open={false} />);
    expect(screen.getByTestId('panel-body').parentElement).toHaveAttribute('data-motion', 'fade');
    expect(screen.getByTestId('panel-body').parentElement).toHaveAttribute(
      'data-motion-state',
      'exit',
    );
  });

  it('works as a harness: toggling open and closed mounts and unmounts the content', () => {
    render(<Harness />);
    expect(screen.queryByTestId('panel-body')).not.toBeInTheDocument();

    act(() => {
      screen.getByRole('button', { name: '토글' }).click();
    });
    expect(screen.getByTestId('panel-body')).toBeInTheDocument();

    act(() => {
      screen.getByRole('button', { name: '토글' }).click();
    });
    expect(screen.getByTestId('panel-body')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(MOTION_EXIT_MS);
    });
    expect(screen.queryByTestId('panel-body')).not.toBeInTheDocument();
  });
});
