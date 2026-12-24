'use server';

/**
 * 適性學習（Adaptive Learning）Server Actions — 教師端
 * 老師建立「適性練習」（選學科＋命名）→ 取得分享連結（accessCode）發給學生。
 * 學科來源：內建（cpp/python/calculus）或老師 AI 生成的自建學科（subjectId = "db:<id>"）。
 * 學生端走公開 API（/api/adaptive/[code]/*），不經過這裡。
 */
import { auth } from '@clerk/nextjs/server';
import { and, desc, eq, isNull, max, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { checkAndIncrementAiUsage } from '@/actions/aiUsageActions';
import { createLiveGame } from '@/actions/liveActions';
import { friendlyAIGenerationError, generateSubject, generateSubjectSchema, toSubject } from '@/libs/adaptive/generate-subject';
import { generateSubjectFromYoutube } from '@/libs/adaptive/generate-subject-from-youtube';
import { generateSubjectSummary } from '@/libs/adaptive/generate-summary';
import { DB_SUBJECT_PREFIX, getAdaptiveService, resolveSubject } from '@/libs/adaptive/service';
import type { AvailableSubject } from '@/libs/adaptive/subjectPicker';
import { describeSubject } from '@/libs/adaptive/subjectPicker';
import { listSubjects } from '@/libs/adaptive/subjects';
import { db } from '@/libs/DB';
import {
  buildTimestampedTranscript,
  extractYouTubeId,
  fetchYouTubeTranscriptSegments,
  validateYoutubeImportUrls,
} from '@/libs/youtube';
import { adaptivePracticeSchema, adaptiveSubjectSchema, adaptiveSubjectSummarySchema, questionSchema, quizSchema } from '@/models/Schema';

const createPracticeSchema = z.object({
  title: z.string().trim().min(1, '請輸入練習名稱').max(100),
  subjectId: z.string().min(1),
  // 驗證模式：表單 checkbox 勾選時送出 "on"，未勾選不送出該欄位
  preventLeave: z.boolean().default(false),
});

/**
 * 老師可選用的學科清單：內建學科 ＋ 自己 AI 生成的學科。
 * 建練習的學科選單、練習清單篩選都用它（自建學科帶 db: 前綴的 id）。
 * group 供分組用；pinned 供釘選學科加 📌 前綴用；
 * category / description / 題數 / 知識點統計 / recentlyUsedAt 供學科選單預覽與「最近使用」用。
 * 注意：只回傳統計與名稱，不把題庫（itemBank）送到 client。
 */
export async function listAvailableSubjects(): Promise<AvailableSubject[]> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  const [custom, usage] = await Promise.all([
    db
      .select({
        id: adaptiveSubjectSchema.id,
        name: adaptiveSubjectSchema.name,
        pinned: adaptiveSubjectSchema.pinned,
        sourceTopic: adaptiveSubjectSchema.sourceTopic,
        graph: adaptiveSubjectSchema.graph, // 知識點清單很小，取回來算名稱；題庫只在 SQL 端算題數
        itemCount: sql<number>`COALESCE(jsonb_array_length(${adaptiveSubjectSchema.itemBank} -> 'items'), 0)::int`,
      })
      .from(adaptiveSubjectSchema)
      .where(
        and(
          eq(adaptiveSubjectSchema.ownerId, userId),
          isNull(adaptiveSubjectSchema.archivedAt), // 已封存的不進下拉選單
          eq(adaptiveSubjectSchema.status, 'published'), // 草稿學科（例如還沒審核的 YouTube 匯入）不進下拉選單
        ),
      )
      .orderBy(desc(adaptiveSubjectSchema.pinned), desc(adaptiveSubjectSchema.createdAt)), // 釘選優先，其餘新到舊
    // 最近使用：該老師每個學科最後一次建立練習的時間
    db
      .select({
        subjectId: adaptivePracticeSchema.subjectId,
        lastUsedAt: max(adaptivePracticeSchema.createdAt),
      })
      .from(adaptivePracticeSchema)
      .where(eq(adaptivePracticeSchema.ownerId, userId))
      .groupBy(adaptivePracticeSchema.subjectId),
  ]);

  const lastUsed = new Map<string, string>();
  for (const u of usage) {
    if (u.lastUsedAt) {
      lastUsed.set(u.subjectId, new Date(u.lastUsedAt).toISOString());
    }
  }

  const builtIn: AvailableSubject[] = listSubjects().map((s) => {
    const nodeNames = s.graph.nodes.map(n => n.name);
    return {
      id: s.id,
      name: s.name,
      group: 'built-in',
      pinned: false,
      ...(s.category ? { category: s.category } : {}),
      description: describeSubject({
        description: s.description,
        knowledgePointNames: nodeNames,
        knowledgePointCount: nodeNames.length,
      }),
      itemCount: s.itemBank.items.length,
      knowledgePointCount: nodeNames.length,
      knowledgePointNames: nodeNames.slice(0, 5),
      searchText: nodeNames.join(' '),
      ...(lastUsed.has(s.id) ? { recentlyUsedAt: lastUsed.get(s.id) } : {}),
    };
  });

  const customSubjects: AvailableSubject[] = custom.map((c) => {
    const id = `${DB_SUBJECT_PREFIX}${c.id}`;
    const nodeNames = (c.graph?.nodes ?? []).map(n => n.name);
    return {
      id,
      name: c.name,
      group: 'custom',
      pinned: c.pinned,
      description: describeSubject({
        sourceTopic: c.sourceTopic,
        knowledgePointNames: nodeNames,
        knowledgePointCount: nodeNames.length,
      }),
      itemCount: c.itemCount,
      knowledgePointCount: nodeNames.length,
      knowledgePointNames: nodeNames.slice(0, 5),
      searchText: [c.sourceTopic, ...nodeNames].join(' '),
      ...(lastUsed.has(id) ? { recentlyUsedAt: lastUsed.get(id) } : {}),
    };
  });

  return [...builtIn, ...customSubjects];
}

