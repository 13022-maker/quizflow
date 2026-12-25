'use server';

import { auth } from '@clerk/nextjs/server';
import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import {
  countValidationReasons,
  formatInvalidQuestionsSummary,
  getPublishBlockers,
} from '@/lib/quiz/questionValidation';
import { ensureUniqueSlug, generateSlug } from '@/lib/slug';
import { db } from '@/libs/DB';
import { insertDuplicatedQuiz, loadSourceQuiz } from '@/libs/fork-dao';
import { getDailyQuizQuota } from '@/libs/quizQuota-dao';
import { recordStreakActivity } from '@/libs/streak';
import { questionSchema, quizSchema } from '@/models/Schema';

/**
 * 發布閘門：切到 published 前逐題驗證 DB 現有題目。
 * 有不合格題（正解空白／對不上選項／詳解矛盾等）就回傳錯誤訊息擋下，
 * 避免錯誤答案鍵上線害學生被扣分。可以發布時回傳 null。
 */
async function getPublishGateError(quizId: number): Promise<string | null> {
  const questions = await db
    .select({
      type: questionSchema.type,
      body: questionSchema.body,
      options: questionSchema.options,
      correctAnswers: questionSchema.correctAnswers,
      explanation: questionSchema.explanation,
      referenceAnswer: questionSchema.referenceAnswer,
    })
    .from(questionSchema)
    .where(eq(questionSchema.quizId, quizId))
    .orderBy(questionSchema.position);

  const blockers = getPublishBlockers(questions);
  if (blockers.length === 0) {
    return null;
  }
  // 只記原因代碼與數量，不記題目內容
  console.warn(JSON.stringify({
    event: 'quiz_publish_blocked',
    invalidCount: blockers.length,
    reasonCounts: countValidationReasons(blockers),
  }));
  return `無法發布：有題目未通過檢查，請先修正。${formatInvalidQuestionsSummary(blockers)}`;
}

// 生成 6 碼大寫英數房間碼（A-Z, 0-9）
function generateRoomCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// 生成不重複的房間碼（最多重試 5 次）
async function generateUniqueRoomCode(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateRoomCode();
    const [existing] = await db
      .select({ id: quizSchema.id })
      .from(quizSchema)
      .where(eq(quizSchema.roomCode, code))
      .limit(1);
    if (!existing) {
      return code;
    }
  }
  // 極低機率碰撞 5 次，回退到 nanoid
  return generateRoomCode() + generateRoomCode().slice(0, 1);
}

const CreateQuizSchema = z.object({
  title: z.string().min(1, '請輸入測驗標題').max(200),
  description: z.string().max(500).optional(),
  quizMode: z.enum(['standard', 'vocab']).optional(),
  // 從市集 CTA 帶過來的 AI 命題主題；不存進 DB,只在 redirect 時夾帶到 edit 頁
  prefill: z.string().max(300).optional(),
});

export type CreateQuizInput = z.infer<typeof CreateQuizSchema>;

export async function createQuiz(data: CreateQuizInput) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  const parsed = CreateQuizSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.errors[0]?.message ?? '資料格式錯誤' };
  }

  // 每日建立上限：試用結束後的 Free 每天最多 5 份（VIP / Pro / 試用中不限），超過由前端導向定價頁
  const dailyQuota = await getDailyQuizQuota(userId);
  if (dailyQuota.exceeded) {
    return { error: 'QUOTA_EXCEEDED' };
  }

  const roomCode = await generateUniqueRoomCode();
  // 回傳新建測驗完整列以取得 id，用於 redirect 直接進入編輯頁
  const [inserted] = await db
    .insert(quizSchema)
    .values({
      ownerId: userId,
      title: parsed.data.title,
      description: parsed.data.description,
      accessCode: nanoid(8), // 8 碼隨機英數字，作為學生作答連結
      roomCode, // 6 碼大寫英數房間碼
      quizMode: parsed.data.quizMode ?? 'standard',
    })
    .returning();

  if (!inserted) {
    throw new Error('建立測驗失敗');
  }

  // 紀錄老師當日活動（streak）；失敗不阻擋測驗建立
  if (userId) {
    try {
      await recordStreakActivity(userId);
    } catch (err) {
      console.error('[Streak] createQuiz 記錄失敗', err);
    }
  }

  // 建完直接進編輯頁；ai=1 觸發 AI 出題對話框、just_created=1 顯示審題引導 banner
  // prefill 來自市集 CTA(可選),encodeURIComponent 處理特殊字元;edit 頁傳給 AIQuizModal defaultTopic
  const prefillParam = parsed.data.prefill
    ? `&prefill=${encodeURIComponent(parsed.data.prefill)}`
    : '';
  redirect(`/dashboard/quizzes/${inserted.id}/edit?ai=1&just_created=1${prefillParam}`);
}

/**
 * 複製自己的測驗給其他班級/場次使用。
 * 新測驗：新房間碼/學生連結、標題加「（複製）」、狀態草稿，不帶舊的作答紀錄。
 * 只能複製自己 ownerId 底下的測驗；找不到或不是自己的一律回「找不到此測驗」（不洩漏是否存在）。
 */
export async function duplicateQuiz(quizId: number) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  const source = await loadSourceQuiz(quizId);
  if (!source || source.ownerId !== userId) {
    return { error: '找不到此測驗' };
  }

  const roomCode = await generateUniqueRoomCode();
  const { newQuizId } = await insertDuplicatedQuiz({
    source,
    codes: { accessCode: nanoid(8), roomCode },
  });

  revalidatePath('/dashboard/quizzes');
  redirect(`/dashboard/quizzes/${newQuizId}/edit`);
}

