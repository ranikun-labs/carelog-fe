import { useState } from 'react';
import { createSaveAttempt, type SaveAttempt } from '@/integrations/carelog/idempotency';

/**
 * 생성 폼 인스턴스가 소유하는 저장 시도(Idempotency-Key 보관). 메모리 전용.
 * 폼이 언마운트되면 함께 사라지므로 새 폼은 항상 새 시도로 시작한다.
 */
export function useSaveAttempt(): SaveAttempt {
  const [attempt] = useState(createSaveAttempt);
  return attempt;
}