/** 驗證 subjectId 是老師可用的學科（內建，或自己擁有、已發佈的自建學科） */
async function assertSubjectUsable(subjectId: string, userId: string): Promise<void> {
  if (!subjectId.startsWith(DB_SUBJECT_PREFIX)) {
    if (!listSubjects().some(s => s.id === subjectId)) {
      throw new Error(`學科不存在：${subjectId}`);
    }
    return;
  }
  const id = Number(subjectId.slice(DB_SUBJECT_PREFIX.length));
  const [row] = await db
    .select({ ownerId: adaptiveSubjectSchema.ownerId, status: adaptiveSubjectSchema.status })
    .from(adaptiveSubjectSchema)
    .where(eq(adaptiveSubjectSchema.id, id));
  if (!row || row.ownerId !== userId) {
    throw new Error('學科不存在或非本人建立');
  }
  if (row.status !== 'published') {
    throw new Error('這個學科尚未發佈，請先到「學科管理」頁審核發佈');
  }
}

/** 生成並快取課前重點摘要（含 AI 用量檢查；兩個 action 共用） */
async function generateAndCacheSummary(
  subjectId: string,
  userId: string,
): Promise<{ markdown: string } | { error: string }> {
  const usage = await checkAndIncrementAiUsage(userId);
  if (!usage.allowed) {
    return { error: usage.reason };
  }
  try {
    const subject = await resolveSubject(subjectId);
    const markdown = await generateSubjectSummary(subject);
    await db
      .insert(adaptiveSubjectSummarySchema)
      .values({ subjectId, markdown })
      .onConflictDoUpdate({
        target: adaptiveSubjectSummarySchema.subjectId,
        set: { markdown, generatedAt: new Date() },
      });
    return { markdown };
  } catch (err) {
    console.error('[adaptive summary] 生成失敗：', err);
    return { error: friendlyAIGenerationError(err) };
  }
}

/** 取得課前重點摘要：有快取直接回傳，沒有才生成並快取（給「查看課前重點摘要」按鈕用） */
export async function getOrGenerateAdaptiveSummary(
  subjectId: string,
): Promise<{ markdown: string } | { error: string }> {
  const { userId } = await auth();
  if (!userId) {
    return { error: '請先登入' };
  }
  try {
    await assertSubjectUsable(subjectId, userId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : '學科不可用' };
  }

  const [cached] = await db
    .select()
    .from(adaptiveSubjectSummarySchema)
    .where(eq(adaptiveSubjectSummarySchema.subjectId, subjectId));
  if (cached) {
    return { markdown: cached.markdown };
  }
  return generateAndCacheSummary(subjectId, userId);
}

/** 略過快取，強制重新生成（給 Modal 裡的「重新生成」按鈕用） */
export async function regenerateAdaptiveSummary(
  subjectId: string,
): Promise<{ markdown: string } | { error: string }> {
  const { userId } = await auth();
  if (!userId) {
    return { error: '請先登入' };
  }
  try {
    await assertSubjectUsable(subjectId, userId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : '學科不可用' };
  }
  return generateAndCacheSummary(subjectId, userId);
}