export async function updateQuiz(
  id: number,
  data: { title: string; description?: string; status: 'draft' | 'published' | 'closed' },
): Promise<{ error: string } | undefined> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  // 發布閘門：只有「切換到 published」時檢查；已發布測驗改標題不擋
  if (data.status === 'published') {
    const [current] = await db
      .select({ status: quizSchema.status })
      .from(quizSchema)
      .where(and(eq(quizSchema.id, id), eq(quizSchema.ownerId, userId)))
      .limit(1);
    if (current && current.status !== 'published') {
      const gateError = await getPublishGateError(id);
      if (gateError) {
        return { error: gateError };
      }
    }
  }

  await db
    .update(quizSchema)
    .set({ title: data.title, description: data.description, status: data.status })
    .where(and(eq(quizSchema.id, id), eq(quizSchema.ownerId, userId)));

  revalidatePath(`/dashboard/quizzes/${id}/edit`);
  revalidatePath('/dashboard/quizzes');
  return undefined;
}

// 更新測驗的防作弊與顯示設定
export async function updateQuizSettings(
  id: number,
  data: {
    shuffleQuestions?: boolean;
    shuffleOptions?: boolean;
    allowedAttempts?: number | null;
    showAnswers?: boolean;
    timeLimitSeconds?: number | null;
    preventLeave?: boolean;
    expiresAt?: Date | null;
  },
) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  await db
    .update(quizSchema)
    .set(data)
    .where(and(eq(quizSchema.id, id), eq(quizSchema.ownerId, userId)));

  revalidatePath(`/dashboard/quizzes/${id}/edit`);
}

export async function deleteQuiz(id: number) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  await db
    .delete(quizSchema)
    .where(and(eq(quizSchema.id, id), eq(quizSchema.ownerId, userId)));

  revalidatePath('/dashboard/quizzes');
}

// ---------- 社群化 Phase 1 commit 2:visibility 切換 ----------

const VisibilitySchema = z.object({
  quizId: z.number(),
  visibility: z.enum(['private', 'unlisted', 'public']),
});

/**
 * 切換 quiz visibility(private / unlisted / public)
 *
 * 行為(Phase 1 commit 2 設計決定):
 * - 切到 unlisted 或 public:slug 若空則自動產 + publishedAt 若空則設 now
 * - 切回 private:slug 跟 publishedAt 保留(避免 break 既有分享連結 → 已分享出去的 URL 不會 404)
 * - Phase 3:isMarketplace 已 DROP COLUMN,不再寫入此欄位
 */
export async function setQuizVisibility(input: {
  quizId: number;
  visibility: 'private' | 'unlisted' | 'public';
}) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('未登入');
  }

  const parsed = VisibilitySchema.safeParse(input);
  if (!parsed.success) {
    return { error: '參數錯誤' as const };
  }

  const { quizId, visibility } = parsed.data;

  // 確認 ownership 並拿目前 slug / publishedAt(避免 race condition 重複產 slug)
  const [quiz] = await db
    .select({
      id: quizSchema.id,
      slug: quizSchema.slug,
      publishedAt: quizSchema.publishedAt,
    })
    .from(quizSchema)
    .where(and(eq(quizSchema.id, quizId), eq(quizSchema.ownerId, userId)))
    .limit(1);

  if (!quiz) {
    return { error: '找不到測驗或無權限' as const };
  }

  const updates: {
    visibility: 'private' | 'unlisted' | 'public';
    slug?: string;
    publishedAt?: Date;
  } = {
    visibility,
  };

  // 切到 unlisted/public 且 slug 還沒產 → 自動產(nanoid 8 碼,collision retry 5 次)
  if ((visibility === 'unlisted' || visibility === 'public') && !quiz.slug) {
    updates.slug = await ensureUniqueSlug(generateSlug(), quizId);
  }

  // 第一次「發佈」(publishedAt 還沒設)→ 記錄首次發佈時間
  if ((visibility === 'unlisted' || visibility === 'public') && !quiz.publishedAt) {
    updates.publishedAt = new Date();
  }

  await db.update(quizSchema).set(updates).where(eq(quizSchema.id, quizId));

  revalidatePath('/marketplace');
  revalidatePath(`/dashboard/quizzes/${quizId}/edit`);
  return {
    success: true as const,
    slug: updates.slug ?? quiz.slug ?? null,
  };
}

// 切換 quiz 發佈狀態（draft / published / closed）— 給 ShareModal 直接快速切換用
export async function setQuizStatus(input: {
  quizId: number;
  status: 'draft' | 'published' | 'closed';
}) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('未登入');
  }

  // 先驗 ownership，避免 update 0 row 沒回饋
  const [own] = await db
    .select({ id: quizSchema.id, status: quizSchema.status })
    .from(quizSchema)
    .where(and(eq(quizSchema.id, input.quizId), eq(quizSchema.ownerId, userId)))
    .limit(1);

  if (!own) {
    return { error: '找不到測驗或無權限' as const };
  }

  // 發布閘門：切換到 published 前逐題驗證，ShareModal 會顯示 error 訊息
  if (input.status === 'published' && own.status !== 'published') {
    const gateError = await getPublishGateError(input.quizId);
    if (gateError) {
      return { error: gateError };
    }
  }

  await db
    .update(quizSchema)
    .set({ status: input.status })
    .where(eq(quizSchema.id, input.quizId));

  revalidatePath(`/dashboard/quizzes/${input.quizId}/edit`);
  revalidatePath('/dashboard/quizzes');
  return { success: true as const };
}
