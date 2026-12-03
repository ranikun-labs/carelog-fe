/* eslint-disable react-refresh/only-export-components */
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { LeaveGuard } from '@/components/common/LeaveGuard';
import { getDefaultPlannedDateTimeLocal } from '@/components/schedule/agendaModel';
import { parseExistingLocalDateTime } from '@/components/schedule/localDateTime';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import type { CustomerEvent } from '@/domain/customerEvent';
import { getCarelogMessageKey } from '@/integrations/carelog/errorMapping';
import { useTranslation } from '@/i18n/I18nContext';
import { useOptionalSaveSession, type SaveFailure } from '@/state/saveSessionContext';
import { cn } from '@/lib/utils';
import {
  useOptionalFailedEventEditDrafts,
  type EventFormDraft,
} from '@/state/EventCreateDraftContext';

/** 제출 시점의 입력값. 저장 실패·재마운트 복구에 쓴다(SaveFailure.snapshot). */
interface EventFormSnapshot {
  descriptor: string;
  note: string;
  scheduledAt: string;
  occurredAt: string;
}

export type EventFormMode = 'create' | 'edit';

export interface EventFormSubmitValues {
  status: 'PLANNED' | 'OCCURRED';
  descriptor: string;
  note: string;
  scheduledAt?: string;
  occurredAt?: string;
}

/** onSubmit 두 번째 인자. 성공 뒤 화면을 옮기는 부모는 navigate 전에 allowLeave()를 불러 저장 중 이탈 보호를 놓는다. */
export interface EventFormSubmitOptions {
  allowLeave: () => void;
  /** 저장 세션 소유권 확인. 세션 공급자가 없으면 없다(부모는 마운트 여부로 판단). */
  isCurrent?: () => boolean;
}

export interface EventFormInitialValues {
  status?: 'PLANNED' | 'OCCURRED';
  descriptor?: string;
  note?: string;
  scheduledAt?: string;
  occurredAt?: string;
}

interface EventFormProps {
  mode: EventFormMode;
  customerName: string;
  event?: CustomerEvent;
  now: Date;
  initialValues?: EventFormInitialValues;
  fixedCreateStatus?: 'PLANNED';
  onDraftChange?: (draft: EventFormDraft) => void;
  /** "나가기"를 확정하면 호출된다. 부모가 들고 있는 임시 초안을 버리는 데 쓴다. */
  onDiscard?: () => void;
  onSubmit: (
    values: EventFormSubmitValues,
    options: EventFormSubmitOptions,
  ) => void | Promise<void>;
  onValidationFailure?: () => void;
  onCancel: () => void;
  /** 저장 세션 키(업무 대상). 재마운트·대상 변경에도 저장 중 잠금과 소유권을 유지한다. */
  saveKey?: string;
  /** 새 예정 일정의 과거 시각 검사 기준 시각. 테스트는 주입하고, 생략하면 제출 시점의 현재 시각을 쓴다. */
  getNow?: () => Date;
}

/** 요소가 가장 가까운 스크롤(또는 잘라내는) 조상 안에서 완전히 보이는지. 조상이 없으면 창 기준. */
function isFullyVisible(element: HTMLElement): boolean {
  let scroller = element.parentElement;
  while (scroller && getComputedStyle(scroller).overflowY === 'visible') {
    scroller = scroller.parentElement;
  }
  const box = element.getBoundingClientRect();
  const bounds = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  return box.top >= bounds.top && box.bottom <= bounds.bottom;
}