/** 建立適性練習：分享碼用 8 碼 nanoid（防循序猜測），成功後導向儀表板 */
export async function createAdaptivePractice(formData: FormData) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  const parsed = createPracticeSchema.parse({
    title: formData.get('title'),
    subjectId: formData.get('subjectId'),
    preventLeave: formData.get('preventLeave') === 'on',
  });
  await assertSubjectUsable(parsed.subjectId, userId);

  const [practice] = await db
    .insert(adaptivePracticeSchema)
    .values({
      ownerId: userId,
      subjectId: parsed.subjectId,
      title: parsed.title,
      accessCode: nanoid(8),
      preventLeave: parsed.preventLeave,
    })
    .returning();

  revalidatePath('/dashboard/adaptive');
  redirect(`/dashboard/adaptive/${practice!.id}`);
}

const setPreventLeaveSchema = z.object({
  practiceId: z.number().int().positive(),
  preventLeave: z.boolean(),
});

/**
 * 開關適性練習的驗證模式（班級儀表板上的開關）。
 * 開啟後學生端開始偵測離開頁面並累計次數；關閉回到學習模式，
 * 已累計的次數保留不清除（老師仍看得到歷史紀錄）。
 */
export async function setAdaptivePracticePreventLeave(practiceId: number, preventLeave: boolean) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  const parsed = setPreventLeaveSchema.parse({ practiceId, preventLeave });

  await db
    .update(adaptivePracticeSchema)
    .set({ preventLeave: parsed.preventLeave })
    .where(
      and(
        eq(adaptivePracticeSchema.id, parsed.practiceId),
        eq(adaptivePracticeSchema.ownerId, userId), // 只能改自己的練習
      ),
    );

  revalidatePath(`/dashboard/adaptive/${parsed.practiceId}`);
  revalidatePath('/dashboard/adaptive');
}

/** 刪除適性練習（連同學生狀態與事件，schema 已設 onDelete: cascade） */
export async function deleteAdaptivePractice(practiceId: number) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  await db
    .delete(adaptivePracticeSchema)
    .where(
      and(
        eq(adaptivePracticeSchema.id, practiceId),
        eq(adaptivePracticeSchema.ownerId, userId), // 只能刪自己的
      ),
    );

  revalidatePath('/dashboard/adaptive');
}

const createLiveGameFromAdaptivePracticeSchema = z.object({
  questionCount: z.number().int().min(3).max(30),
  questionDuration: z.number().int().min(5).max(120).optional(),
});
export type CreateLiveGameFromAdaptivePracticeInput = z.infer<typeof createLiveGameFromAdaptivePracticeSchema>;

/** Fisher-Yates 洗牌，回傳新陣列（不修改原陣列） */
function shuffled<T>(arr: T[]): T[] {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = result[i]!;
    result[i] = result[j]!;
    result[j] = temp;
  }
  return result;
}

/**
 * 把適性練習所屬學科的題庫隨機抽 N 題，快照成一份 quiz + question
 * （quizMode: 'live_snapshot'，不進「我的測驗」列表、不計入方案額度），
 * 再呼叫既有的 createLiveGame 直接開局，完全重用 Live Mode 現有流程。
 */
export async function createLiveGameFromAdaptivePractice(
  practiceId: number,
  input: CreateLiveGameFromAdaptivePracticeInput,
) {
  const { userId } = await auth();
  if (!userId) {
    return { error: 'Unauthorized' as const };
  }

  const parsed = createLiveGameFromAdaptivePracticeSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.errors[0]?.message ?? '資料格式錯誤' };
  }

  const [practice] = await db
    .select()
    .from(adaptivePracticeSchema)
    .where(
      and(
        eq(adaptivePracticeSchema.id, practiceId),
        eq(adaptivePracticeSchema.ownerId, userId),
      ),
    );
  if (!practice) {
    return { error: '找不到練習或沒有權限' };
  }

  const service = await getAdaptiveService(practice.id, practice.subjectId);
  const items = service.subject.itemBank.items;
  if (items.length === 0) {
    return { error: '這個學科的題庫是空的，無法開始 Live 測驗' };
  }

  // 題目數量若超過題庫實際題數，直接 clamp（不擋使用者，靜默取最大可用題數）
  const count = Math.min(parsed.data.questionCount, items.length);
  const picked = shuffled(items).slice(0, count);

  const [quiz] = await db
    .insert(quizSchema)
    .values({
      ownerId: userId,
      title: `${practice.title} · Live 測驗`,
      status: 'published',
      quizMode: 'live_snapshot',
    })
    .returning();
  if (!quiz) {
    return { error: '建立測驗快照失敗' };
  }

  await db.insert(questionSchema).values(
    picked.map((item, index) => ({
      quizId: quiz.id,
      type: 'single_choice' as const,
      body: item.prompt,
      options: item.options.map((text, i) => ({ id: `opt-${i}`, text })),
      correctAnswers: [`opt-${item.answerIndex}`],
      explanation: item.explanation,
      points: 1,
      position: index + 1,
    })),
  );

  return await createLiveGame({ quizId: quiz.id, questionDuration: parsed.data.questionDuration });
}

