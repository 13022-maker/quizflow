'use server';

import { auth } from '@clerk/nextjs/server';
import { and, count, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';

import type { GradeResult } from '@/lib/ai/gradeShortAnswer';
import { gradeShortAnswer } from '@/lib/ai/gradeShortAnswer';
import { answerMatchesAliases, gradeClozeAnswers } from '@/lib/cloze';
import { getMultiBlankCount, joinBlankAnswers, numberBlanks } from '@/lib/fillBlank';
import { applyAiPenalty, detectAiSuspicion } from '@/libs/aiSuspicion';
import { db } from '@/libs/DB';
import { isUserProOrAbove } from '@/libs/Plan';
import type { AnswerKeyEntry } from '@/libs/quizRedaction';
import { answerKeyFor } from '@/libs/quizRedaction';
import type { SubmitInput } from '@/libs/submitValidation';
import { parseSubmitInput } from '@/libs/submitValidation';
import { answerSchema, questionSchema, quizSchema, responseSchema } from '@/models/Schema';

export type { SubmitInput };

export type SubmitResult = {
  responseId: number;
  score: number;
  totalPoints: number;
  details: {
    questionId: number;
    isCorrect: boolean | null; // null = 簡答題待批改（AI 批改失敗 / Free 帳號）
    points: number; // 該題滿分
    awardedPoints: number; // 該題實得分（簡答題可為部分分，其他題型為 0 或滿分）
    aiReason?: string; // 簡答題 AI 評語（只在有評時填）
  }[];
  // 交卷後的正解與詳解：只有老師開「顯示解答」才回傳。
  // 作答頁在考試模式／不顯示解答時不會送答案到瀏覽器（src/libs/quizRedaction.ts），交卷後靠這裡補回
  answerKey?: AnswerKeyEntry[];
};

/** 查詢某個 email 在指定測驗的已作答次數 */
export async function checkAttemptCount(quizId: number, email: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(responseSchema)
    .where(and(eq(responseSchema.quizId, quizId), eq(responseSchema.studentEmail, email)));
  return row?.value ?? 0;
}

export async function submitQuizResponse(data: SubmitInput): Promise<SubmitResult | { error: string }> {
  try {
    return await submitQuizResponseInner(data);
  } catch (err) {
    // 非預期錯誤（DB 連線、constraint 等）：production 上 Server Action throw 會被遮罩成
    // "An error occurred in the Server Components render"，Vercel log 也只剩 digest。
    // 這裡留結構化 log 方便下次定位（只記 quizId 與錯誤資訊，不記學生姓名/email/作答內容），
    // 並回傳友善錯誤讓學生可以重送。
    const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
    console.error('[quiz-submit] submitQuizResponse 非預期錯誤', JSON.stringify({
      route: 'action:submitQuizResponse',
      quizId: typeof data?.quizId === 'number' ? data.quizId : null,
      errorName: e?.name ?? null,
      errorMessage: e?.message ?? String(err),
      errorCode: e?.code ?? e?.cause?.code ?? null,
      causeMessage: e?.cause?.message ?? null,
    }));
    return { error: '提交失敗，請稍候再按一次送出（作答內容仍保留在畫面上）' };
  }
}

async function submitQuizResponseInner(data: SubmitInput): Promise<SubmitResult | { error: string }> {
  // 驗證失敗回傳結構化錯誤（不 throw）：production 上 Server Action throw 的
  // 訊息會被 Next.js 遮罩，學生看不到真正原因，且 server 會留下 error log
  const parsed = parseSubmitInput(data);
  if (!parsed.ok) {
    return { error: parsed.error };
  }

  const { quizId, studentName, studentEmail, answers, leaveCount, durationSec, honeypot, attemptToken } = parsed.data;

  // 取得測驗設定（驗證測驗狀態、截止時間、作答次數 + 拿 ownerId 判斷 AI 評分權限）
  const [quiz] = await db
    .select({
      status: quizSchema.status,
      expiresAt: quizSchema.expiresAt,
      allowedAttempts: quizSchema.allowedAttempts,
      ownerId: quizSchema.ownerId,
      showAnswers: quizSchema.showAnswers,
    })
    .from(quizSchema)
    .where(eq(quizSchema.id, quizId))
    .limit(1);

  if (!quiz) {
    return { error: '找不到此測驗，請確認連結是否正確' };
  }

  if (quiz.status !== 'published') {
    return { error: '此測驗尚未開放或已關閉，無法提交答案' };
  }

  if (quiz.expiresAt && new Date(quiz.expiresAt) < new Date()) {
    return { error: '此測驗已超過截止時間，無法提交答案' };
  }

  // 取得所有題目的正確答案與配分
  const questions = await db
    .select()
    .from(questionSchema)
    .where(eq(questionSchema.quizId, quizId));

  if (questions.length === 0) {
    return { error: '找不到題目，請重新整理頁面後再試一次' };
  }

  // 冪等檢查：同一個 attemptToken 重送時直接回傳既有成績，不重跑 AI 批改也不寫出重複紀錄
  const loadExistingByToken = async (): Promise<SubmitResult | null> => {
    if (!attemptToken) {
      return null;
    }
    const [existing] = await db
      .select()
      .from(responseSchema)
      .where(and(eq(responseSchema.quizId, quizId), eq(responseSchema.attemptToken, attemptToken)))
      .limit(1);
    if (!existing) {
      return null;
    }
    const existingAnswers = await db
      .select()
      .from(answerSchema)
      .where(eq(answerSchema.responseId, existing.id));
    const answerByQId = new Map(existingAnswers.map(a => [a.questionId, a]));
    const restoredDetails: SubmitResult['details'] = questions.map((q) => {
      const a = answerByQId.get(q.id);
      const isCorrect = a ? a.isCorrect : false;
      const meta = a?.gradingMeta;
      const awardedPoints = meta
        ? meta.aiScore
        : (isCorrect ? q.points : 0);
      return {
        questionId: q.id,
        isCorrect,
        points: q.points,
        awardedPoints,
        ...(meta?.reason ? { aiReason: meta.reason } : {}),
      };
    });
    return {
      responseId: existing.id,
      score: existing.score ?? 0,
      totalPoints: existing.totalPoints ?? 0,
      details: restoredDetails,
      ...(quiz.showAnswers && { answerKey: questions.map(answerKeyFor) }),
    };
  };

  const existingResult = await loadExistingByToken();
  if (existingResult) {
    return existingResult;
  }

  // Server-side 驗證：有 email 且測驗限制作答次數時才檢查
  if (quiz.allowedAttempts && studentEmail) {
    const attemptCount = await checkAttemptCount(quizId, studentEmail);
    if (attemptCount >= quiz.allowedAttempts) {
      return { error: '您已達到作答上限，無法再次提交。' };
    }
  }

  // 簡答題 AI 評分：擁有者 Pro 才啟用（學生作答端沒登入，用 quiz.ownerId 查方案）
  const ownerIsPro = quiz?.ownerId ? await isUserProOrAbove(quiz.ownerId) : false;

  // 並行對所有簡答題呼叫 AI 評分（5 題 × 5 秒 序列 = 25 秒；並行 = 5 秒）
  // gradingResults: questionId → GradeResult (成功) / null (Free 不批 或 AI 呼叫炸鍋待批改)
  const gradingResults = new Map<number, GradeResult | null>();
  // 填空題別名精準命中：correctAnswers 是可接受答案清單（中文／英文／縮寫），
  // 正規化後任一命中直接滿分、不叫 AI（學生填英文別名不再被判錯）。
  // 只套用單格填空／簡答；多格填空維持 AI 批改（別名與逐格答案無法對應）。
  // Free 帳號維持現狀（簡答不計分），不因精準比對改變方案閘門。
  const exactAliasMatches = new Set<number>();
  if (ownerIsPro) {
    for (const q of questions) {
      if (q.type !== 'short_answer' || getMultiBlankCount(q) > 0) {
        continue;
      }
      const aliases = q.correctAnswers ?? [];
      const studentAnswer = answers[q.id.toString()];
      if (aliases.length > 0 && typeof studentAnswer === 'string'
        && answerMatchesAliases(studentAnswer, aliases)) {
        exactAliasMatches.add(q.id);
      }
    }
  }
  if (ownerIsPro) {
    const shortAnswerQuestions = questions.filter(
      q => q.type === 'short_answer' && !exactAliasMatches.has(q.id),
    );
    const settled = await Promise.allSettled(
      shortAnswerQuestions.map(async (q) => {
        const studentAnswer = answers[q.id.toString()];
        // 多格填空題前端已合併成字串；保險起見，若收到 string[]（每格一筆）也在這裡合併
        const studentText = typeof studentAnswer === 'string'
          ? studentAnswer
          : Array.isArray(studentAnswer) ? joinBlankAnswers(studentAnswer) : '';
        const grade = await gradeShortAnswer({
          // 多格填空題：題幹空格標上 (1)(2)，對應學生答案「(1) 甲；(2) 乙」的編號
          questionBody: getMultiBlankCount(q) > 0 ? numberBlanks(q.body) : q.body,
          // 老師沒填 referenceAnswer 時，用 correctAnswers（別名清單）當 AI 評分依據，
          // 避免 AI 不知道英文別名也算對；多個別名明說任一即可
          referenceAnswer: q.referenceAnswer
            ?? (q.correctAnswers && q.correctAnswers.length > 1
              ? `以下任一寫法都算對：${q.correctAnswers.join(' / ')}`
              : q.correctAnswers?.[0] ?? null),
          studentAnswer: studentText,
          maxPoints: q.points,
        });
        return { id: q.id, grade };
      }),
    );
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        gradingResults.set(result.value.id, result.value.grade);
      }
      // rejected 的不放進 map，下方迴圈會 fallback 成「待批改」
    }
  }

  // 批改 + 計分
  let score = 0;
  let totalPoints = 0;
  const details: SubmitResult['details'] = [];
  // 記錄每題 gradingMeta（給後續寫入 answerSchema 用）
  const gradingMetaByQuestion = new Map<number, NonNullable<typeof answerSchema.$inferInsert.gradingMeta>>();

  for (const question of questions) {
    const studentAnswer = answers[question.id.toString()];
    const isShortAnswer = question.type === 'short_answer';

    let isCorrect: boolean | null = null;
    let awardedPoints = 0;
    let aiReason: string | undefined;

    if (isShortAnswer) {
      // Pro：simple answer 滿分加進 totalPoints
      // Free：保持現狀（不批不計分，連分母也不加）
      if (ownerIsPro) {
        totalPoints += question.points;
        const grade = gradingResults.get(question.id);
        if (exactAliasMatches.has(question.id)) {
          isCorrect = true;
          awardedPoints = question.points;
          aiReason = '與可接受答案相符（精準比對）';
        } else if (grade) {
          isCorrect = grade.isCorrect;
          awardedPoints = grade.score;
          aiReason = grade.reason;
          gradingMetaByQuestion.set(question.id, {
            reason: grade.reason,
            confidence: grade.confidence,
            aiScore: grade.score,
            gradedBy: 'ai',
            gradedAt: new Date().toISOString(),
          });
        } else {
          // AI 批改失敗 → 標 isCorrect=null（待批改），不計分等老師複核
          isCorrect = null;
          aiReason = 'AI 批改失敗，待老師複核';
          gradingMetaByQuestion.set(question.id, {
            reason: aiReason,
            confidence: 0,
            aiScore: 0,
            gradedBy: 'ai',
            gradedAt: new Date().toISOString(),
          });
        }
      }
    } else if (question.type === 'cloze') {
      // 克漏字題：逐格精準比對，部分分 = 配分 × 答對比例，全對才 isCorrect=true
      // 用過提示的空格（合成 key，不是真實 question id，見 QuizTaker.tsx handleSubmit）該格封頂半分
      const studentBlanks = Array.isArray(studentAnswer) ? studentAnswer : [];
      const hintKey = answers[`${question.id}__hints`];
      const hintedIndices = Array.isArray(hintKey)
        ? hintKey.map(s => Number(s)).filter(n => !Number.isNaN(n))
        : [];
      const grade = gradeClozeAnswers(question.correctAnswers ?? [], studentBlanks, hintedIndices);
      totalPoints += question.points;
      if (grade.totalBlanks > 0) {
        isCorrect = grade.isCorrect;
        awardedPoints = Math.round(question.points * grade.awardedRatio);
      }
    } else if (question.correctAnswers && studentAnswer !== undefined) {
      // 既有題型批改邏輯
      const correct = question.correctAnswers;
      if (question.type === 'single_choice' || question.type === 'true_false' || question.type === 'listening') {
        isCorrect = correct.includes(studentAnswer as string);
      } else if (question.type === 'multiple_choice') {
        const given = Array.isArray(studentAnswer) ? [...studentAnswer].sort() : [];
        const expected = [...correct].sort();
        isCorrect = JSON.stringify(given) === JSON.stringify(expected);
      } else if (question.type === 'ranking') {
        const given = Array.isArray(studentAnswer) ? studentAnswer : [];
        isCorrect = JSON.stringify(given) === JSON.stringify(correct);
      }
      totalPoints += question.points;
      if (isCorrect === true) {
        awardedPoints = question.points;
      }
    } else if (!isShortAnswer) {
      // 沒設正解或學生沒作答的非簡答題：算進分母但 0 分
      totalPoints += question.points;
    }

    score += awardedPoints;
    details.push({
      questionId: question.id,
      isCorrect,
      points: question.points,
      awardedPoints,
      ...(aiReason ? { aiReason } : {}),
    });
  }

  // 防 AI 代答：中了陷阱以 0 分計算（速度太快只標記不扣分，見 src/libs/aiSuspicion.ts）
  const aiSuspectReasons = detectAiSuspicion({ honeypot, durationSec, questionCount: questions.length });
  const finalScore = applyAiPenalty(score, aiSuspectReasons);

  // 以 transaction 原子寫入 response + answer，避免 answer 寫入失敗留下空的 response
  let inserted: typeof responseSchema.$inferSelect | undefined;
  try {
    inserted = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(responseSchema)
        .values({
          quizId,
          studentName: studentName || null,
          studentEmail: studentEmail || null,
          score: finalScore,
          totalPoints,
          leaveCount: leaveCount ?? 0,
          durationSec: durationSec ?? null,
          aiSuspectReasons,
          attemptToken: attemptToken ?? null,
        })
        .returning();

      if (!row) {
        return undefined;
      }

      // 寫入每題的 answer（簡答題附 gradingMeta，其他題型 gradingMeta=null）
      const answerRows = questions
        .filter(q => answers[q.id.toString()] !== undefined)
        .map((q) => {
          const detail = details.find(d => d.questionId === q.id)!;
          return {
            responseId: row.id,
            questionId: q.id,
            answer: answers[q.id.toString()] as string | string[],
            isCorrect: detail.isCorrect,
            gradingMeta: gradingMetaByQuestion.get(q.id) ?? null,
          };
        });

      if (answerRows.length > 0) {
        await tx.insert(answerSchema).values(answerRows);
      }

      return row;
    });
  } catch (txErr) {
    // 並行重複送出撞到 (quiz_id, attempt_token) 唯一索引時，直接回傳既有紀錄
    const errCode = (txErr as { code?: string; cause?: { code?: string } })?.code
      ?? (txErr as { cause?: { code?: string } })?.cause?.code;
    if (attemptToken && errCode === '23505') {
      const raced = await loadExistingByToken();
      if (raced) {
        return raced;
      }
    }
    throw txErr;
  }

  if (!inserted) {
    return { error: '儲存失敗，請再試一次' };
  }

  return {
    responseId: inserted.id,
    score: finalScore,
    totalPoints,
    details,
    ...(quiz.showAnswers && { answerKey: questions.map(answerKeyFor) }),
  };
}

