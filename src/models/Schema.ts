import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import type { SimItems } from '@/libs/sim/types';

// This file defines the structure of your database tables using the Drizzle ORM.

// To modify the database schema:
// 1. Update this file with your desired changes.
// 2. Generate a new migration by running: `npm run db:generate`

// The generated migration file will reflect your schema changes.
// The migration is automatically applied during the next database interaction,
// so there's no need to run it manually or restart the Next.js server.

// Need a database for production? Check out https://www.prisma.io/?via=saasboilerplatesrc
// Tested and compatible with Next.js Boilerplate
// @deprecated boilerplate 遺留的 Stripe 訂閱表，QuizFlow 已遷移至 Paddle（subscription + paddle_customer）。
//             無程式碼引用，留著 schema 僅為避免產生 DROP TABLE migration（production 仍有歷史 row）。
//             待 publisher 重評時（2026-10-25）一併處理。
export const organizationSchema = pgTable(
  'organization',
  {
    id: text('id').primaryKey(),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    stripeSubscriptionPriceId: text('stripe_subscription_price_id'),
    stripeSubscriptionStatus: text('stripe_subscription_status'),
    stripeSubscriptionCurrentPeriodEnd: bigint(
      'stripe_subscription_current_period_end',
      { mode: 'number' },
    ),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => {
    return {
      stripeCustomerIdIdx: uniqueIndex('stripe_customer_id_idx').on(
        table.stripeCustomerId,
      ),
    };
  },
);

// ---------- QuizFlow enums ----------

export const questionTypeEnum = pgEnum('question_type', [
  'single_choice', // 單選題
  'multiple_choice', // 多選題
  'true_false', // 是非題
  'short_answer', // 簡答題
  'ranking', // 排序題（拖拉排序）
  'listening', // 聽力題（播放音檔 + 選擇題）
  'cloze', // 克漏字/填空題（文章挖空，[[詞彙]] 標記，body 直接存含標記的原文）
]);

export const quizStatusEnum = pgEnum('quiz_status', [
  'draft', // 草稿
  'published', // 已發佈（學生可作答）
  'closed', // 已關閉
]);

// ---------- quizzes ----------

export const quizSchema = pgTable(
  'quiz',
  {
    id: serial('id').primaryKey(),
    ownerId: text('owner_id').notNull(), // Clerk user ID
    title: text('title').notNull(),
    description: text('description'),
    accessCode: text('access_code').unique(), // 8 碼隨機英數字，學生連結用（防猜測）
    status: quizStatusEnum('status').default('draft').notNull(),
    shuffleQuestions: boolean('shuffle_questions').default(false).notNull(),
    shuffleOptions: boolean('shuffle_options').default(false).notNull(),
    allowedAttempts: integer('allowed_attempts'), // null = 無限制
    showAnswers: boolean('show_answers').default(true).notNull(),
    timeLimitSeconds: integer('time_limit_seconds'), // null = 無限制
    preventLeave: boolean('prevent_leave').default(false).notNull(), // 考試防作弊：攔截離開頁面
    roomCode: text('room_code').unique(), // 6 碼大寫英數房間碼（學生用來快速加入）
    scoringMode: text('scoring_mode').default('highest').notNull(), // highest / latest / first / decay
    attemptDecayRate: real('attempt_decay_rate').default(0.9).notNull(), // decay 模式衰減率
    expiresAt: timestamp('expires_at', { mode: 'date' }), // 到期時間（null = 永不到期）
    quizMode: text('quiz_mode').default('standard').notNull(), // standard / vocab（單字記憶模式）
    // 題庫市集（Phase 3:isMarketplace 已 DROP COLUMN,改用 visibility='public' 判斷）
    category: text('category'),
    gradeLevel: text('grade_level'),
    tags: text('tags').array().$type<string[]>().notNull().default(sql`'{}'::text[]`), // Phase 2 commit 5C:jsonb → text[] 命名統一(對 TS 端透明,USING cast 處理既有 jsonb row)
    forkCount: integer('fork_count').default(0).notNull(),
    // 自參照:fork 來源 quiz id（Phase 2 commit 5A:original_quiz_id → forked_from_id 命名統一）
    forkedFromId: integer('forked_from_id').references(
      (): AnyPgColumn => quizSchema.id,
      { onDelete: 'set null' },
    ),
    // 書商專區（Phase 2）：標註此測驗屬於哪家出版商 + 書本章節元資料，供 marketplace 認證徽章 / 搜尋使用
    publisherId: integer('publisher_id'), // FK → publisher.id（nullable：一般老師測驗無 publisher）
    isbn: text('isbn'),
    chapter: text('chapter'), // 例：「第三課 光合作用」
    bookTitle: text('book_title'),
    // ---------- 社群化 Phase 1（commit 1）----------
    visibility: text('visibility').$type<'private' | 'unlisted' | 'public'>().default('private').notNull(), // private / unlisted / public（CHECK 約束於 table builder 第二參數;commit 2 加 $type narrow 給 caller）
    slug: text('slug'), // 全域唯一（僅當非 NULL，partial unique index），供 public quiz 友善 URL
    publishedAt: timestamp('published_at', { mode: 'date' }), // 首次發佈時間（visibility 從 private 切換時填入）
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => {
    return {
      // visibility 限定三態（用 text + CHECK，避免 PG enum 加新值要 ALTER TYPE 的痛）
      visibilityCheck: check(
        'quiz_visibility_check',
        sql`${table.visibility} IN ('private', 'unlisted', 'public')`,
      ),
      // slug 全域唯一但 NULL 不參與（partial unique index）
      slugUniqueIdx: uniqueIndex('quiz_slug_unique_idx')
        .on(table.slug)
        .where(sql`${table.slug} IS NOT NULL`),
      // 公開題庫按發佈時間倒序(/explore 主查詢)
      publicRecentIdx: index('quiz_public_recent_idx')
        .on(table.publishedAt.desc())
        .where(sql`${table.visibility} = 'public'`),
      // Fork 反向查詢:找誰 fork 了某 quiz
      forkedFromIdx: index('quiz_forked_from_idx')
        .on(table.forkedFromId)
        .where(sql`${table.forkedFromId} IS NOT NULL`),
    };
  },
);

// ---------- publishers（書商 / 教材出版商） ----------
// 用於 marketplace 品牌認證與批次出題綁定
// verifiedStatus 由管理員（VIP_EMAILS）人工審核，認證後可在 marketplace / 學生頁顯示徽章
// 註：org_id 欄位歷史命名（原綁 Clerk Organization），remove-org 後僅當作識別字串保留，
//     2026-10-25 重評是否改名 owner_id（與其他表一致）

export const publisherSchema = pgTable('publisher', {
  id: serial('id').primaryKey(),
  orgId: text('org_id').notNull().unique(), // 識別字串（歷史命名，已脫離 Clerk Org）
  displayName: text('display_name').notNull(), // 例：南一書局 / 翰林出版
  slug: text('slug').notNull().unique(), // URL-safe，例：nani / hanlin
  logoUrl: text('logo_url'),
  bio: text('bio'),
  websiteUrl: text('website_url'),
  verifiedStatus: text('verified_status').default('pending').notNull(), // pending / verified / rejected
  verifiedAt: timestamp('verified_at', { mode: 'date' }),
  contactEmail: text('contact_email'),
  taxId: text('tax_id'), // 統一編號
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- questions ----------
// options 存成 JSONB：[{ id: string, text: string }]
// correctAnswers 存成 JSONB：string[]（option id 的陣列）
// 簡答題時 correctAnswers 為 null

export const questionSchema = pgTable('question', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .notNull()
    .references(() => quizSchema.id, { onDelete: 'cascade' }),
  type: questionTypeEnum('type').notNull(),
  // 題目文字。type='cloze' 時含 [[答案]] 標記（src/lib/cloze.ts），
  // 任何會讓學生／AI／匯出文件看到 body 的地方，都必須先過 stripClozeMarkers()，不能原樣輸出
  body: text('body').notNull(),
  imageUrl: text('image_url'), // 題目圖片網址
  diagramSvg: text('diagram_svg'), // AI 自動生成的圖解 SVG(4 種範本之一:流程/比較/時間軸/概念關係;無則 null)
  audioUrl: text('audio_url'), // 聽力題音檔網址（Vercel Blob）
  audioDurationSec: integer('audio_duration_sec'), // 音檔秒數，上傳/生成時前端偵測寫入，nullable（Live Mode 用來延長作答時間）
  audioTranscript: text('audio_transcript'), // 音檔逐字稿（老師可選填，供 AI 出題 / 輔助）
  options: jsonb('options').$type<{ id: string; text: string }[]>(),
  correctAnswers: jsonb('correct_answers').$type<string[]>(),
  // 簡答題的參考答案 / 評分要點（老師可選填，AI 自動評分時當 reference；其他題型不用）
  referenceAnswer: text('reference_answer'),
  // 詳解（AI 出題時若有生成就存下來；老師手動新增的題目通常是 null）。
  // 補這欄之前，AIQuizModal 產生的 explanation 只存在匯入預覽當下，儲存進測驗後就遺失，
  // 匯出成靜態練習頁（src/lib/exportPracticePage.ts）想帶詳解也無資料可用。
  explanation: text('explanation'),
  // Bloom 認知層級（記憶／理解／應用／分析／評鑑／創造），由 AI 逐題判定（src/lib/ai/bloomTagging.ts）；
  // 目前只有 Bloom 出題頁會寫入，其他來源為 null。匯出段考命題助手時帶入雙向細目表
  bloomLevel: text('bloom_level'),
  points: integer('points').default(1).notNull(),
  position: integer('position').notNull(), // 排列順序
  aiHint: text('ai_hint'), // AI 助教解題提示（≤57 字，國中程度），首次查詢時 lazy 生成並快取
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- responses ----------
// 一個 response = 一位學生對整份測驗的一次作答

export const responseSchema = pgTable('response', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .notNull()
    .references(() => quizSchema.id, { onDelete: 'cascade' }),
  studentName: text('student_name'), // 學生自填，可為空
  studentEmail: text('student_email'), // 學生自填，可為空
  score: integer('score'), // 計算後寫入（null = 含簡答題，未完整批改）
  totalPoints: integer('total_points'), // 滿分（不含簡答題）
  leaveCount: integer('leave_count').default(0).notNull(), // 考試防作弊：學生離開頁面次數
  durationSec: integer('duration_sec'), // 從開啟作答頁到交卷的秒數（舊資料為 null）
  // 防 AI 代答標記理由（'honeypot' | 'too_fast'，見 src/libs/aiSuspicion.ts），空陣列 = 無疑慮
  aiSuspectReasons: text('ai_suspect_reasons').array().$type<string[]>().notNull().default(sql`'{}'::text[]`),
  // 單次作答冪等權杖：重試交卷時帶同一個 token，避免網路抖動寫出重複 response
  attemptToken: text('attempt_token'),
  submittedAt: timestamp('submitted_at', { mode: 'date' }).defaultNow().notNull(),
}, table => ({
  quizAttemptTokenIdx: uniqueIndex('response_quiz_attempt_token_idx')
    .on(table.quizId, table.attemptToken)
    .where(sql`${table.attemptToken} IS NOT NULL`),
}));

// ---------- answers ----------
// 一個 answer = 一題的作答內容

export const answerSchema = pgTable('answer', {
  id: serial('id').primaryKey(),
  responseId: integer('response_id')
    .notNull()
    .references(() => responseSchema.id, { onDelete: 'cascade' }),
  questionId: integer('question_id')
    .notNull()
    .references(() => questionSchema.id, { onDelete: 'cascade' }),
  answer: jsonb('answer').$type<string | string[]>().notNull(), // 字串或選項 id 陣列
  isCorrect: boolean('is_correct'), // null = 簡答題待批改
  // 簡答題 AI 評分 metadata（其他題型 null）
  // reason: AI 評語、confidence: AI 信心 0-1、aiScore: AI 給分（0~question.points）
  // gradedBy: 'ai' | 'teacher'（Phase C 老師複核會覆寫成 teacher）
  gradingMeta: jsonb('grading_meta').$type<{
    reason: string;
    confidence: number;
    aiScore: number;
    gradedBy: 'ai' | 'teacher';
    gradedAt: string; // ISO timestamp
  }>(),
});

// ---------- quiz_attempts ----------
// 每次作答的詳細記錄（支援多次作答計分）

export const quizAttemptSchema = pgTable('quiz_attempt', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .notNull()
    .references(() => quizSchema.id, { onDelete: 'cascade' }),
  studentEmail: text('student_email').notNull(), // 學生 email（QuizFlow 學生不登入）
  attemptNumber: integer('attempt_number').notNull(), // 第幾次作答（1-indexed）
  rawScore: real('raw_score').notNull(), // 原始分數（0–100）
  weightedScore: real('weighted_score').notNull(), // 加權後分數（decay 模式用）
  timeSpentSecs: integer('time_spent_secs'), // 作答耗時（秒）
  responseId: integer('response_id')
    .references(() => responseSchema.id, { onDelete: 'set null' }), // 連結到既有 response 表
  submittedAt: timestamp('submitted_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- quiz_final_scores ----------
// 學生在某份測驗的最終成績（由 scoring 模式決定取哪一次）

export const quizFinalScoreSchema = pgTable('quiz_final_score', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .notNull()
    .references(() => quizSchema.id, { onDelete: 'cascade' }),
  studentEmail: text('student_email').notNull(), // 學生 email
  finalScore: real('final_score').notNull(), // 最終分數
  totalAttempts: integer('total_attempts').default(1).notNull(),
  winningAttemptId: integer('winning_attempt_id')
    .references(() => quizAttemptSchema.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

// ---------- user_streak ----------
// 老師個人「每日活動連勝」紀錄（以 Clerk userId 為 key）
// 活動定義：成功建立一份測驗即視為當日活動一次，同一天多次不重複計算

export const userStreakSchema = pgTable('user_streak', {
  id: serial('id').primaryKey(),
  clerkUserId: text('clerk_user_id').notNull().unique(), // Clerk user ID
  currentStreak: integer('current_streak').default(0).notNull(), // 目前連勝天數
  longestStreak: integer('longest_streak').default(0).notNull(), // 歷史最長連勝
  lastActivityAt: timestamp('last_activity_at', { mode: 'date' }), // 最後一次活動時間
  freezesLeft: integer('freezes_left').default(0).notNull(), // 剩餘補簽次數
  frozenUntil: timestamp('frozen_until', { mode: 'date' }), // 最近一次使用補簽的時間
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- user_trial ----------
// 新註冊老師自動獲得 30 天 Pro 試用（首次查詢 lazy init 建立此紀錄）
// ends_at 獨立儲存方便未來支援延長試用 / 客製化天數
// 若有付費訂閱（subscription 表 status = active/trialing/past_due），試用紀錄會被忽略

export const userTrialSchema = pgTable('user_trial', {
  id: serial('id').primaryKey(),
  clerkUserId: text('clerk_user_id').notNull().unique(),
  startedAt: timestamp('started_at', { mode: 'date' }).defaultNow().notNull(),
  endsAt: timestamp('ends_at', { mode: 'date' }).notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- ai_usage ----------
// 記錄每個用戶每月的 AI 出題次數（用於 Free Plan quota 限制）

export const aiUsageSchema = pgTable('ai_usage', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(), // Clerk user ID
  yearMonth: text('year_month').notNull(), // 格式：'2026-04'
  count: integer('count').default(0).notNull(), // 當月已使用次數
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

// ---------- paddle_customers ----------
// Clerk 用戶與 Paddle 客戶的對映關係

export const paddleCustomerSchema = pgTable('paddle_customer', {
  id: serial('id').primaryKey(),
  clerkUserId: text('clerk_user_id').notNull().unique(), // Clerk user ID
  paddleCustomerId: text('paddle_customer_id').notNull().unique(), // Paddle 客戶 ID
  email: text('email').notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- subscriptions ----------
// Paddle 訂閱記錄（由 webhook 寫入/更新）

export const subscriptionSchema = pgTable('subscription', {
  id: serial('id').primaryKey(),
  clerkUserId: text('clerk_user_id').notNull(), // Clerk user ID
  paddleSubscriptionId: text('paddle_subscription_id').unique(), // Paddle 訂閱 ID
  paddleCustomerId: text('paddle_customer_id').notNull(), // Paddle 客戶 ID
  plan: text('plan').default('free').notNull(), // free / pro / team
  billingCycle: text('billing_cycle'), // monthly / yearly
  status: text('status').default('inactive').notNull(), // active / inactive / canceled / past_due
  currentPeriodStart: timestamp('current_period_start', { mode: 'date' }),
  currentPeriodEnd: timestamp('current_period_end', { mode: 'date' }),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false).notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- todo (原有範例，保留供參考) ----------

// ---------- vocabulary_set ----------

export const vocabSetSchema = pgTable('vocabulary_set', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  title: text('title').notNull(),
  accessCode: text('access_code').unique(),
  status: text('status').default('draft').notNull(),
  // ---------- 題庫市集（vocab marketplace） ----------
  // 與 quizSchema 對齊：visibility='public' 才會列在 /marketplace?type=vocab；category/gradeLevel 用於篩選；forkCount 排序與顯示
  visibility: text('visibility').$type<'private' | 'public'>().default('private').notNull(),
  category: text('category'),
  gradeLevel: text('grade_level'),
  forkCount: integer('fork_count').default(0).notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- vocabulary_card ----------

export const vocabCardSchema = pgTable('vocabulary_card', {
  id: serial('id').primaryKey(),
  setId: integer('set_id').notNull().references(() => vocabSetSchema.id, { onDelete: 'cascade' }),
  front: text('front').notNull(),
  back: text('back').notNull(),
  phonetic: text('phonetic'),
  example: text('example'),
  position: integer('position').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ---------- Live Mode（直播競賽模式） ----------
// 老師即時帶學生作答（Kahoot 風格）：gamePin 加入 → 同步推題 → 計分排行

export const liveGameStatusEnum = pgEnum('live_game_status', [
  'waiting', // 等待玩家加入
  'playing', // 題目進行中
  'showing_result', // 顯示單題結果
  'finished', // 全部結束
]);

// 遊戲玩法：classic = 全班同時作答、越快越高分（原本玩法）；team_buzzer = 小組搶答
export const liveGameModeEnum = pgEnum('live_game_mode', ['classic', 'team_buzzer']);

// 小組搶答每筆搶答紀錄的狀態：queued 排隊中 / answering 持有作答權 / correct 答對 /
// wrong 答錯 / timeout 作答逾時（視同答錯）
export const liveBuzzResultEnum = pgEnum('live_buzz_result', [
  'queued',
  'answering',
  'correct',
  'wrong',
  'timeout',
]);

export const liveGameSchema = pgTable('live_game', {
  id: serial('id').primaryKey(),
  quizId: integer('quiz_id')
    .notNull()
    .references(() => quizSchema.id, { onDelete: 'cascade' }),
  hostUserId: text('host_user_id').notNull(), // Clerk userId，多租戶隔離
  title: text('title').notNull(),
  gamePin: text('game_pin').notNull().unique(), // 6 碼大寫英數
  status: liveGameStatusEnum('status').default('waiting').notNull(),
  currentQuestionIndex: integer('current_question_index').default(-1).notNull(), // -1 = 尚未開始
  questionStartedAt: timestamp('question_started_at', { mode: 'date' }),
  questionDuration: integer('question_duration').default(20).notNull(), // 秒
  // 下一次自動推進的時間戳（NULL = 不自動推進，例如 waiting / finished）
  nextTransitionAt: timestamp('next_transition_at', { mode: 'date' }),
  // 玩法（預設 classic，既有資料行為不變）；teamCount 只有 team_buzzer 才有值（2–8）
  gameMode: liveGameModeEnum('game_mode').default('classic').notNull(),
  teamCount: integer('team_count'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  endedAt: timestamp('ended_at', { mode: 'date' }),
});

// 小組搶答的組別：分數記在組上（排行榜以組為主）
export const liveTeamSchema = pgTable('live_team', {
  id: serial('id').primaryKey(),
  gameId: integer('game_id')
    .notNull()
    .references(() => liveGameSchema.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), // 「第 1 組」
  orderIndex: integer('order_index').notNull(), // 0-based，組號 = orderIndex + 1
  score: integer('score').default(0).notNull(),
});

export const livePlayerSchema = pgTable(
  'live_player',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => liveGameSchema.id, { onDelete: 'cascade' }),
    nickname: text('nickname').notNull(),
    playerToken: text('player_token').notNull(), // server 產生，學生存 localStorage 作身分憑證
    score: integer('score').default(0).notNull(),
    correctCount: integer('correct_count').default(0).notNull(),
    // 小組搶答：分組後才有值；classic 永遠為 null
    teamId: integer('team_id')
      .references(() => liveTeamSchema.id, { onDelete: 'set null' }),
    joinedAt: timestamp('joined_at', { mode: 'date' }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { mode: 'date' }).defaultNow().notNull(),
    // 防 AI 代答：陷阱欄位被填寫 → true，之後作答／搶答一律拒收（見 src/libs/aiSuspicion.ts）
    aiSuspected: boolean('ai_suspected').default(false).notNull(),
  },
  (table) => {
    return {
      // 同場不可重複暱稱
      gameNicknameIdx: uniqueIndex('live_player_game_nickname_idx').on(
        table.gameId,
        table.nickname,
      ),
      // playerToken 唯一
      playerTokenIdx: uniqueIndex('live_player_token_idx').on(table.playerToken),
    };
  },
);

export const liveAnswerSchema = pgTable(
  'live_answer',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => liveGameSchema.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => livePlayerSchema.id, { onDelete: 'cascade' }),
    questionId: integer('question_id')
      .notNull()
      .references(() => questionSchema.id, { onDelete: 'cascade' }),
    selectedOptionId: jsonb('selected_option_id').$type<string | string[]>(), // 單選 string / 複選 string[]
    isCorrect: boolean('is_correct').default(false).notNull(),
    responseTimeMs: integer('response_time_ms').default(0).notNull(),
    score: integer('score').default(0).notNull(),
    answeredAt: timestamp('answered_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => {
    return {
      // 同一玩家同題不可重複作答
      playerQuestionIdx: uniqueIndex('live_answer_player_question_idx').on(
        table.playerId,
        table.questionId,
      ),
    };
  },
);

// 小組搶答：每組每題最多一筆搶答紀錄。順序以 buzzedAt（DB insert 時間）為準，不信任 client 時間
export const liveBuzzSchema = pgTable(
  'live_buzz',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => liveGameSchema.id, { onDelete: 'cascade' }),
    questionId: integer('question_id')
      .notNull()
      .references(() => questionSchema.id, { onDelete: 'cascade' }),
    teamId: integer('team_id')
      .notNull()
      .references(() => liveTeamSchema.id, { onDelete: 'cascade' }),
    playerId: integer('player_id') // 按下搶答的學生 = 取得作答權時的作答者
      .notNull()
      .references(() => livePlayerSchema.id, { onDelete: 'cascade' }),
    buzzedAt: timestamp('buzzed_at', { mode: 'date' }).defaultNow().notNull(),
    result: liveBuzzResultEnum('result').default('queued').notNull(),
    answerGrantedAt: timestamp('answer_granted_at', { mode: 'date' }), // 取得作答權時間（15 秒從此起算）
    selectedOptionId: jsonb('selected_option_id').$type<string | string[]>(),
    answeredAt: timestamp('answered_at', { mode: 'date' }),
  },
  table => ({
    // 每組每題最多搶一次（答錯的組也因此不能再搶同一題）
    gameQuestionTeamIdx: uniqueIndex('live_buzz_game_question_team_idx').on(
      table.gameId,
      table.questionId,
      table.teamId,
    ),
    // 同一題同時間最多一組持有作答權：併發 grant 時由 DB 擋下第二筆
    singleAnsweringIdx: uniqueIndex('live_buzz_single_answering_idx')
      .on(table.gameId, table.questionId)
      .where(sql`${table.result} = 'answering'`),
  }),
);

// ---------- 小組協作批閱創作題（Team Review & Create） ----------
// 老師預備範例答案組 + 標準評分 → 學生系統隨機分組即時同步評分/短評 →
// 小組共創延伸答案 → 組間投票 → 計分排行榜（比照 Live Mode）
// 獨立於 live_game 系列表，只共用 realtimeAdapter 的 tick-only 機制

export const reviewGameStatusEnum = pgEnum('review_game_status', [
  'lobby', // 等待玩家加入
  'team_forming', // 已分組，等待老師開始 reviewing
  'reviewing', // 評分回合進行中
  'creating', // 共創回合進行中
  'voting', // 投票回合進行中
  'results', // 已計分，顯示排行榜
  'ended', // 場次已結束
]);

// 批閱題型：決定學生在 reviewing 階段怎麼「批閱」範例答案
// rubric = 4 維度 0-5 分（原始做法）；judgment = 判斷對錯 + 錯因；
// error_spot = 點選答案中有錯的句子；ranking = 把範例答案依品質排序
export const reviewModeEnum = pgEnum('review_mode', ['rubric', 'judgment', 'error_spot', 'ranking']);

// 共創產出型態：free_text = 自由文字延伸創作（原始做法）；question = 小組出一道題目
export const reviewCreateModeEnum = pgEnum('review_create_mode', ['free_text', 'question']);

// 可重複使用的「題組」模板，類似 quiz，一次建立可開多場次
export const reviewSetSchema = pgTable('review_set', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(), // Clerk userId，比照 quizSchema.ownerId
  title: text('title').notNull(),
  topicPrompt: text('topic_prompt').notNull(), // 給小組的延伸創作指示
  teamSize: integer('team_size').default(4).notNull(),
  reviewDurationSec: integer('review_duration_sec').default(600).notNull(),
  createDurationSec: integer('create_duration_sec').default(300).notNull(),
  reviewMode: reviewModeEnum('review_mode').default('rubric').notNull(),
  createMode: reviewCreateModeEnum('create_mode').default('free_text').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// review_set 底下的範例答案 + 老師標準分（4 維度沿用現有 AI rubric 命名，0-5 分）
export const reviewSampleSchema = pgTable('review_sample', {
  id: serial('id').primaryKey(),
  reviewSetId: integer('review_set_id')
    .notNull()
    .references(() => reviewSetSchema.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  orderIndex: integer('order_index').notNull(),
  refCorrectness: integer('ref_correctness').notNull(),
  refCompleteness: integer('ref_completeness').notNull(),
  refClarity: integer('ref_clarity').notNull(),
  refCreativity: integer('ref_creativity').notNull(),
  isAiAnswer: boolean('is_ai_answer').default(false).notNull(), // 是否明確標示為「AI 生成的解答」（AI 時代思考框架用）
  // 非 rubric 題型的老師標準答案（形狀由 src/services/review/modes/<mode>.ts 的 refSchema 定義）；
  // rubric 題型維持用上面 4 個 ref 欄位，此欄為 null
  refData: jsonb('ref_data').$type<unknown>(),
});

// 一場直播場次（review_set 的即時執行實例）
export const reviewGameSchema = pgTable('review_game', {
  id: serial('id').primaryKey(),
  reviewSetId: integer('review_set_id')
    .notNull()
    .references(() => reviewSetSchema.id, { onDelete: 'cascade' }),
  hostUserId: text('host_user_id').notNull(), // Clerk userId
  gamePin: text('game_pin').notNull().unique(),
  status: reviewGameStatusEnum('status').default('lobby').notNull(),
  // 目前階段起始時間 + 目標秒數：只給前端算倒數顯示用，不驅動伺服器自動切換階段
  phaseStartedAt: timestamp('phase_started_at', { mode: 'date' }),
  phaseDurationSec: integer('phase_duration_sec'),
  // reviewing 回合實際起訖時間（用來算速度加成；離開 reviewing 後 phaseStartedAt
  // 會被下個階段覆寫，所以另外存一份）
  reviewingStartedAt: timestamp('reviewing_started_at', { mode: 'date' }),
  reviewingEndedAt: timestamp('reviewing_ended_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  endedAt: timestamp('ended_at', { mode: 'date' }),
});

export const reviewTeamSchema = pgTable('review_team', {
  id: serial('id').primaryKey(),
  gameId: integer('game_id')
    .notNull()
    .references(() => reviewGameSchema.id, { onDelete: 'cascade' }),
  teamName: text('team_name').notNull(), // 「第 1 組」
  // 目前當選的隊長，只存現況不記錄異動歷史；team_forming 分組完成時預設填
  // 最早加入該組的成員，之後隨組內即時多數決投票結果更新
  // 前向參照尚未定義的 reviewPlayerSchema，型別上需要顯式標註 AnyPgColumn
  // 回傳型別，否則 TS 會因為兩表互相參照而卡在循環推論，炸出 implicit any
  // （比照上方 quizSchema.forkedFromId 自我參照的既有寫法）
  leaderId: integer('leader_id')
    // eslint-disable-next-line ts/no-use-before-define
    .references((): AnyPgColumn => reviewPlayerSchema.id, { onDelete: 'set null' }),
  // 三段分數各自存欄位（而非只存加總），讓 results 報表可以直接讀，不用在
  // 顯示層重算一次公式（避免兩處公式分岔）；score 永遠等於三者加總
  accuracyScore: integer('accuracy_score').default(0).notNull(),
  speedBonus: integer('speed_bonus').default(0).notNull(),
  voteBonus: integer('vote_bonus').default(0).notNull(),
  score: integer('score').default(0).notNull(),
});

export const reviewPlayerSchema = pgTable(
  'review_player',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => reviewGameSchema.id, { onDelete: 'cascade' }),
    teamId: integer('team_id') // team_forming 前為 null
      .references(() => reviewTeamSchema.id, { onDelete: 'set null' }),
    nickname: text('nickname').notNull(),
    playerToken: text('player_token').notNull(),
    lastSeenAt: timestamp('last_seen_at', { mode: 'date' }).defaultNow().notNull(),
    joinedAt: timestamp('joined_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    gameNicknameIdx: uniqueIndex('review_player_game_nickname_idx').on(
      table.gameId,
      table.nickname,
    ),
    playerTokenIdx: uniqueIndex('review_player_token_idx').on(table.playerToken),
  }),
);

// 每位學生對每則範例答案的評分 + 可選短評（短評併進此表，不另開標註表）
export const reviewScoreSchema = pgTable(
  'review_score',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => reviewPlayerSchema.id, { onDelete: 'cascade' }),
    sampleId: integer('sample_id')
      .notNull()
      .references(() => reviewSampleSchema.id, { onDelete: 'cascade' }),
    // rubric 題型才有意義；其他題型一律存 0，實際作答放 responseData
    correctness: integer('correctness').default(0).notNull(),
    completeness: integer('completeness').default(0).notNull(),
    clarity: integer('clarity').default(0).notNull(),
    creativity: integer('creativity').default(0).notNull(),
    // 非 rubric 題型的學生作答（形狀由 modes/<mode>.ts 的 responseSchema 定義）
    responseData: jsonb('response_data').$type<unknown>(),
    comment: text('comment'), // 短評，選填，Zod schema 限 200 字
    submittedAt: timestamp('submitted_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    playerSampleIdx: uniqueIndex('review_score_player_sample_idx').on(
      table.playerId,
      table.sampleId,
    ),
  }),
);

// 每組最終的延伸創作答案（1 組 1 筆）。只有目前隊長能寫入，submittedAt
// 非 null 代表已鎖定，不能再改
export const reviewSubmissionSchema = pgTable('review_submission', {
  id: serial('id').primaryKey(),
  teamId: integer('team_id')
    .notNull()
    .unique()
    .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
  content: text('content').default('').notNull(),
  lastEditedByPlayerId: integer('last_edited_by_player_id')
    .references(() => reviewPlayerSchema.id, { onDelete: 'set null' }),
  submittedAt: timestamp('submitted_at', { mode: 'date' }), // null = 隊長尚未明確送出
  autoSubmitted: boolean('auto_submitted').default(false).notNull(), // true = 老師推進階段時系統代送
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
});

// 共創階段每次自動存檔留一筆記錄，只為了讓老師事後看到「誰有動手」，
// 不記內容差異、不做版本回溯，純粹是編輯事件日誌
export const reviewSubmissionEditSchema = pgTable('review_submission_edit', {
  id: serial('id').primaryKey(),
  teamId: integer('team_id')
    .notNull()
    .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
  playerId: integer('player_id')
    .notNull()
    .references(() => reviewPlayerSchema.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// 每位組員自己的獨立草稿（取代原本「1 組 1 筆」的共用文字框，互不覆蓋）
export const reviewDraftSchema = pgTable(
  'review_draft',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => reviewPlayerSchema.id, { onDelete: 'cascade' }),
    content: text('content').default('').notNull(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    teamPlayerIdx: uniqueIndex('review_draft_team_player_idx').on(table.teamId, table.playerId),
  }),
);

// 組內互投隊長，可改投（同一 voter 再投一次會覆蓋原本的票）
export const reviewLeaderVoteSchema = pgTable(
  'review_leader_vote',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
    voterPlayerId: integer('voter_player_id')
      .notNull()
      .references(() => reviewPlayerSchema.id, { onDelete: 'cascade' }),
    votedForPlayerId: integer('voted_for_player_id')
      .notNull()
      .references(() => reviewPlayerSchema.id, { onDelete: 'cascade' }),
    updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    teamVoterIdx: uniqueIndex('review_leader_vote_team_voter_idx').on(table.teamId, table.voterPlayerId),
  }),
);

// 創作回合結束後，組間互投最佳創意答案（禁投自己組，app 層驗證）
export const reviewVoteSchema = pgTable(
  'review_vote',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => reviewGameSchema.id, { onDelete: 'cascade' }),
    voterTeamId: integer('voter_team_id')
      .notNull()
      .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
    votedForTeamId: integer('voted_for_team_id')
      .notNull()
      .references(() => reviewTeamSchema.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    oneVotePerTeamIdx: uniqueIndex('review_vote_game_voter_idx').on(
      table.gameId,
      table.voterTeamId,
    ),
  }),
);

export const todoSchema = pgTable('todo', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

// ==================== 適性學習（Adaptive Learning）====================
// 動態診斷、差異化派案：BKT 精熟度引擎＋卡關補強課文（引擎在 src/libs/adaptive/）
// 老師建立「適性練習」取得分享連結；學生免登入，輸入姓名＋學號即可開始，
// 進度以（practiceId, studentKey）持久化，下次輸入同學號自動續學。

export const adaptivePracticeSchema = pgTable('adaptive_practice', {
  id: serial('id').primaryKey(),
  ownerId: text('owner_id').notNull(), // Clerk user ID（建立練習的老師）
  subjectId: text('subject_id').notNull(), // 學科 id：cpp / python / calculus（見 libs/adaptive/subjects）
  title: text('title').notNull(),
  accessCode: text('access_code').unique().notNull(), // 8 碼隨機英數，學生連結用（防猜測）
  // 驗證模式（沿用一般測驗 preventLeave 命名）：開啟後學生端偵測切換分頁／離開頁面，
  // 次數累計在 adaptive_student_state.leave_count，與防 AI 代答標記一起顯示在班級儀表板。
  // 預設關閉＝學習模式，既有練習與連結行為不變。
  preventLeave: boolean('prevent_leave').default(false).notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

export const adaptiveStudentStateSchema = pgTable(
  'adaptive_student_state',
  {
    id: serial('id').primaryKey(),
    practiceId: integer('practice_id')
      .notNull()
      .references(() => adaptivePracticeSchema.id, { onDelete: 'cascade' }),
    studentKey: text('student_key').notNull(), // 學號／座號（免登入，同一練習內唯一）
    displayName: text('display_name').notNull(), // 學生姓名（首次進入時填寫）
    // BKT 引擎狀態（沿用 edtech MVP 的序列化格式：Map/Set → JSONB 物件/陣列）
    knowledge: jsonb('knowledge')
      .notNull()
      .$type<Record<string, { mastery: number; targetDifficulty: number; attempts: number }>>(),
    answeredItemIds: jsonb('answered_item_ids').notNull().$type<string[]>(),
    // 每題累計答錯次數（key = itemId），用於「弱點概念卡」取全班錯最多的前3題
    itemWrongCounts: jsonb('item_wrong_counts').notNull().default({}).$type<Record<string, number>>(),
    // 防 AI 代答（見 src/libs/aiSuspicion.ts accumulateAnswerSuspicion）：累計秒答題數與標記理由
    fastAnswerCount: integer('fast_answer_count').default(0).notNull(),
    aiSuspectReasons: text('ai_suspect_reasons').array().$type<string[]>().notNull().default(sql`'{}'::text[]`),
    // 驗證模式（practice.preventLeave 開啟時）累計離開頁面次數：
    // 學生端逐題送出時夾帶新增次數，伺服器累加；學習模式恆為 0
    leaveCount: integer('leave_count').default(0).notNull(),
    // 導師層狀態（見 src/libs/adaptive/tutor.ts TutorState）：各知識點的卡關回合
    // （連錯次數、作答數、卡關標記）、待讀補強課文與劃線問答、目前派出的題目與提示層數。
    // 舊版存在伺服器記憶體，Vercel 多台機器／冷啟動會遺失，改存這裡。
    tutorState: jsonb('tutor_state').notNull().default({}).$type<Record<string, unknown>>(),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => {
    return {
      // 同一練習內一個學號一筆狀態（upsert 依此鍵）
      practiceStudentIdx: uniqueIndex('adaptive_state_practice_student_idx').on(
        table.practiceId,
        table.studentKey,
      ),
    };
  },
);

export const adaptiveEventSchema = pgTable(
  'adaptive_event',
  {
    id: serial('id').primaryKey(),
    practiceId: integer('practice_id')
      .notNull()
      .references(() => adaptivePracticeSchema.id, { onDelete: 'cascade' }),
    studentKey: text('student_key').notNull(),
    displayName: text('display_name').notNull(), // 反正規化存姓名，時間軸不用 join
    eventType: text('event_type').notNull(), // remedial_lesson_dispatched / annotation_added / lesson_completed / knowledge_mastered / course_completed
    knowledgeId: text('knowledge_id'),
    detail: text('detail'),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => {
    return {
      // 教師儀表板時間軸：依練習查最新事件
      practiceCreatedIdx: index('adaptive_event_practice_created_idx').on(
        table.practiceId,
        table.createdAt,
      ),
    };
  },
);

// AI 同概念變化題：學生把某知識點的題目都做過仍未精熟時，產生「換數字／換情境」的新題，
// 以練習為單位共用（同班同學之後也能派到），避免重派看過答案的舊題。
export const adaptiveItemVariantSchema = pgTable(
  'adaptive_item_variant',
  {
    id: serial('id').primaryKey(),
    practiceId: integer('practice_id')
      .notNull()
      .references(() => adaptivePracticeSchema.id, { onDelete: 'cascade' }),
    knowledgeId: text('knowledge_id').notNull(),
    sourceItemId: text('source_item_id').notNull(), // 依哪一題變化而來
    item: jsonb('item').notNull().$type<{
      prompt: string;
      options: string[];
      answerIndex: number;
      explanation?: string;
      difficulty: number;
    }>(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    practiceKnowledgeIdx: index('adaptive_item_variant_practice_knowledge_idx').on(
      table.practiceId,
      table.knowledgeId,
    ),
  }),
);

// 老師自建學科（AI 生成）：知識圖譜＋題庫＋導師風格整包存 JSONB。
// 內建學科（cpp/python/calculus）在程式碼裡；自建學科的 practice.subject_id 存 "db:<id>"。
export const adaptiveSubjectSchema = pgTable(
  'adaptive_subject',
  {
    id: serial('id').primaryKey(),
    ownerId: text('owner_id').notNull(), // Clerk user ID（建立學科的老師）
    name: text('name').notNull(), // 學科顯示名稱（AI 取名，例如「二次函數」）
    sourceTopic: text('source_topic').notNull(), // 老師輸入的主題（重生成／追溯用）
    graph: jsonb('graph').notNull().$type<{
      nodes: {
        id: string;
        name: string;
        prerequisites: string[];
        videoRef?: { videoId: string; startSec: number; endSec: number }; // YouTube 匯入才有值：該知識點對應的來源影片關鍵片段
      }[];
    }>(),
    itemBank: jsonb('item_bank').notNull().$type<{
      items: {
        id: string;
        knowledgeId: string;
        difficulty: number;
        prompt: string;
        options: string[];
        answerIndex: number;
        explanation?: string;
        bloomLevel?: '記憶' | '理解' | '應用' | '分析' | '評鑑' | '創造'; // YouTube 匯入才有值：Bloom's Taxonomy 認知層次
      }[];
    }>(),
    tutor: jsonb('tutor').notNull().$type<{
      lessonExampleRule: string;
      formatRule: string;
    }>(),
    archivedAt: timestamp('archived_at', { mode: 'date' }), // null = 未封存；封存後從「建立新練習」下拉選單消失，但既有練習不受影響
    pinned: boolean('pinned').default(false).notNull(), // 釘選：下拉選單與管理頁排最前面
    // 草稿/發佈狀態：預設 published 讓既有文字/檔案模式行為不變；只有 YouTube 匯入會明確寫入 draft
    status: text('status').$type<'draft' | 'published'>().default('published').notNull(),
    sourceUrls: jsonb('source_urls').$type<string[]>(), // YouTube 匯入的來源影片網址；其餘模式維持 null
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    // status 限定兩態（用 text + CHECK，避免 PG enum 加新值要 ALTER TYPE 的痛，比照 quizSchema.visibility 既有寫法）
    statusCheck: check(
      'adaptive_subject_status_check',
      sql`${table.status} IN ('draft', 'published')`,
    ),
  }),
);

// 課前重點摘要講義快取：以 subjectId 字串為 key。內建學科（'cpp' 等，程式碼常數、無 DB row）
// 與自建學科（'db:<id>'）統一存這張表，不動 adaptive_subject 表。
export const adaptiveSubjectSummarySchema = pgTable('adaptive_subject_summary', {
  subjectId: text('subject_id').primaryKey(),
  markdown: text('markdown').notNull(),
  generatedAt: timestamp('generated_at', { mode: 'date' }).defaultNow().notNull(),
});

// 匯出成靜態練習頁時「產生分享連結」的歷史記錄：老師按一次產生一筆，
// 之後開 Dialog 能回頭查之前產生過的連結（不做刪除/下架，見設計討論 YAGNI）。
// Blob 檔案本身不會因為刪這筆記錄而跟著被刪，純粹是連結的查詢索引。
export const practicePageShareSchema = pgTable(
  'practice_page_share',
  {
    id: serial('id').primaryKey(),
    quizId: integer('quiz_id')
      .notNull()
      .references(() => quizSchema.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id').notNull(), // Clerk userId，比照 quizSchema.ownerId
    url: text('url').notNull(), // Vercel Blob 公開網址
    questionRange: text('question_range').notNull(), // 例如 "1-20"
    // 'choice' = 單選/是非題練習頁、'fillblank' = 填空題練習頁。
    // 兩種練習頁的歷史記錄查詢各自依這個欄位過濾，避免混在一起顯示。
    kind: text('kind').notNull().default('choice'),
    // 學生「確認送出」時 server 重算分數用的答案表（見 lib/practicePageSubmission.ts PracticePageAnswerKey）。
    // 產生/更新分享連結時跟 HTML 同一份題目資料一起寫入；加這欄之前產生的舊連結為 null → 送出 API 回 409。
    answerKey: jsonb('answer_key').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    quizIdIdx: index('practice_page_share_quiz_id_idx').on(table.quizId),
  }),
);

// 練習頁線上分享版「確認送出」的學生成績：班級/姓名由學生自填（免登入、不驗證身分），
// 分數由 server 依 practice_page_share.answer_key 重算（填空題的看答案次數為 client 回報）。
// 同一份練習頁同一個 session（頁面開啟時產生的隨機 UUID）只收一筆，重送回傳同一筆的結果連結。
// result_token 是唯讀結果頁網址的不可猜憑證（學生貼到 Google Classroom 繳交用）。
export const practicePageSubmissionSchema = pgTable(
  'practice_page_submission',
  {
    id: serial('id').primaryKey(),
    shareId: integer('share_id')
      .notNull()
      .references(() => practicePageShareSchema.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    className: text('class_name').notNull(),
    studentName: text('student_name').notNull(),
    score: integer('score').notNull(),
    maxScore: integer('max_score').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull(), // 逐題對錯（lib/practicePageSubmission.ts SubmissionDetail）
    resultToken: text('result_token').notNull(),
    durationSec: integer('duration_sec'), // 防 AI 代答：開頁到送出秒數（舊資料為 null）
    aiSuspectReasons: text('ai_suspect_reasons').array().$type<string[]>().notNull().default(sql`'{}'::text[]`), // 見 src/libs/aiSuspicion.ts
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    shareSessionUnique: uniqueIndex('practice_page_submission_share_session_idx').on(table.shareId, table.sessionId),
    resultTokenUnique: uniqueIndex('practice_page_submission_result_token_idx').on(table.resultToken),
    shareCreatedIdx: index('practice_page_submission_share_created_idx').on(table.shareId, table.createdAt),
  }),
);

// 靜態練習頁（/api/p/[id]）匿名作答事件：學生免登入，不存 IP / cookie / 任何個資，
// sessionId 是頁面每次開啟時在瀏覽器記憶體產生的隨機 UUID。
// type 用 text + CHECK（比照 adaptive_subject.status，避免 PG enum 加值要 ALTER TYPE）；
// question_index / question_id 拉成獨立欄位方便聚合，其餘欄位放 payload jsonb。
export const practicePageEventSchema = pgTable(
  'practice_page_event',
  {
    id: serial('id').primaryKey(),
    shareId: integer('share_id')
      .notNull()
      .references(() => practicePageShareSchema.id, { onDelete: 'cascade' }),
    quizId: integer('quiz_id')
      .notNull()
      .references(() => quizSchema.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    type: text('type').notNull(), // session_start | answer | complete | profile
    questionIndex: integer('question_index'), // 只有 answer 事件有值（0-based，練習頁內題序）
    questionId: integer('question_id'), // answer 事件對應的 question.id（舊版匯出沒有）；刻意不設 FK，題目刪了統計照留
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    shareCreatedIdx: index('practice_page_event_share_created_idx').on(table.shareId, table.createdAt),
    shareSessionIdx: index('practice_page_event_share_session_idx').on(table.shareId, table.sessionId),
    typeCheck: check(
      'practice_page_event_type_check',
      sql`${table.type} IN ('session_start', 'answer', 'complete', 'profile')`,
    ),
  }),
);

// 練習頁結束畫面「留 email」名單：只存 email + 同意時間 + sessionId + shareId，
// 不收姓名/學校/電話。同一份練習頁同一個 email 只留一筆（unique）。
export const practicePageLeadSchema = pgTable(
  'practice_page_lead',
  {
    id: serial('id').primaryKey(),
    shareId: integer('share_id')
      .notNull()
      .references(() => practicePageShareSchema.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    email: text('email').notNull(),
    consentAt: timestamp('consent_at', { mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    shareEmailUnique: uniqueIndex('practice_page_lead_share_email_idx').on(table.shareId, table.email),
  }),
);

// ==================== 實作模擬（Simulator，第一個是 hdfix3 電腦硬體裝修丙級）====================
// 老師建立「實作模擬」（練習 / 測驗模式）取得 8 碼分享連結；學生免登入，輸入姓名＋學號＋崗位作答。
// 型別與成績解析在 src/libs/sim/。sim_kind / mode 用 text + CHECK（比照 adaptive_subject.status）。
export const simPracticeSchema = pgTable(
  'sim_practice',
  {
    id: serial('id').primaryKey(),
    ownerId: text('owner_id').notNull(), // Clerk userId（建立的老師）
    simKind: text('sim_kind').$type<'hdfix3'>().default('hdfix3').notNull(), // 模擬器種類，之後可擴充
    mode: text('mode').$type<'practice' | 'exam'>().notNull(), // practice = 有步驟教學與參考答案；exam = 無解答、交卷
    title: text('title').notNull(),
    accessCode: text('access_code').unique().notNull(), // 8 碼隨機英數，學生連結用（防猜測）
    spec: jsonb('spec').$type<Record<string, unknown>>(), // 監評指定內容：覆蓋 hdfix3 DEF 的欄位；null = 用預設
    timeLimitMin: integer('time_limit_min'), // 限時（分鐘），null = 不限時
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    ownerIdx: index('sim_practice_owner_idx').on(table.ownerId),
    simKindCheck: check('sim_practice_sim_kind_check', sql`${table.simKind} IN ('hdfix3')`),
    modeCheck: check('sim_practice_mode_check', sql`${table.mode} IN ('practice', 'exam')`),
  }),
);

// 學生成績：exam 每次交卷新增一筆（attempt_no 遞增、is_final=true）；
// practice 每位學生只有一筆（attempt_no=1、is_final=false），每通過一題 upsert 最新進度。
// score 由 server 依 items 重算（src/libs/sim/result.ts computeSimScore）。
export const simSubmissionSchema = pgTable(
  'sim_submission',
  {
    id: serial('id').primaryKey(),
    practiceId: integer('practice_id')
      .notNull()
      .references(() => simPracticeSchema.id, { onDelete: 'cascade' }),
    studentKey: text('student_key').notNull(), // 學號
    displayName: text('display_name').notNull(),
    seat: text('seat').notNull(), // 崗位號碼 "01"~"24"
    attemptNo: integer('attempt_no').notNull(),
    isFinal: boolean('is_final').notNull(),
    startedAt: timestamp('started_at', { mode: 'date' }).notNull(),
    submittedAt: timestamp('submitted_at', { mode: 'date' }).notNull(),
    durationSec: integer('duration_sec').notNull(),
    score: integer('score').notNull(),
    items: jsonb('items').$type<SimItems>().notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => ({
    practiceStudentAttemptIdx: uniqueIndex('sim_submission_practice_student_attempt_idx').on(
      table.practiceId,
      table.studentKey,
      table.attemptNo,
    ),
    practiceSubmittedIdx: index('sim_submission_practice_submitted_idx').on(table.practiceId, table.submittedAt),
  }),
);

// ---------- rate limit ----------
// 公開（免登入）AI 端點的固定視窗限流計數器。不另外接 Redis，直接用 Postgres 原子 upsert。
// key = `${bucket}:${ip}:${windowStart}`，視窗過期後由 src/libs/rateLimit.ts 不定期清除。
export const rateLimitSchema = pgTable('rate_limit', {
  key: text('key').primaryKey(),
  count: integer('count').default(0).notNull(),
  expiresAt: timestamp('expires_at', { mode: 'date' }).notNull(),
}, table => ({
  expiresAtIdx: index('rate_limit_expires_at_idx').on(table.expiresAt),
}));
