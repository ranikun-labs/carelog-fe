import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { MOTION_EXIT_MS, usePrefersReducedMotion } from '@/components/common/motion';
import { Button } from '@/components/ui/button';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  /** 안전한 쪽(되돌아가기). 열릴 때 기본 포커스, Esc도 이쪽이다. */
  cancelLabel: string;
  /** 위험한 쪽(진행). 확정 버튼만 위험색이다. */
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  /** 취소로 닫힐 때 포커스를 돌려줄 요소. 없으면 브라우저가 연 쪽으로 복원한다. */
  restoreFocusTo?: () => HTMLElement | null | undefined;
}

/**
 * 공통 확인 Dialog(모달). 네이티브 `<dialog>` + showModal()이라 배경 비활성·포커스 가둠·Esc를 브라우저가 맡는다.
 * 의존성 없이 접근 가능한 모달을 얻기 위한 선택이다. 이름·설명은 aria로 연결한다.
 * 움직임: 열림 280ms ease-out, 닫힘 200ms ease-in(배경 fade + 창 opacity·작은 이동, scale 없음).
 * 닫힘 애니메이션이 끝날 때까지 dialog를 열어 둔다. 그래서 포커스 복원·close()는 닫힘 끝에 실행된다.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  restoreFocusTo,
}: ConfirmDialogProps) {
  const reduced = usePrefersReducedMotion();
  const [mounted, setMounted] = useState(open);
  // 열리는 순간 같은 렌더에서 dialog를 올린다(showModal은 effect에서 호출되므로 노드가 먼저 있어야 한다).
  if (open && !mounted) setMounted(true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(restoreFocusTo);
  const restoreOnCloseRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const exiting = mounted && !open;

  useEffect(() => {
    restoreFocusRef.current = restoreFocusTo;
  });

  // 열림: 같은 dialog가 이미 떠 있으면(닫는 중 재오픈) 다시 열지 않고 포커스만 맞춘다. 그래서 하나만 보인다.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    cancelRef.current?.focus();
  }, [open, mounted]);

  // 닫힘: 닫힘 애니메이션이 끝난 뒤 native close → 취소였다면 포커스 복원 → unmount.
  // close()는 모달을 연 요소(예: 눌렀던 내비 링크)로 포커스를 되돌린다. 취소였다면 그 뒤에 입력으로 다시 옮긴다.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open || !mounted || !dialog) return;
    const timer = setTimeout(() => {
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
      if (restoreOnCloseRef.current) {
        restoreOnCloseRef.current = false;
        restoreFocusRef.current?.()?.focus();
      }
      setMounted(false);
    }, MOTION_EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  if (!mounted) return null;

  function cancel() {
    // 닫는 중에는 취소를 다시 실행하지 않는다(중복 클릭·Enter·Space 포함).
    if (exiting) return;
    restoreOnCloseRef.current = true;
    onCancel();
  }

  function confirm() {
    // 닫는 중 확정은 무시한다. 취소 뒤 "나가기"가 실행되어 입력이 지워지는 것을 막는다.
    if (exiting) return;
    onConfirm();
  }

  return (
    <dialog
      ref={dialogRef}
      data-confirm-dialog
      data-motion={reduced ? 'fade' : 'rise'}
      data-motion-state={exiting ? 'exit' : 'enter'}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        // 닫는 중 Esc는 무시한다. 같은 취소가 두 번 전달되지 않게 한다.
        if (!exiting) cancel();
      }}
      className="bg-card text-foreground rounded-sheet shadow-overlay backdrop:bg-scrim m-auto w-[calc(100%-32px)] max-w-sm p-6"
    >
      <h2 id={titleId} className="type-section-title text-foreground break-keep">
        {title}
      </h2>
      {description ? (
        <p id={descriptionId} className="type-body text-text-secondary mt-2 break-keep">
          {description}
        </p>
      ) : null}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          ref={cancelRef}
          type="button"
          variant="neutral"
          data-confirm-dialog-cancel
          // disabled를 쓰면 포커스된 버튼이 즉시 포커스를 잃고 body로 빠진다.
          // aria-disabled로 포커스를 유지하고, 동작은 cancel()의 exiting 가드로 막는다.
          aria-disabled={exiting || undefined}
          onClick={cancel}
        >
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant="danger-strong"
          data-confirm-dialog-confirm
          aria-disabled={exiting || undefined}
          onClick={confirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