// ─── Phase C：老師複核簡答題 ────────────────────────────────────────────

/**
 * 計算單一 answer 的實得分（給重算 response.score 用，
 * 老師手動批改任一簡答題時會觸發整份 response 重算）
 *
 * 規則：
 * - 非簡答題：isCorrect=true 給滿分，其餘 0
 * - 簡答題：
 *   - gradedBy='teacher' → isCorrect=true 給滿分，false 給 0（老師二元判定）
 *   - gradedBy='ai' / 沒 gradingMeta → 用 aiScore（允許部分分）
 *
 * ⚠️ 已知缺口（cloze 題，非這次重算機制本身造成，是既有限制）：
 * 這裡對「非簡答題」是純二元判斷（isCorrect ? 滿分 : 0），但 cloze 題在
 * submitQuizResponse 當下是用 gradeClozeAnswers 算比例分（見該函式），
 * 部分答對、或答對但用過提示（半分封頂）算出來的分數都不是滿分也不是 0。
 * 一旦這個函式被觸發重算（老師改判任一簡答題的對錯），cloze 題的實得分
 * 會被這裡的二元邏輯覆寫掉，提示折扣或部分分都會消失（部分對變 0、
 * 全對但用過提示變滿分）。因為 hintedIndices 目前完全沒有持久化到
 * DB（只在送出當下算完就丟），這裡拿不到資料重算，就算想修也修不了，
 * 只能先记录下來。要真的修，最小改法是把 hintedIndices 也存進
 * answer.gradingMeta（nullable jsonb，不用改 migration）。
 */