type SavedSubjectResult = {
  id: number;
  name: string;
  knowledgeCount: number;
  itemCount: number;
};

/**
 * 把 AI 生成結果（GeneratedSubject）寫入 adaptive_subject，並讓學科清單頁重新驗證快取。
 * 文字模式（generateAdaptiveSubject，本檔案）與檔案上傳模式
 * （/api/ai/generate-subject-from-file）共用，避免存檔邏輯寫兩份。
 */
export async function saveGeneratedSubject(
  userId: string,
  topic: string,
  generated: Awaited<ReturnType<typeof generateSubject>>,
): Promise<SavedSubjectResult> {
  // 這個函式是 'use server' 檔案的獨立可呼叫端點，不能只信任傳入的 userId 參數，
  // 必須在函式內部重新驗證登入身份，避免被當成 RPC 帶偽造 userId 呼叫，寫入別人帳號底下
  const { userId: authedUserId } = await auth();
  if (!authedUserId || authedUserId !== userId) {
    throw new Error('未授權：userId 與登入身份不符');
  }

  const { subject } = toSubject(generated, 'pending'); // 取正規化後的 graph/itemBank/tutor

  const [row] = await db
    .insert(adaptiveSubjectSchema)
    .values({
      ownerId: userId,
      name: generated.name,
      sourceTopic: topic,
      graph: subject.graph,
      itemBank: subject.itemBank,
      tutor: subject.tutor,
    })
    .returning();

  revalidatePath('/dashboard/adaptive');
  return {
    id: row!.id,
    name: row!.name,
    knowledgeCount: subject.graph.nodes.length,
    itemCount: subject.itemBank.items.length,
  };
}

/**
 * YouTube 匯入模式的存檔邏輯，跟 saveGeneratedSubject 平行、刻意不共用：
 * saveGeneratedSubject 內部呼叫的 toSubject() 組 graph.nodes 時只挑
 * {id, name, prerequisites} 三個欄位，會把 videoRef 悄悄丟掉，因此這裡手動組裝
 * 保留 videoRef／bloomLevel，並多寫入 sourceUrls／status='draft'。
 */
async function saveGeneratedYoutubeSubject(
  userId: string,
  topic: string,
  generated: Awaited<ReturnType<typeof generateSubjectFromYoutube>>,
  videoUrls: string[],
): Promise<SavedSubjectResult> {
  const { userId: authedUserId } = await auth();
  if (!authedUserId || authedUserId !== userId) {
    throw new Error('未授權：userId 與登入身份不符');
  }

  const graph = {
    nodes: generated.knowledgePoints.map(k => ({
      id: k.id,
      name: k.name,
      prerequisites: k.prerequisites,
      videoRef: k.videoRef,
    })),
  };
  const itemBank = { items: generated.items };

  const [row] = await db
    .insert(adaptiveSubjectSchema)
    .values({
      ownerId: userId,
      name: generated.name,
      sourceTopic: topic,
      graph,
      itemBank,
      tutor: generated.tutor,
      sourceUrls: videoUrls,
      status: 'draft',
    })
    .returning();

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
  return {
    id: row!.id,
    name: row!.name,
    knowledgeCount: graph.nodes.length,
    itemCount: itemBank.items.length,
  };
}

const generateFromYoutubeSchema = z.object({
  topic: z.string().trim().min(2, '請輸入單元主題').max(100),
  videoUrls: z.array(z.string()).min(1).max(5),
});

