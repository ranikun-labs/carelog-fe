/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { createSaveAttempt, type SaveAttempt } from '@/integrations/carelog/idempotency';
import type { EventFormDraft } from '@/state/EventCreateDraftContext';

export interface CustomerFormDraft {
  displayName: string;
  customerMemo: string;
}

/** 고객 상세의 인라인 일정 추가 폼. 열림 여부 + 입력값을 함께 들고, 회전으로 화면이 다시 마운트돼도 이어 쓰게 한다. */
export type InlineEventDraft = EventFormDraft;

export type CustomerFormDraftKey = 'create' | `edit:${string}`;

interface CustomerFormDraftContextValue {
  getDraft: (key: CustomerFormDraftKey) => CustomerFormDraft | undefined;
  setDraft: (key: CustomerFormDraftKey, draft: CustomerFormDraft) => void;
  clearDraft: (key: CustomerFormDraftKey) => void;
  /** 고객 폼 초안의 저장 시도(Idempotency-Key). 초안과 같은 수명: 재마운트로 복원돼도 같은 키, clearDraft 시 함께 폐기. */
  getFormSaveAttempt: (key: CustomerFormDraftKey) => SaveAttempt;
  getInlineEventDraft: (customerId: string) => InlineEventDraft | undefined;
  setInlineEventDraft: (customerId: string, draft: InlineEventDraft) => void;
  clearInlineEventDraft: (customerId: string) => void;
  /** 인라인 일정 초안의 저장 시도(Idempotency-Key). 초안과 같은 수명: 회전·재마운트로 복원돼도 같은 키, 초안 폐기 시 함께 폐기. */
  getInlineSaveAttempt: (customerId: string) => SaveAttempt;
  resetInlineSaveAttempt: (customerId: string) => void;
  getAssistantQuestionDraft: (contextKey: string) => string | undefined;
  setAssistantQuestionDraft: (contextKey: string, question: string) => void;
}

const CustomerFormDraftContext = createContext<CustomerFormDraftContextValue | null>(null);

export function CustomerFormDraftProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Partial<Record<CustomerFormDraftKey, CustomerFormDraft>>>(
    {},
  );

  const getDraft = useCallback((key: CustomerFormDraftKey) => drafts[key], [drafts]);

  const setDraft = useCallback((key: CustomerFormDraftKey, draft: CustomerFormDraft) => {
    setDrafts((current) => ({ ...current, [key]: draft }));
  }, []);

  // 메모리 전용. 렌더와 무관한 값이라 state 갱신 없이 같은 Map을 쓴다.
  const [formSaveAttempts] = useState(() => new Map<CustomerFormDraftKey, SaveAttempt>());

  const getFormSaveAttempt = useCallback(
    (key: CustomerFormDraftKey) => {
      let attempt = formSaveAttempts.get(key);
      if (attempt === undefined) {
        attempt = createSaveAttempt();
        formSaveAttempts.set(key, attempt);
      }
      return attempt;
    },
    [formSaveAttempts],
  );

  const clearDraft = useCallback(
    (key: CustomerFormDraftKey) => {
      formSaveAttempts.delete(key);
      setDrafts((current) => {
        if (!current[key]) return current;
        const nextDrafts = { ...current };
        delete nextDrafts[key];
        return nextDrafts;
      });
    },
    [formSaveAttempts],
  );

  const [eventDrafts, setEventDrafts] = useState<Record<string, InlineEventDraft>>({});

  const getInlineEventDraft = useCallback(
    (customerId: string) => eventDrafts[customerId],
    [eventDrafts],
  );

  const setInlineEventDraft = useCallback((customerId: string, draft: InlineEventDraft) => {
    setEventDrafts((current) => {
      const previous = current[customerId];
      if (previous && JSON.stringify(previous) === JSON.stringify(draft)) return current;
      return { ...current, [customerId]: draft };
    });
  }, []);

  // 메모리 전용. 렌더와 무관한 값이라 state 갱신 없이 같은 Map을 쓴다.
  const [inlineSaveAttempts] = useState(() => new Map<string, SaveAttempt>());

  const getInlineSaveAttempt = useCallback(
    (customerId: string) => {
      let attempt = inlineSaveAttempts.get(customerId);
      if (attempt === undefined) {
        attempt = createSaveAttempt();
        inlineSaveAttempts.set(customerId, attempt);
      }
      return attempt;
    },
    [inlineSaveAttempts],
  );

  const resetInlineSaveAttempt = useCallback(
    (customerId: string) => {
      inlineSaveAttempts.delete(customerId);
    },
    [inlineSaveAttempts],
  );

  const clearInlineEventDraft = useCallback(
    (customerId: string) => {
      inlineSaveAttempts.delete(customerId);
      setEventDrafts((current) => {
        if (!current[customerId]) return current;
        const next = { ...current };
        delete next[customerId];
        return next;
      });
    },
    [inlineSaveAttempts],
  );

  // 도우미 질문 입력: 1단↔2단 회전으로 화면이 다시 마운트돼도 입력 중이던 질문을 이어 쓰게 한다(메모리 보존만, 저장·전송과 무관).
  const [assistantQuestions, setAssistantQuestions] = useState<Record<string, string>>({});

  const getAssistantQuestionDraft = useCallback(
    (contextKey: string) => assistantQuestions[contextKey],
    [assistantQuestions],
  );

  const setAssistantQuestionDraft = useCallback((contextKey: string, question: string) => {
    setAssistantQuestions((current) =>
      current[contextKey] === question ? current : { ...current, [contextKey]: question },
    );
  }, []);

  const value = useMemo<CustomerFormDraftContextValue>(
    () => ({
      getDraft,
      setDraft,
      clearDraft,
      getFormSaveAttempt,
      getInlineEventDraft,
      setInlineEventDraft,
      clearInlineEventDraft,
      getInlineSaveAttempt,
      resetInlineSaveAttempt,
      getAssistantQuestionDraft,
      setAssistantQuestionDraft,
    }),
    [
      clearDraft,
      clearInlineEventDraft,
      getAssistantQuestionDraft,
      getDraft,
      getFormSaveAttempt,
      getInlineEventDraft,
      getInlineSaveAttempt,
      resetInlineSaveAttempt,
      setAssistantQuestionDraft,
      setDraft,
      setInlineEventDraft,
    ],
  );

  return (
    <CustomerFormDraftContext.Provider value={value}>{children}</CustomerFormDraftContext.Provider>
  );
}

export function useOptionalCustomerFormDraft(): CustomerFormDraftContextValue | null {
  return useContext(CustomerFormDraftContext);
}