export function EventForm({
  mode,
  customerName,
  event,
  now,
  initialValues,
  fixedCreateStatus,
  onDraftChange,
  onDiscard,
  onSubmit,
  onValidationFailure,
  onCancel,
  saveKey,
  getNow = () => new Date(),
}: EventFormProps) {
  const { t } = useTranslation();
  const initialStatus =
    event?.status === 'OCCURRED'
      ? 'OCCURRED'
      : (fixedCreateStatus ?? initialValues?.status ?? 'PLANNED');
  const [status, setStatus] = useState<'PLANNED' | 'OCCURRED'>(initialStatus);
  // 복구에는 실패 뒤의 최신 편집 초안을 먼저 사용하고, 없으면 제출 당시 값을 사용한다.
  const session = useOptionalSaveSession();
  const saveRecord = session && saveKey ? session.saveRecordFor(saveKey) : null;
  const submitted = saveRecord?.snapshot as EventFormSnapshot | undefined;
  const failedEditDrafts = useOptionalFailedEventEditDrafts();
  const failedEdit = mode === 'edit' && saveRecord?.status === 'failed' ? submitted : undefined;
  const restored = (failedEdit && failedEditDrafts?.get(failedEdit)) ?? submitted;
  const [descriptor, setDescriptor] = useState(
    restored?.descriptor ?? event?.descriptor ?? initialValues?.descriptor ?? '',
  );
  const [note, setNote] = useState(restored?.note ?? event?.note ?? initialValues?.note ?? '');
  const [scheduledAt, setScheduledAt] = useState(
    restored?.scheduledAt ??
      (event?.status === 'PLANNED'
        ? toDateTimeLocalValue(event.scheduledAt)
        : toDateTimeLocalValue(initialValues?.scheduledAt ?? event?.scheduledAt ?? '') ||
          getDefaultPlannedDateTimeLocal(undefined, now)),
  );
  const [occurredAt, setOccurredAt] = useState(
    restored?.occurredAt ??
      (event?.status === 'OCCURRED'
        ? toDateTimeLocalValue(event.occurredAt)
        : toDateTimeLocalValue(initialValues?.occurredAt ?? now.toISOString())),
  );
  const [error, setError] = useState<string | null>(null);
  const [timeErrorKind, setTimeErrorKind] = useState<'required' | 'past' | 'nonexistent' | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const recordError = saveRecord?.status === 'failed' ? saveRecord.message : null;
  const displayedError = error ?? recordError;
  // 실패 문구는 폼 아래쪽에 생기는데, 상단 배너가 뜨면 스크롤 영역이 줄어 보이지 않는 곳에 놓일 수 있다.
  // 새 문구가 생기면 스크롤 영역 안에서 보이는 자리로 가져온다.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const notice = errorRef.current;
    if (!displayedError || !notice) return;
    // 입력 중인 칸이 입력이나 배너 등장으로 가려졌으면 알림보다 먼저 그 칸을 보이게 한다.
    // 좁은 화면(393x320)에서는 칸과 알림이 함께 들어가지 않는 경우가 있고, 이때 알림을 위로 스크롤하면
    // 방금 Enter를 누른 칸이 화면 밖으로 밀려난다. 칸이 우선이고, 알림은 상단 배너가 같이 알린다.
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (focused && !isFullyVisible(focused)) {
      focused.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (isFullyVisible(notice)) return;
    notice.scrollIntoView({ block: 'nearest' });
    // 알림을 보이게 하느라 입력칸이 밀려 나갔으면 다시 보이게 한다.
    if (focused && !isFullyVisible(focused)) focused.scrollIntoView({ block: 'nearest' });
  }, [displayedError]);
  const remoteSaving = Boolean(session && saveKey && session.isSaving(saveKey));
  const saving = isSubmitting || remoteSaving;
  const submitLockRef = useRef(false);
  // 저장 진행 중(savingRef)과 이탈 허용(leaveAllowedRef). 이탈 보호는 (입력 있음 || 저장 중) && !허용 이다.
  const savingRef = useRef(false);
  const leaveAllowedRef = useRef(false);
  const lastFieldRef = useRef<HTMLElement | null>(null);
  const isEdit = mode === 'edit';
  const isOccurredEdit = event?.status === 'OCCURRED';
  const isFixedCreateStatus = !isEdit && fixedCreateStatus !== undefined;

  useEffect(() => {
    onDraftChange?.({ descriptor, note, scheduledAt, status, occurredAt });
  }, [descriptor, note, occurredAt, onDraftChange, scheduledAt, status]);

  function rememberFailedEdit(change: Partial<EventFormSnapshot>) {
    if (failedEdit) {
      failedEditDrafts?.set(failedEdit, { descriptor, note, scheduledAt, occurredAt, ...change });
    }
  }

  // 만들기: 제목·메모가 비어 있지 않을 때. 수정: 원래 값과 달라졌을 때. 저장 중에는 놓아준다.
  const hasUnsavedInput = () => {
    if (leaveAllowedRef.current || session?.isLeaveAllowed()) return false;
    if (savingRef.current || remoteSaving) return true;
    if (!isEdit) return descriptor.trim() !== '' || note.trim() !== '';
    return (
      descriptor !== (event?.descriptor ?? '') ||
      note !== (event?.note ?? '') ||
      (event?.status === 'PLANNED' && scheduledAt !== toDateTimeLocalValue(event.scheduledAt)) ||
      (event?.status === 'OCCURRED' && occurredAt !== toDateTimeLocalValue(event.occurredAt))
    );
  };

  function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (submitLockRef.current || remoteSaving) return;
    const time = status === 'PLANNED' ? scheduledAt : occurredAt;
    if (!time) {
      onValidationFailure?.();
      setTimeErrorKind('required');
      // noValidate라 브라우저가 첫 오류 입력으로 포커스를 옮겨 주지 않는다. 같은 동작을 직접 이어 준다.
      formEvent.currentTarget
        .querySelector<HTMLInputElement>(
          status === 'PLANNED'
            ? '[data-event-field="scheduledAt"]'
            : '[data-event-field="occurredAt"]',
        )
        ?.focus();
      return;
    }

    // 이 기기 시간대에 없는 시각(DST 건너뛴 구간)은 어떤 상태든 저장하지 않는다. 입력한 벽시계 값이 되돌아와야 한다.
    const parsedTime = parseExistingLocalDateTime(time);
    if (!parsedTime) {
      onValidationFailure?.();
      setTimeErrorKind('nonexistent');
      formEvent.currentTarget
        .querySelector<HTMLInputElement>(
          status === 'PLANNED'
            ? '[data-event-field="scheduledAt"]'
            : '[data-event-field="occurredAt"]',
        )
        ?.focus();
      return;
    }
    // 새 예정 일정만 제출 시점 기준으로 검사한다(현재 시각과 같은 분도 차단). 기본값은 항상 미래다.
    // 편집·즉시 기록(OCCURRED)은 과거 시각을 그대로 허용한다.
    if (!isEdit && status === 'PLANNED' && parsedTime.getTime() <= getNow().getTime()) {
      onValidationFailure?.();
      setTimeErrorKind('past');
      formEvent.currentTarget
        .querySelector<HTMLInputElement>('[data-event-field="scheduledAt"]')
        ?.focus();
      return;
    }

    setError(null);
    setTimeErrorKind(null);
    submitLockRef.current = true;
    savingRef.current = true;
    leaveAllowedRef.current = false;
    setIsSubmitting(true);
    // 요청은 방문(location)당 하나다. 방문 밖(세션 공급자 없음)이면 기존 잠금만 쓴다.
    const snapshot: EventFormSnapshot = { descriptor, note, scheduledAt, occurredAt };
    const token = session && saveKey ? session.beginRequest(saveKey, snapshot) : null;
    if (session && saveKey && !token) return;
    const endRemote = (failure?: SaveFailure) => {
      if (session && token) session.finishRequest(token, failure);
    };
    const options: EventFormSubmitOptions = {
      allowLeave: () => {
        leaveAllowedRef.current = true;
        if (session && token) session.allowLeave(token);
      },
      ...(session && token ? { isCurrent: () => session.isCurrent(token) } : {}),
    };
    void Promise.resolve()
      .then(() =>
        onSubmit(
          {
            status,
            descriptor: descriptor.trim(),
            note: note.trim(),
            ...(status === 'PLANNED'
              ? {
                  scheduledAt: toStoredTimestamp(
                    scheduledAt,
                    event?.status === 'PLANNED' ? event.scheduledAt : undefined,
                  ),
                }
              : {
                  occurredAt: toStoredTimestamp(
                    occurredAt,
                    event?.status === 'OCCURRED' ? event.occurredAt : undefined,
                  ),
                }),
          },
          options,
        ),
      )
      .then(
        () => {
          savingRef.current = false;
          endRemote();
          leaveAllowedRef.current = true;
        },
        (submitError: unknown) => {
          savingRef.current = false;
          const message = t(getCarelogMessageKey(submitError));
          endRemote({ message, snapshot });
          setError(message);
          submitLockRef.current = false;
          setIsSubmitting(false);
        },
      );
  }

  const timeLabel =
    status === 'PLANNED' ? t('eventForm.scheduledTime') : t('eventForm.occurredTime');
  const timeError =
    timeErrorKind === 'past'
      ? t('eventForm.scheduledInPast')
      : timeErrorKind === 'nonexistent'
        ? t('eventForm.timeNonexistent')
        : timeErrorKind === 'required'
          ? status === 'PLANNED'
            ? t('eventForm.scheduledRequired')
            : t('eventForm.occurredRequired')
          : undefined;

  return (
    <>
      <form
        data-event-form
        data-event-form-mode={mode}
        aria-busy={saving}
        noValidate
        onSubmit={submit}
        onFocusCapture={(focusEvent) => {
          if (focusEvent.target instanceof HTMLElement) lastFieldRef.current = focusEvent.target;
        }}
        className="bg-card rounded-card mt-4 min-w-0 p-4 sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="type-section-title text-foreground">
              {isEdit ? t('eventForm.editTitle') : t('eventForm.createTitle')}
            </h2>
            <p className="type-supporting text-text-secondary mt-1 wrap-anywhere break-keep">
              {t('eventForm.customer', { customer: customerName })}
            </p>
          </div>
          <Button
            type="button"
            variant="text-neutral"
            size="sm"
            onClick={() => {
              if (failedEdit) failedEditDrafts?.delete(failedEdit);
              onCancel();
            }}
            disabled={saving}
            data-event-form-cancel
          >
            {t('eventForm.cancel')}
          </Button>
        </div>

        {!isEdit && !isFixedCreateStatus ? (
          <fieldset className="mt-4 min-w-0">
            <legend className="type-content-title text-foreground">
              {t('eventForm.kindLabel')}
            </legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(
                [
                  ['PLANNED', t('eventForm.planned')],
                  ['OCCURRED', t('eventForm.immediateOccurred')],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={cn(
                    'rounded-control type-body flex min-h-11 cursor-pointer items-center gap-2 px-3 font-semibold',
                    'has-[:disabled]:cursor-default has-[:disabled]:opacity-50',
                    status === value
                      ? 'bg-brand-subtle text-brand-deep'
                      : 'bg-control text-foreground',
                  )}
                >
                  <input
                    type="radio"
                    name="event-kind"
                    value={value}
                    checked={status === value}
                    disabled={saving}
                    onChange={() => {
                      setStatus(value);
                      setTimeErrorKind(null);
                    }}
                    className="accent-primary size-5 shrink-0"
                  />
                  <span className="min-w-0 wrap-anywhere break-keep">{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        <div className="mt-5 grid gap-5">
          <TextField
            id="event-descriptor"
            name="descriptor"
            data-event-field="descriptor"
            label={t('eventForm.descriptor')}
            value={descriptor}
            readOnly={saving}
            onChange={(inputEvent) => {
              // 저장 중에는 입력을 받지 않는다(저장 요청과 화면 값이 어긋나지 않게).
              if (saving) return;
              const next = inputEvent.target.value;
              rememberFailedEdit({ descriptor: next });
              setDescriptor(next);
            }}
            placeholder={t('eventForm.descriptorPlaceholder')}
          />

          <TextField
            key={status}
            id={status === 'PLANNED' ? 'event-scheduled-at' : 'event-occurred-at'}
            name={status === 'PLANNED' ? 'scheduledAt' : 'occurredAt'}
            data-event-field={status === 'PLANNED' ? 'scheduledAt' : 'occurredAt'}
            type="datetime-local"
            label={timeLabel}
            value={status === 'PLANNED' ? scheduledAt : occurredAt}
            readOnly={saving}
            onChange={(inputEvent) => {
              if (saving) return;
              const next = inputEvent.target.value;
              if (status === 'PLANNED') {
                rememberFailedEdit({ scheduledAt: next });
                setScheduledAt(next);
              } else {
                rememberFailedEdit({ occurredAt: next });
                setOccurredAt(next);
              }
              if (next) setTimeErrorKind(null);
            }}
            required
            hint={
              isOccurredEdit && event?.scheduledAt
                ? t('eventForm.originalScheduledPreserved')
                : undefined
            }
            error={timeError}
          />

          <TextField
            multiline
            id="event-note"
            name="note"
            data-event-field="note"
            label={t('eventForm.note')}
            value={note}
            readOnly={saving}
            onChange={(inputEvent) => {
              if (saving) return;
              const next = inputEvent.target.value;
              rememberFailedEdit({ note: next });
              setNote(next);
            }}
            rows={3}
            placeholder={t('eventForm.notePlaceholder')}
          />
        </div>

        {displayedError ? (
          <div ref={errorRef} className="mt-4">
            <Notice tone="danger" data-event-form-error>
              {displayedError}
            </Notice>
          </div>
        ) : null}

        <div
          className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
          data-event-form-actions
        >
          <Button
            type="submit"
            className="w-full sm:w-auto"
            data-event-form-submit
            disabled={saving}
          >
            {isEdit ? t('eventForm.save') : t('eventForm.create')}
          </Button>
        </div>
      </form>
      <LeaveGuard
        shouldBlock={hasUnsavedInput}
        onLeave={onDiscard}
        restoreFocusTo={() => lastFieldRef.current}
      />
    </>
  );
}

export function toDateTimeLocalValue(timestamp: string): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp.slice(0, 16);

  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 폼 입력(로컬 벽시계)을 저장 timestamp로 바꾼다.
 * 사용자가 시각을 바꾸지 않았으면(벽시계가 원래 값과 같으면) 원래 timestamp를 그대로 둔다.
 * DST 중복 시각(예: 01:30-05:00)을 시각 변경 없이 저장해도 오프셋이 바뀌지 않게 하려는 규칙이다.
 * 바꾼 값은 `toCanonicalTimestamp`(중복 시각은 먼저 오는 순간)로 해석한다.
 */
export function toStoredTimestamp(local: string, original?: string): string {
  if (original && local === toDateTimeLocalValue(original)) return original;
  return toCanonicalTimestamp(local);
}

export function toCanonicalTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?$/.test(value)) {
    return value;
  }

  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  const pad = (number: number) => String(number).padStart(2, '0');
  const offset = `${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
  return `${value.length === 16 ? `${value}:00` : value}${offset}`;
}