/**
 * AI 生成一個新學科（YouTube 匯入模式）：抽字幕（保留 timestamp）→ 清洗合併 → AI 生成 → 存成草稿。
 * 抽字幕不耗 AI quota，因此 quota 要等抽字幕全部成功後、真正呼叫 AI 之前才計入，
 * 避免老師因單支影片沒字幕/私人影片而整批中止時，白白扣掉一次額度。
 */
export async function generateAdaptiveSubjectFromYoutube(
  input: { topic: string; videoUrls: string[] },
): Promise<SavedSubjectResult | { error: string }> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  const parsed = generateFromYoutubeSchema.parse(input);
  const urlCheck = validateYoutubeImportUrls(parsed.videoUrls);
  if (!urlCheck.ok) {
    return { error: urlCheck.error };
  }

  // 同一支影片貼兩次（或兩個網址指向同一 video id）不重複抽字幕，也不重複佔逐字稿字元預算
  const videoIds = [...new Set(parsed.videoUrls.map(url => extractYouTubeId(url)!))];

  const videos: { videoId: string; segments: { text: string; offset: number }[] }[] = [];
  for (const videoId of videoIds) {
    try {
      const segments = await fetchYouTubeTranscriptSegments(videoId);
      videos.push({ videoId, segments });
    } catch (err) {
      return { error: `影片 ${videoId} 抽字幕失敗：${(err as Error).message}` };
    }
  }

  const { transcript, excludedVideoIds } = buildTimestampedTranscript(videos);
  if (excludedVideoIds.length > 0) {
    const includedCount = videoIds.length - excludedVideoIds.length;
    return { error: `教材長度超過上限，僅前 ${includedCount} 支影片被採用，請減少影片數量或縮短單元範圍再試` };
  }

  const usage = await checkAndIncrementAiUsage(userId);
  if (!usage.allowed) {
    return { error: usage.reason };
  }

  let generated: Awaited<ReturnType<typeof generateSubjectFromYoutube>>;
  try {
    generated = await generateSubjectFromYoutube(parsed.topic, transcript, videoIds);
  } catch (err) {
    console.error('[generateAdaptiveSubjectFromYoutube] AI 生成失敗：', err);
    return { error: friendlyAIGenerationError(err) };
  }

  return saveGeneratedYoutubeSubject(userId, parsed.topic, generated, parsed.videoUrls);
}

/**
 * AI 生成一個新學科並存入 adaptive_subject。
 * 回傳結果給前端（不 redirect，讓生成頁顯示成功摘要與學科 id）。
 */
export async function generateAdaptiveSubject(
  input: { topic: string; material?: string },
): Promise<SavedSubjectResult | { error: string }> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  const parsed = generateSubjectSchema.parse(input);

  // 呼叫 AI 生成（含結構＋語意＋引擎建構三道驗證，失敗自動重試一次）
  let generated: Awaited<ReturnType<typeof generateSubject>>;
  try {
    generated = await generateSubject(parsed.topic, parsed.material);
  } catch (err) {
    // 兩個 AI provider 都失敗（或模型拒絕）：回傳友善錯誤，不讓例外冒泡成整頁 digest error
    console.error('[generateAdaptiveSubject] AI 生成失敗：', err);
    return { error: friendlyAIGenerationError(err) } as const;
  }

  return saveGeneratedSubject(userId, parsed.topic, generated);
}

/**
 * 學科管理頁（/dashboard/adaptive/subjects）用：回傳老師自己全部自建學科（含已封存），
 * 附帶知識點數／題目數，只列自建學科，內建三科不在管理範圍內。
 */
export async function listMySubjectsForManagement(): Promise<{
  id: number;
  name: string;
  sourceTopic: string;
  pinned: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  knowledgeCount: number;
  itemCount: number;
  status: 'draft' | 'published';
}[]> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }

  const rows = await db
    .select()
    .from(adaptiveSubjectSchema)
    .where(eq(adaptiveSubjectSchema.ownerId, userId))
    .orderBy(desc(adaptiveSubjectSchema.pinned), desc(adaptiveSubjectSchema.createdAt));

  return rows.map(r => ({
    id: r.id,
    name: r.name,
    sourceTopic: r.sourceTopic,
    pinned: r.pinned,
    archivedAt: r.archivedAt,
    createdAt: r.createdAt,
    knowledgeCount: r.graph.nodes.length,
    itemCount: r.itemBank.items.length,
    status: r.status,
  }));
}

