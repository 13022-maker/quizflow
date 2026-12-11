/**
 * 適性學習的防 AI 代答狀態讀寫（adaptive_student_state.ai_suspect_reasons / fast_answer_count）。
 * 判斷規則在 src/libs/aiSuspicion.ts（純函數），這裡只負責 DB。
 */
import { and, eq } from 'drizzle-orm';

import { accumulateAnswerSuspicion } from '@/libs/aiSuspicion';
import { db } from '@/libs/DB';
import { adaptiveStudentStateSchema } from '@/models/Schema';

function whereStudent(practiceId: number, studentKey: string) {
  return and(
    eq(adaptiveStudentStateSchema.practiceId, practiceId),
    eq(adaptiveStudentStateSchema.studentKey, studentKey),
  );
}

async function readState(practiceId: number, studentKey: string) {
  const [row] = await db
    .select({
      reasons: adaptiveStudentStateSchema.aiSuspectReasons,
      fastCount: adaptiveStudentStateSchema.fastAnswerCount,
    })
    .from(adaptiveStudentStateSchema)
    .where(whereStudent(practiceId, studentKey))
    .limit(1);
  return row;
}

/** 把一個作答訊號（陷阱值 / 單題秒數）累加到學生狀態；學生不存在就略過 */
export async function recordAnswerSuspicion(
  practiceId: number,
  studentKey: string,
  answer: { honeypot?: string; responseTimeSec?: number },
): Promise<void> {
  const row = await readState(practiceId, studentKey);
  if (!row) {
    return;
  }
  const next = accumulateAnswerSuspicion(row, answer);
  if (next.fastCount === row.fastCount && next.reasons.length === row.reasons.length) {
    return;
  }
  await db
    .update(adaptiveStudentStateSchema)
    .set({ aiSuspectReasons: next.reasons, fastAnswerCount: next.fastCount })
    .where(whereStudent(practiceId, studentKey));
}

/** 陷阱已觸發（自動結束作答）的學生 */
export async function isAdaptiveStudentKicked(practiceId: number, studentKey: string): Promise<boolean> {
  const row = await readState(practiceId, studentKey);
  return !!row?.reasons.includes('honeypot');
}
