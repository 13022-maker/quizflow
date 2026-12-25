/**
 * 出題避重脈絡：查測驗現有題幹給 AI 出題 prompt 與生成後去重用。
 *
 * 安全邊界：quizId 由 client 傳入，必須驗證測驗屬於登入老師本人
 * 才回傳題幹；不存在／不是自己的／查不到一律回空陣列（fail-open，
 * 避重失敗不該擋住出題本身）。上限 50 題（最近的題目優先）控制 token。
 */
import { and, desc, eq } from 'drizzle-orm';

import { EXISTING_STEMS_PROMPT_LIMIT } from '@/lib/quiz/questionDedup';
import { db } from '@/libs/DB';
import { questionSchema, quizSchema } from '@/models/Schema';

export async function fetchExistingQuestionStems(
  quizId: unknown,
  userId: string,
): Promise<string[]> {
  const id = typeof quizId === 'string' ? Number.parseInt(quizId, 10) : Number(quizId);
  if (!Number.isInteger(id) || id <= 0) {
    return [];
  }
  try {
    const [quiz] = await db
      .select({ id: quizSchema.id })
      .from(quizSchema)
      .where(and(eq(quizSchema.id, id), eq(quizSchema.ownerId, userId)))
      .limit(1);
    if (!quiz) {
      return [];
    }
    const rows = await db
      .select({ body: questionSchema.body })
      .from(questionSchema)
      .where(eq(questionSchema.quizId, id))
      .orderBy(desc(questionSchema.position))
      .limit(EXISTING_STEMS_PROMPT_LIMIT);
    return rows.map(r => r.body).filter(Boolean).reverse();
  } catch (err) {
    console.warn('[existingQuestionStems] 查現有題幹失敗，本次出題不避重：', err instanceof Error ? err.message : err);
    return [];
  }
}