function computeAwardedPoints(input: {
  isCorrect: boolean | null;
  gradingMeta: typeof answerSchema.$inferSelect.gradingMeta;
  questionType: string;
  questionPoints: number;
}): number {
  if (input.questionType === 'short_answer') {
    if (input.gradingMeta?.gradedBy === 'teacher') {
      return input.isCorrect === true ? input.questionPoints : 0;
    }
    return input.gradingMeta?.aiScore ?? 0;
  }
  return input.isCorrect === true ? input.questionPoints : 0;
}

/**
 * 老師複核簡答題：覆寫 AI 判定為 ✓（全分）或 ✗（0 分），自動重算 response.score
 *
 * Phase C MVP：採二元判定（全分 / 0 分），部分分留給 AI；老師若想給部分分，
 * 未來再加「自訂分數」UI。
 */
export async function gradeShortAnswerByTeacher(input: {
  answerId: number;
  isCorrect: boolean;
}): Promise<{ newScore: number; newTotalPoints: number; quizId: number }> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('未登入');
  }

  // 1. 找答案 + 對應 question + 驗 quiz 擁有權
  const [row] = await db
    .select({
      answer: {
        id: answerSchema.id,
        responseId: answerSchema.responseId,
        gradingMeta: answerSchema.gradingMeta,
      },
      question: {
        id: questionSchema.id,
        type: questionSchema.type,
        points: questionSchema.points,
        quizId: questionSchema.quizId,
      },
      quiz: {
        ownerId: quizSchema.ownerId,
      },
    })
    .from(answerSchema)
    .innerJoin(questionSchema, eq(answerSchema.questionId, questionSchema.id))
    .innerJoin(quizSchema, eq(questionSchema.quizId, quizSchema.id))
    .where(eq(answerSchema.id, input.answerId))
    .limit(1);

  if (!row) {
    throw new Error('找不到答案');
  }
  if (row.question.type !== 'short_answer') {
    throw new Error('僅簡答題可手動複核');
  }
  if (row.quiz.ownerId !== userId) {
    throw new Error('無權限複核此測驗');
  }

  // 2. 更新 answer：isCorrect + gradingMeta（保留 AI 原始 reason / confidence，標 gradedBy=teacher）
  const newGradingMeta = {
    reason: row.answer.gradingMeta?.reason ?? '',
    confidence: row.answer.gradingMeta?.confidence ?? 0,
    aiScore: input.isCorrect ? row.question.points : 0,
    gradedBy: 'teacher' as const,
    gradedAt: new Date().toISOString(),
  };

  await db
    .update(answerSchema)
    .set({
      isCorrect: input.isCorrect,
      gradingMeta: newGradingMeta,
    })
    .where(eq(answerSchema.id, input.answerId));

  // 3. 重算 response.score：拉該 response 所有 answer + question 資料
  const allAnswers = await db
    .select({
      isCorrect: answerSchema.isCorrect,
      gradingMeta: answerSchema.gradingMeta,
      qType: questionSchema.type,
      qPoints: questionSchema.points,
    })
    .from(answerSchema)
    .innerJoin(questionSchema, eq(answerSchema.questionId, questionSchema.id))
    .where(eq(answerSchema.responseId, row.answer.responseId));

  let newScore = 0;
  for (const a of allAnswers) {
    newScore += computeAwardedPoints({
      isCorrect: a.isCorrect,
      gradingMeta: a.gradingMeta,
      questionType: a.qType,
      questionPoints: a.qPoints,
    });
  }

  // 防 AI 代答：中了陷阱的作答不論怎麼複核都維持 0 分
  const [responseRow] = await db
    .select({ aiSuspectReasons: responseSchema.aiSuspectReasons })
    .from(responseSchema)
    .where(eq(responseSchema.id, row.answer.responseId))
    .limit(1);
  newScore = applyAiPenalty(newScore, responseRow?.aiSuspectReasons ?? []);

  // 4. UPDATE response.score（totalPoints 不變：簡答題滿分在 submit 已加進去）
  const [updated] = await db
    .update(responseSchema)
    .set({ score: newScore })
    .where(eq(responseSchema.id, row.answer.responseId))
    .returning();

  // 5. revalidate 老師成績頁
  revalidatePath(`/dashboard/quizzes/${row.question.quizId}/results`);

  return {
    newScore: updated?.score ?? 0,
    newTotalPoints: updated?.totalPoints ?? 0,
    quizId: row.question.quizId,
  };
}