/** 驗證是本人擁有的自建學科，回傳該 row（給 rename/pin/archive/delete 共用） */
async function assertOwnSubject(subjectId: number, userId: string) {
  const [row] = await db
    .select({ id: adaptiveSubjectSchema.id, ownerId: adaptiveSubjectSchema.ownerId })
    .from(adaptiveSubjectSchema)
    .where(eq(adaptiveSubjectSchema.id, subjectId));
  if (!row || row.ownerId !== userId) {
    throw new Error('學科不存在或非本人建立');
  }
}

/** 審核發佈：草稿學科改成已發佈，之後才能出現在「建立適性練習」下拉選單。重複呼叫視同 no-op，不拋錯 */
export async function publishAdaptiveSubject(subjectId: number): Promise<{ error?: string }> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);

  await db
    .update(adaptiveSubjectSchema)
    .set({ status: 'published' })
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
  return {};
}

const renameSubjectSchema = z.object({
  name: z.string().trim().min(1, '請輸入學科名稱').max(100),
});

/** 重新命名自建學科 */
export async function renameAdaptiveSubject(subjectId: number, name: string) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);
  const parsed = renameSubjectSchema.parse({ name });

  await db
    .update(adaptiveSubjectSchema)
    .set({ name: parsed.name })
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
}

/** 釘選／取消釘選自建學科：排到下拉選單與管理頁最前面 */
export async function setAdaptiveSubjectPinned(subjectId: number, pinned: boolean) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);

  await db
    .update(adaptiveSubjectSchema)
    .set({ pinned })
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
}

/** 封存自建學科：從「建立新練習」下拉選單隱藏，既有練習不受影響（resolveSubject 不看這個欄位） */
export async function archiveAdaptiveSubject(subjectId: number) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);

  await db
    .update(adaptiveSubjectSchema)
    .set({ archivedAt: new Date() })
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
}

/** 取消封存：重新出現在下拉選單 */
export async function unarchiveAdaptiveSubject(subjectId: number) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);

  await db
    .update(adaptiveSubjectSchema)
    .set({ archivedAt: null })
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
}

/**
 * 刪除自建學科。adaptive_practice.subject_id 沒有外鍵約束，
 * 若貿然刪除已被練習使用的學科，該練習的班級儀表板會直接壞掉（resolveSubject 找不到列）。
 * 因此刪除前先檢查是否已有練習在用，有的話拒絕並請老師改用封存。
 */
export async function deleteAdaptiveSubject(subjectId: number): Promise<{ error?: string }> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  await assertOwnSubject(subjectId, userId);

  const dbSubjectId = `${DB_SUBJECT_PREFIX}${subjectId}`;
  const usedByPractices = await db
    .select({ id: adaptivePracticeSchema.id })
    .from(adaptivePracticeSchema)
    .where(eq(adaptivePracticeSchema.subjectId, dbSubjectId));

  if (usedByPractices.length > 0) {
    return { error: `此學科已建立 ${usedByPractices.length} 個練習，無法刪除，請改用封存` };
  }

  await db
    .delete(adaptiveSubjectSchema)
    .where(and(eq(adaptiveSubjectSchema.id, subjectId), eq(adaptiveSubjectSchema.ownerId, userId)));

  revalidatePath('/dashboard/adaptive');
  revalidatePath('/dashboard/adaptive/subjects');
  return {};
}

const releaseStuckSchema = z.object({
  practiceId: z.number().int().positive(),
  studentKey: z.string().trim().min(1).max(30),
  knowledgeId: z.string().trim().min(1).max(100),
});

/**
 * 解除學生的卡關標記（班級儀表板「我已協助，讓他繼續」按鈕）。
 * 學生在某知識點作答多題仍未精熟、或題目用完時，系統會停止派題並通知老師；
 * 老師當面協助後按下解除：清除卡關計數，並把該知識點的題目重新開放作答。
 */
export async function releaseAdaptiveStuck(practiceId: number, studentKey: string, knowledgeId: string) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('請先登入');
  }
  const parsed = releaseStuckSchema.parse({ practiceId, studentKey, knowledgeId });

  const [practice] = await db
    .select()
    .from(adaptivePracticeSchema)
    .where(
      and(
        eq(adaptivePracticeSchema.id, parsed.practiceId),
        eq(adaptivePracticeSchema.ownerId, userId), // 只能操作自己的練習
      ),
    );
  if (!practice) {
    throw new Error('練習不存在');
  }

  const service = await getAdaptiveService(practice.id, practice.subjectId);
  await service.layer.releaseStuck(parsed.studentKey, parsed.knowledgeId);

  revalidatePath(`/dashboard/adaptive/${parsed.practiceId}`);
}
