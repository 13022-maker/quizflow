# CLAUDE.md - QuizFlow 專案規則手冊

This file provides guidance to Claude Code when working with code in this repository.

## Design
Use `.claude/design-systems/linear-app/DESIGN.md` as the active design system for all UI work.

## 專案簡介
QuizFlow 是專為**台灣老師**設計的 AI 測驗 SaaS 平台。
老師可快速上傳 PDF（或其他素材），AI 自動生成高品質測驗題，發佈分享連結，讓學生**無需登入**即可作答，系統自動批改並顯示成績與詳解。

## 每次啟動請先做
1. 確認目前在 ~/quizflow-A 目錄
2. 確認在 main 分支：git branch
3. 確認有無未 commit 的改動：git status
4. 回報目前待辦事項（來自本文件底部的 TODO 清

**核心價值**：讓老師大幅節省出題時間，生成題目品質需達到或超越 MagicSchool / Eduaide 水準（正確性高、無幻覺、來源可追溯、難度均勻）。

**目標用戶**：中小學、大學老師、補習班、線上課程創作者。

## 技術架構
- **Framework**: Next.js 14+ App Router + TypeScript (Strict Mode)
- **Auth**: Clerk（已移除 Clerk Organization，所有資源以 Clerk `userId` 為單位，`ownerId = userId`；見 `src/libs/Plan.ts`）
- **Database**: Drizzle ORM + PostgreSQL（本地開發用 PGlite in-memory）
- **UI**: Tailwind CSS + Shadcn UI（基於 Radix primitives）
- **i18n**: next-intl（預設 `zh` 繁體中文，支援 `en`、`ja`）
- **AI 出題**: Gemini 2.5 Flash 為主；付費方案首選 Claude，備援 Grok → OpenAI（統一入口 `src/lib/ai/textModel.ts`，詳見下方「模型指定」）
- **其他**: Zod 驗證、Playwright 測試

## 專案結構重點
```
src/
├── app/
│   ├── api/ai/          # AI 相關 API Route（analyze-weak-points、analyze-class-performance 等）
│   ├── [locale]/(auth)/ # 需登入頁面（dashboard、quiz editor、results）
│   └── [locale]/(unauth)/quiz/[quizId]/ # 學生公開作答頁
├── features/
│   ├── quiz/            # QuizTaker、QuizEditor、ResultsResponseTable、ClassAIAnalysis
│   └── dashboard/       # TitleBar、MessageState、DashboardHeader
├── components/
│   └── onboarding/      # OnboardingSteps（新手引導）
├── lib/ai/              # 共用 AI 邏輯（textModel.ts provider 分流、prompt 規則片段）
├── models/Schema.ts     # Drizzle 所有資料表定義
├── actions/             # Server Actions（quizActions、questionActions、responseActions）
└── locales/             # zh.json / en.json / ja.json
```

## 常用指令
```bash
npm run dev                    # 啟動開發伺服器
npm run build                  # 正式建置
npm run lint                   # ESLint 檢查
npm run check-types            # TypeScript 型別檢查
npm run test                   # 執行測試

# 資料庫相關
npm run db:generate            # 生成 migration（修改 Schema 後必須執行）
npm run db:migrate             # 執行 migration
npm run db:studio              # 開啟 Drizzle Studio
```

## 絕對開發規則（MUST / MUST NOT）

**語言**
- UI 文字、錯誤訊息、程式碼註解一律使用**繁體中文**
- 變數名稱、函式名稱、路由、檔案名稱一律使用**英文**（camelCase 或 kebab-case）

**Server Actions**
- 所有寫入操作必須透過 Server Action
- 必須先驗證 `userId`（`auth()`），使用 Zod 進行嚴格輸入驗證

**i18n**
- 新增任何翻譯 key，**必須**同時更新 `src/locales/zh.json`、`src/locales/en.json` 與 `src/locales/ja.json`（`src/locales/locales.test.ts` 會檢查三語 key 對齊）

**資料庫**
- 修改 `src/models/Schema.ts` 後，**必須**執行 `npm run db:generate` 並 commit migration
- `db:generate` 產生的檔名是 drizzle-kit 預設格式（例如 `0050_lovely_fat_cobra.sql`），但 pre-commit hook 規定 migration 檔名必須是 `YYYYMMDD_name.sql` 或 `YYYYMMDD_HHMM_name.sql`，不符合會擋 commit。**每次 `db:generate` 後要手動重新命名**：
  1. `.sql` 檔：`migrations/0050_xxx.sql` → `migrations/20261008_practice_page_share.sql`
  2. 對應的 snapshot：`migrations/meta/0050_snapshot.json` → `migrations/meta/20261008_practice_page_share_snapshot.json`
  3. `migrations/meta/_journal.json` 裡該筆記錄的 `"tag"` 欄位同步改成新檔名（不含副檔名）
  4. 改完跑一次 `npm run db:generate` 確認顯示「No schema changes, nothing to migrate」，代表 drizzle-kit 認得重新命名後的狀態

**安全性**
- 絕對禁止在 Client Component 直接呼叫 AI 服務（Gemini / Claude / Grok / OpenAI）
- 必須走 Server Action 或 API Route

**API Routes**
- 所有 API Route 最頂端加 `export const runtime = 'nodejs'`
- 所有回應使用 `NextResponse.json()`

## Engineering Skills（強制流程）

本專案已安裝 3 個方法論 skill，位於 skills 目錄。以下情境**必須**先呼叫對應 skill，再動手：

### `systematic-debugging`
遇到**任何** bug / test 失敗 / build 失敗 / 非預期行為時，先跑此 skill 的四階段，**禁止**未找到 root cause 就提 fix。
QuizFlow 專屬觸發：
- production 的 Server Components render error（提交流程）→ 先照 Phase 1 抓 Vercel logs（Observability → Logs → Error filter）定位是哪一層，再談修法
- 多層系統(API → scoring → Neon)出錯 → 用 `root-cause-tracing.md` 往回追資料流,別在症狀點修
- 同一問題修 3 次以上還在跳 → 停,依 Phase 4.5 質疑架構,不要修第 4 次

### `test-driven-development`
實作**任何** feature / bugfix 前,先寫會失敗的 test 並親眼看它 red,再寫最小 code 轉 green。
QuizFlow 專屬觸發:
- Fork API(Phase 1 Commit 2)→ 仿 `src/libs/scoring.ts` 的 19-test 模式,test-first
- 動到 `src/libs/scoring.ts`(protected)→ 一律先補/跑 test
- 寫 test 時讀 `writing-good-tests.md`:期望值用 hand-derived literal,不要用被測 code 自己算;斷言真實行為,不要斷言 mock

### `verification-before-completion`
在宣稱「完成 / 修好 / pass」**之前**,一定要在當下這則訊息裡跑過驗證指令並貼出輸出。
QuizFlow 專屬觸發:
- 對應你的 "you run, I verify" 與 checkpoint verification gate:我(agent)宣稱前先列出「哪個指令能證明」,你跑完貼 output,確認 0 failures 才算數
- commit / PR / 進下一個 checkpoint 前,build + type check + lint + test 四項都要有 fresh 輸出證據
- subagent 回報 success 不採信,要看 VCS diff 驗證

> 三個 skill 會互相呼叫:debugging 的 Phase 4 會要求先寫 failing test(→ TDD),
> 修完宣稱成功前會要求驗證(→ verification)。維持這個鏈,不要單獨跳過任一環。

## AI 出題核心規則（最重要部分）

Free 方案**可以**使用 AI 出題，有每月額度：每月 30 次（`src/utils/AppConfig.ts` 的 `aiQuota`；PR #107 由 10 改為 30，merge 前 main 仍為 10），最多建立 10 份測驗（`website: 10`）。Pro／學校方案與 30 天 Pro 試用中的帳號 AI 無限次（`isProOrAbove`）。

**模型指定**
- 統一入口 `generateAIText()`（`src/lib/ai/textModel.ts`）分流：
  - 付費（`isProOrAbove`，含試用中）且有 `ANTHROPIC_API_KEY` → Claude 優先，失敗 fallback Gemini
  - 免費／未登入／學生端 → 直接 Gemini，**永遠不會用到 Claude**（成本閘門，PR #106）
  - Gemini 失敗 → Grok（`grok-4-fast`，`api.x.ai`）→ 最後 OpenAI（`gpt-4o-mini`）
  - 每個 provider 另有帳號 key pool（`*_API_KEY_BACKUP`，逗號分隔）
- Gemini 模型：`gemini-2.5-flash`（`generate-questions`、`generate-from-file` 等出題 route 預設）
- Claude 模型 id：
  - `claude-sonnet-4-6`：`generateAIText` 預設，涵蓋出題、簡答批改、弱點分析、班級建議
  - `claude-opus-4-8`：適性學習科目生成（`src/libs/adaptive/`，開 adaptive thinking）
- 語音合成：OpenAI `tts-1`；客語走 Google Translate TTS（`/api/ai/tts`）
- 共用 AI 邏輯放在 `src/lib/ai/`；各功能的 API route 在 `src/app/api/ai/`，適性學習在 `src/libs/adaptive/`

**生成輸出格式（標準 JSON Schema）**
每題必須包含以下欄位：
```ts
{
  question: string;
  type: "multiple-choice" | "true-false" | "short-answer" | "fill-in-blank";
  options?: string[];
  correct_answer: string | number | boolean;
  explanation: string;
  source_page?: number;            // 來源 PDF 頁碼（強制追溯）
  difficulty: 1 | 2 | 3 | 4 | 5; // 1 最簡單，5 最難
  rubric: {                        // 評分機制
    correctness: number;           // 0–5
    completeness: number;
    clarity: number;
    teachingValue: number;
    total: number;
  };
}
```

**多模態提示規則（Gemini / Claude）**
- 先放置圖片／PDF 等多模態內容，再接文字指令（`textModel.ts` 的 `buildClaudeMediaBlocks` / `buildGeminiMediaParts` 已照此順序組裝）
- 明確要求輸出結構化 JSON，包含題目、選項、正確答案、解析
- Gemini 端關閉 thinking 讓 token 全給輸出；Claude Opus 4.8 需以 `claudeThinking: true` 開 adaptive thinking

**提示詞管理**
- 共用的 prompt 規則片段放在 `src/lib/ai/`（如 `singleAnswerPrompt.ts`、`codeSnippetPrompt.ts`、`lessonPrepPromptBuilder.ts`），各功能主 prompt 寫在各自的 route（例如 `generate-questions/route.ts` 的 `FRAMEWORK_PROMPTS`）；不存在 `src/lib/ai/prompts.ts`

## 重要設定檔

| 檔案 | 用途 |
|------|------|
| `src/utils/AppConfig.ts` | 定價方案、功能限制、語系設定 |
| `src/libs/Env.ts` | 環境變數驗證（Zod） |
| `src/models/Schema.ts` | Drizzle 所有資料表定義 |
| `src/locales/zh.json` | 主要翻譯檔（繁體中文） |
| `src/lib/ai/` | AI provider 分流（`textModel.ts`）與共用 prompt 規則 |

## 環境變數（開發環境）
開發時只需 `.env.local`，`DATABASE_URL` 可省略（自動使用 PGlite）：
```env
CLERK_SECRET_KEY=
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
STRIPE_SECRET_KEY=any_fake_value
# GEMINI_API_KEY= （AI 出題主力；免費用戶與學生端只走 Gemini）
# ANTHROPIC_API_KEY= （付費方案首選 Claude；未設則全部走 Gemini）
# GROK_API_KEY= （Gemini 失敗時的備援，可省略）
# OPENAI_API_KEY= （TTS 語音 + 最後一道 AI 備援）
# YOUTUBE_API_KEY= （適性學習「搜尋教學影片」需要，Google Cloud Console 啟用 YouTube Data API v3
#   後建立；未設則「搜尋影片」入口整個隱藏，不影響 YouTube 匯入既有的貼網址流程）
```

## 已修復的問題（Bug Fix 記錄）

- **PDF 上傳限制**：大 PDF（>4.5MB）不阻擋，顯示黃色警告並讓用戶選頁數範圍，前端用 pdf-lib 裁切後再上傳
- **是非題作答**：DB 無 options 時自動補上 `[{id:'tf-true',text:'正確'},{id:'tf-false',text:'錯誤'}]`
- **AI 匯入後題目列表不更新**：`QuizEditor` 的 `useState(initialQuestions)` 不會隨 prop 更新，加 `useEffect` 同步 `initialQuestions → questions` state
- **講義匯入正確答案空白**：`handleFileImport` 的 MC 答案匹配只做 text 比對，AI 回傳字母（"A"）永遠不符。加入 letter-based 匹配（`answer.toLowerCase() → option.id`）
- **quiz submission Server Action**：answers key 明確轉為 string（`String(key)`），確保序列化正確
- **Vercel API Route timeout**：AI 出題 route 需加 `export const maxDuration = 60`
- **.next 快取損壞**：修復方式 `rm -rf .next && npm run dev`
- **手機版 PDF 頁數範圍選擇器**：flex 不 wrap 在 375px 溢出，改 `flex-wrap` + 調整 padding
- **程式題缺程式碼**：出題 prompt 從沒要求附程式碼又規定「不要 markdown」，AI 出「下列程式的輸出為何？」卻不給程式碼。修法：各出題 prompt 加 `buildCodeSnippetRule()`（`src/lib/ai/codeSnippetPrompt.ts`），程式碼一律以 ```lang 圍欄存在題目 body（不加 DB 欄位）；`ensureCodeSnippets()`（`src/lib/codeBlock.ts`）把 AI 放錯欄位的程式碼併回並偵測缺漏；顯示端一律用 `QuestionBody` 元件（等寬 `<pre><code>`，React escape 無 XSS），Word / 練習頁匯出同步支援
- **單選題出現兩個正解**：否定題幹（「下列何者不是網域名稱的一部分？」）AI 拿相鄰概念（URL 的「協定」）當干擾項，結果也成立。修法：各選擇題出題 prompt（generate-questions / from-file / from-url / regenerate / remedial / aiActions / 備課助手）串接 `buildSingleAnswerRule()`（`src/lib/ai/singleAnswerPrompt.ts`）：正解唯一、否定題幹干擾項須符合正向條件、選項用語精確、輸出前逐題自我檢查、explanation 說明各干擾項為何錯（無詳解欄位時傳 `explanationField: null`，不新增輸出欄位）

## 功能規格（已實作）

- **題型**：single_choice、multiple_choice、true_false、short_answer、ranking（排序題）
- **排序題（ranking）**：學生端用 `survey-react-ui` ranking widget（`next/dynamic` + `ssr:false` 動態載入），老師端輸入順序即正確答案，批改為全對才給分，學生端永遠強制打亂選項
- **AI quota**：免費版每月 30 次（PR #107，merge 前 main 為 10），Pro／學校方案無限；新帳號 30 天 Pro 試用期間也無限（`src/libs/trial.ts`，`TRIAL_DAYS = 30`）
- **AI 出題**：文字模式 + 檔案模式（PDF/圖片），支援 mc/tf/fill/short/rank 五種題型
- **快閃卡**（`FlashCard.tsx`）：3D 翻牌 + 進度追蹤
- **考試模式防作弊**：`quiz.preventLeave` boolean 控制；學生端 `beforeunload` 攔截 + `visibilitychange` 偵測切換分頁；`response.leaveCount` 記錄離開次數；老師成績頁顯示「⚠️ 離開 N 次」紅色標記 + CSV 匯出
- **測驗快速方案**：考試（隨機題✅/隨機選✅/顯解❌/防離✅）、練習（❌/❌/✅/❌）、複習（✅/✅/✅/❌），手動改 Toggle 自動取消方案選中。按鈕視覺：考試 `bg-gray-900`、練習 `bg-amber-400`、複習 `bg-blue-500`，未選中 `bg-white text-gray-500 border-2`
- **平均配分**：`distributePoints` server action，`Math.floor(100/N)` 每題基礎分，最後一題補足餘數至 100
- **分享頁面**（`ShareModal.tsx` 取代舊 `QRCodeModal`）：
  - 6 碼房間碼（`quiz.roomCode`，大寫英數 A-Z 0-9，UNIQUE，建立測驗時自動生成）
  - `GET /api/quiz/join?code=XXXXXX` → redirect 到 `/quiz/[accessCode]`
  - LINE 分享按鈕（LINE Social Plugins share URL，綠色 `#06C755`）
  - Google Classroom 分享按鈕（`classroom.google.com/share` URL）
  - 到期時間設定：`quiz.expiresAt`（TIMESTAMP nullable），快速選項 1h/24h/3天/7天/永不到期/自訂 datetime-local
  - 學生作答頁 + join API 檢查到期 → 過期顯示「此測驗已結束」
- **題目插入圖片**：URL 貼上 + Google 搜尋 + 預覽
- **錯題重做**：本機批改，不計入正式統計
- **老師成績報表**：可排序表格、CSV 匯出、前 3 難題、AI 班級建議

## 目前完成進度

### ✅ 已完成
- 品牌設定、多語支援（zh/en/ja）、定價方案
- 資料模型：quiz、question、response、answer + ai_usage
- 測驗 CRUD + 拖曳排序 + 平均配分（總分 100）
- 學生公開作答頁面（`/quiz/[accessCode]`）與自動批改
- AI 出題（文字提示 + PDF/圖片上傳，Gemini 2.5 Flash 為主、付費方案 Claude 優先，支援 5 種題型含排序題）
- AI 出題完成後自動把試卷主題接到預設標題後面（「AI 出題 4/26 - 光合作用」，≤7 字，僅當標題仍是預設 pattern 才覆寫，PR #49）
- AI 出題命題框架下拉選單（`src/components/quiz/AIQuizModal.tsx` select + `src/app/api/ai/generate-questions/route.ts` `FRAMEWORK_PROMPTS`），分組：
  - 108 課綱素養（國中／高中各 6 科）
  - PISA 國際素養、國中教育會考、Bloom 認知層次（記憶/理解/應用/分析/評鑑/創造）
  - CEFR 英文分級 A1-B2
  - **TOCFL 華語文（國家華語測驗推動工作委員會 SC-TOP）**：A1 萌芽 / A2 基礎 / B1 進階 / B2 高階 / C1 流利 / C2 精通，外加「TOCFL 8,000 詞表」全集詞彙運用題（PR #53）
  - 白名單 fallback：`FRAMEWORK_PROMPTS[framework] || ''`，未知 key 視為未指定，prompt 不變
- Dashboard 智慧首頁（統計卡片 + 最近測驗列表）
- 新手引導步驟（OnboardingSteps，localStorage 記錄）
- 學生成績頁 AI 弱點分析（`/api/ai/analyze-weak-points`）
- 錯題重做功能（本機批改，不計入統計）
- 老師成績報表：可排序表格、CSV 匯出（含離開次數）、前 3 難題、AI 班級建議
- AI 出題 quota 限制（Free 30 次/月〔PR #107〕，Pro 無限）
- Billing 方案頁面（用量顯示 + 方案比較表）
- 題目插入圖片功能（URL 貼上 + Google 搜尋 + 預覽）
- 是非題選項修復（自動補上預設「正確/錯誤」選項）
- 快閃卡複習模式（3D 翻牌 + 進度追蹤）
- 排序題（ranking）：survey-react-ui 拖拉排序，動態載入
- 考試模式防作弊（beforeunload + visibilitychange + leaveCount）
- 測驗快速方案（考試/練習/複習 一鍵套用，各色按鈕）
- 大 PDF 前端裁切上傳（pdf-lib client-side page trimming）
- 分享頁面強化（6 碼房間碼 + LINE + Google Classroom + 到期時間 + QR Code）
- 題庫市集科目／年級擴充（`src/utils/MarketplaceConfig.ts`，PR #54）：科目加「華語檢測」（配合 TOCFL 命題框架，給教華語的老師對應分類）、年級末尾加「不分級」（語言檢定／通識題庫不限學制用）；上架對話框與 `/marketplace` 篩選頁兩處 consumer 都動態 `.map()`，加常數即同步生效
- Paddle Billing 整合（sandbox smoke test 全通過）：
  - `/zh/pricing` 頁用 `components/pricing/PricingSection`，三方案 + 月/年切換
  - `POST /api/paddle/checkout` 建立 customer（含 try/catch），`useCheckout` hook 開 overlay
  - Webhook `/api/webhook`（已從 Clerk middleware 排除）處理 subscription.created/updated/activated/canceled/past_due/paused/resumed/trialing，以 `paddle_subscription_id` 原子 upsert
  - `sub.customData` 為 null 時用 `customer_id` 反查 `paddle_customer` 表取得 clerkUserId（關鍵 fix，有整合測試 `src/app/api/webhook/route.integration.test.ts` 守門）
  - 2026-11 production-ready：env 判斷集中在 `src/libs/paddleConfig.ts`（純函數）；Paddle SDK 改 lazy `getPaddle()`；checkout 只收 env 白名單 price（`INVALID_PRICE`）、缺 `PADDLE_API_KEY` 回 503 `PADDLE_NOT_CONFIGURED`；webhook 缺 secret 回 503；前端缺 client token / price ID 時按鈕顯示「即將開放」
  - `/dashboard/billing`：`UpgradeProButton`（月/年切換，取代舊 PR #32）+ `ManageSubscriptionButton` → `POST /api/paddle/portal`（Paddle Customer Portal：取消、換卡、收據）
  - 定價入口（navbar / footer / 首頁區塊 / dashboard nav「定價」/ `/pricing`）預設顯示；`NEXT_PUBLIC_PRICING_ENABLED=false` 為緊急 kill switch。`/pricing` 對所有訪客顯示完整方案（Paddle domain approval 要求），首頁區塊仍走 `getPricingVisibility`
  - `Plan.ts` 用 `pickEffectiveSubscription`：同用戶多筆訂閱時有效狀態優先、取最新，不再 `.limit(1)` 拿到任意一筆
- **Live Mode**（Kahoot 風格直播競賽 MVP）：6 碼 PIN 加入、老師主控 + 學生同步、Kahoot 式計分（500 底分 + 最多 500 速度加成）、即時排行榜
  - Realtime：**抽象 adapter 介面**（`src/services/live/realtimeAdapter.ts`）雙實作
    - Polling（預設）：setInterval + REST fetch，host 每 1.5s、player 每 2s
    - Ably（flag 啟用）：WebSocket tick-only，延遲 <200ms，設 `NEXT_PUBLIC_LIVE_REALTIME=ably` + `ABLY_API_KEY` 即切換
  - Schema：`live_game` / `live_player` / `live_answer`（`src/models/Schema.ts`）
  - 後端：`src/services/live/`（liveStore / scoring / types / realtimeAdapter / ablyAdapter / ablyServer / playerSession）+ `src/actions/liveActions.ts`
  - API：`/api/live/join`（學生加入）、`/api/live/[gameId]/host-state` + `.../player-state`（REST 權威來源）、`/api/live/[gameId]/answer`（學生提交）、`/api/live/ably-auth`（Ably token）
  - UI：`src/features/live/`（LiveHostLobby / LiveLeaderboard / LivePlayerJoin / LivePlayerQuestion + 2 個 Room container + hooks）
  - 路由：`/dashboard/live/host/[gameId]`（老師）、`/live/join` + `/live/play/[gameId]`（學生）
  - 入口：QuizEditor 頂部按鈕、QuizTableColumns 下拉選單
  - 本次 MVP 只支援 `single_choice` / `multiple_choice` / `true_false`；ranking / short_answer / listening 待後續
- **SwipeableFlashcard**（滑動式單字卡 UI）：
  - 元件 `src/components/flashcard/SwipeableFlashcard.tsx` + DB row → FlashcardData mapper（`src/lib/flashcard.ts`）
  - 三向滑動評分（左 = 重來、右 = 良好、上 = 簡單）+ 點擊翻牌 + 動畫飛出 + Undo 上一張
  - 預設按鈕模式（多數使用者較不熟滑動）；卡片下方可切到滑動模式
  - 字體隨字長動態縮放（英文 >10 字母縮 34px、>14 縮 26px、>18 縮 20px；中文同分級）+ `overflow-wrap:anywhere` 保險，避免長單字被卡片 `overflow-hidden` 裁掉
  - `langs` prop 控制要顯示的語言 tab；目前帶 `['zh', 'en']`，客語暫時隱藏，等之後跟閩南語一起做
  - TTS 串既有 `/api/ai/tts`（zh-tw-female / en-female / hak voice）；學生端 wrapper `SwipeableVocabPractice.tsx` 把 vocab DB row 轉接過去
  - SRS 寫回先 console.log（vocab_attempts 表尚未建，等之後 schema 擴充再串 server action）
- **題庫市集加入單字卡集**（migration 0029）：
  - `vocabSetSchema` 加 `visibility` / `category` / `gradeLevel` / `forkCount` 4 欄位（與 quiz 對齊）
  - 3 個 server actions：`publishVocabToMarketplace` / `unpublishVocabFromMarketplace` / `copyVocabFromMarketplace`（`src/actions/marketplaceActions.ts`）
  - `/marketplace` 頁首加 tab 切換「測驗」/ 「單字卡」（searchParams 加 `type=quiz|vocab`，預設 quiz 向後相容）
  - `MarketplaceVocabCard.tsx`：兩顆按鈕 — 「開始練習」（→ /vocab/[accessCode]，學生不用登入）+ 「複製到我的單字卡集」（fork → 跳 dashboard/vocab）
  - dashboard/vocab 列表卡片右上「⋯」menu（`VocabActionsMenu.tsx`）：上架/下架（`PublishVocabDialog.tsx` 選 category/grade）、複製公開連結、刪除
  - 卡片顯示「✅ 已上架市集 · N 人複製」徽章；forkCount 用原子 SQL increment 跟 quiz 對齊
  - **不**做 description / tags / slug / publishedAt（scope 簡化，未來需要再補）
- **Bloom 認知層級命題**（`src/lib/ai/bloomTagging.ts`）：
  - AI 逐題回傳 `bloom_level` / `learning_objective` / `difficulty`（Zod 驗證，無法辨識給 null，不硬貼），存 `question.bloom_level`；觸發條件：`withBloom`、有效 `bloomMix`、或選了 `bloom-*` 命題框架
  - 層級與難度是兩件事：難度（easy/medium/hard、1–5）只描述預期答對率，不綁層級
  - 層級配比 `bloomMix`（百分比、總和 100，預設 30/30/20/10/5/5 對齊雙向細目表「記憶＋理解 ≤ 70%」），最大餘數法分題；沒勾簡答題時創造併入評鑑；配比蓋過單一 `bloom-*` 框架。文字出題（`generate-questions`）與上傳教材出題（`generate-from-file`，FormData 傳 JSON 字串）都支援
  - 評鑑題題幹必須給判準、創造題一律簡答並在 answer 附評分規準（`buildBloomQualityRule`）
  - 用語統一「評鑑」（「評估」視為別名）；舊 `bloom-studio` route 已刪除（無 UI 呼叫），Bloom 出題頁走 `generate-questions`
  - 匯出段考命題助手帶入題目的 `bloom_level`，舊題目沿用「記憶」
- 適性學習班級儀表板「匯出班級成績」新增 Google Sheet 匯出選項（借用 Clerk 既有 Google 登入連線 + Sheets API v4，每次建一張新表；CSV 下載維持原樣）

### 🔥 下一步優先順序（依序開發）
1. **Paddle production 上線**（階段 2）：使用者 2026-11 決定正式上線（取代原「破 100 用戶」觸發條件）。程式碼端已就緒（PR `feat/paddle-production-ready`），剩 Dashboard / Vercel env 手動步驟，照 `docs/paddle-production-go-live.md` 逐項勾選
2. ~~免費試用機制（Pro 功能 30 天體驗，到期自動降級）~~ ✅ 2026-04-30 完成 4 缺口修補（Fix 1: AI quota 走 isProOrAbove；Fix 2: billing 頁試用狀態四分支；Fix 3: 到期 banner 限期 7 天；Fix 4: dashboard layout eager trigger，30 天從進 dashboard 起算）。spec: `docs/superpowers/specs/2026-04-30-pro-trial-fixes-design.md`、plan: `docs/superpowers/plans/2026-04-30-pro-trial-fixes.md`
3. 多語系擴展（日語、韓語、英語、簡體中文）
   - **Phase 1：日文 (ja)** ✅ 2026-05-21 完成（commit c2af1cb）。spec: `docs/superpowers/specs/2026-05-20-i18n-japanese-design.md`、譯者註記: `src/locales/ja.translation-notes.md`、工具: `scripts/translate-locale.ts`（可重用於 Phase 2/3）
   - **Phase 2：韓文 (ko)** — 未開（跑同腳本，多注意韓文長字串可能撐爆 nav/button 寬度）
   - **Phase 3：簡中 (zh-CN)** — 未開（先用 opencc 繁→簡，再用 Claude 修詞）
4. Live Mode v2（拆 3 子專案）：
   - **Sub-A 斷線偵測 + 重連 UI** ✅ 2026-04-30 完成（純 heartbeat 架構，spec: `docs/superpowers/specs/2026-04-30-live-mode-disconnect-detection-design.md`、plan: `docs/superpowers/plans/2026-04-30-live-mode-disconnect-detection.md`）
   - **Sub-B 新題型支援**（ranking / short_answer / listening）— 未開
   - **Sub-C UI i18n migration** — 未開（與 #3 多語系擴展綁一起做）
5. Playwright E2E 測試覆蓋核心流程

## 技術債與技術決策

### Live Mode Realtime：Polling（預設）+ Ably（flag 啟用）
- **雙實作 adapter**（`src/services/live/realtimeAdapter.ts`）：根據 `NEXT_PUBLIC_LIVE_REALTIME` 動態選擇
  - 未設或非 `ably` → `PollingRealtimeAdapter`：host 1.5s、player 2s setInterval fetch，零外部依賴、本機 dev 免設定
  - `ably` → `AblyRealtimeAdapter`：WebSocket tick-only，需同時設 server 端 `ABLY_API_KEY`
- **Tick-only 模式**（而非 push 完整 state）：server 發空 payload 的 `tick` 到 `live:{gameId}` channel，client 收到後用既有 REST 拉自己 state。選擇原因：
  - 單 channel 即可（不用依 host/player 分），channel 計費 = 遊戲數
  - 無隱私洩漏（player 分數 / 排名走 REST 認證層，channel 全 public subscribe）
  - REST endpoint 仍是權威 state 來源，adapter 僅替換「何時觸發 fetch」
- **Token endpoint**：單一 `/api/live/ably-auth` 用 `?role=host|player` 分流；host 驗 Clerk userId 擁有 game（`game.hostUserId`）、player 驗 playerToken
- **Middleware 陷阱（踩過 2 次，謹記）**：
  - 不可把 `/api/live/ably-auth` 放進 `isPublicApiRoute`（會整個 skip `clerkMiddleware`，endpoint 內 `auth()` 炸 500）
  - 正解：`isOptionalAuthRoute` matcher + 條件式 `if (isProtectedRoute && !isOptionalAuthRoute) auth.protect(...)` → 保留 Clerk context 但不強制登入
- **所有 publish 只在 server 端**（`ablyServer.publishTick`），client token capability 只含 `subscribe`，防訊息偽造
- **reactionMs 由 server 計算**（`Date.now() - game.questionStartedAt`），client 傳來的時間戳完全不信任（防竄改瀏覽器時鐘拉分）
- **Server fallback**：`ABLY_API_KEY` 未設時 `publishTick` 直接 no-op，不會 throw；也就是拔掉 env 即自動回滾 polling
- Ably 免費 tier：200 併發、3M msg/月，tick-only 模式訊息量低（每 mutation 一則），用戶破 100 再評估付費方案（原本與 Paddle production 同 trigger；Paddle 已於 2026-11 提前上線，Ably 維持原條件）

### Drizzle migration snapshot 脫鉤（已存在問題，非本次造成）
`migrations/meta/` 缺 0015/0016/0017 的 snapshot，導致下次 `npm run db:generate` 會把 vocab 表、quiz marketplace 欄位等既有內容當 diff 又塞一次到新產 migration 裡。**每次產新 migration 後必須檢視 SQL，手動刪除不屬於本次改動的 CREATE TABLE / ALTER TABLE**（本次 `0018_flashy_pete_wisdom.sql` 已處理）。長期解法：重建 snapshot，但要在本機 PGlite + Neon 都驗證。

### AI SDK 維持 @anthropic-ai/sdk（不遷移）
目前使用 @anthropic-ai/sdk 直接呼叫。Vercel 驗證器建議改成 @ai-sdk/anthropic（Vercel AI SDK）。
影響範圍：generate-questions、generate-from-file、analyze-weak-points、analyze-class-performance
三條出題鏈需同時遷移，不能分開改。列為低優先，功能穩定後再處理。

### PDF 大型檔案長期解法
目前前端用 pdf-lib 裁切後上傳（繞過 Vercel 4.5MB body 限制）。
長期改法：改用 Vercel Blob 直傳，server 端從 Blob URL 讀取，不受 body size 限制。尚未實作。

### ~~Stripe 金鑰~~（已過時）
金流已改由 Paddle（Merchant of Record）處理，`src/` 已無任何 Stripe 呼叫；`STRIPE_*` 只剩 `src/libs/Env.ts` 的 optional 欄位與 `package.json` 的 `stripe` 依賴，可擇期清除。

### ~~ECPay 金流~~（已過時）
未整合，金流改走 Paddle，不再規劃。

### ~~GitHub Actions CI 紅燈~~（已解決）
`.github/workflows/CI.yml` 已直接帶 `NEXT_PUBLIC_CLERK_SIGN_IN_URL: /sign-in`，不再依賴 secret；main 上 CI 為綠燈。

### Paddle Sandbox 測試分支（smoke test 已通過 2026-04-15，分支已刪 2026-04-30）
`feature/paddle-sandbox` 分支綁 Paddle Sandbox 環境，完整 flow 驗證：訂閱 → webhook → DB upsert → 取消 → status=canceled。
**2026-04-30 更新**：分支已 `git push origin --delete feature/paddle-sandbox` 刪除。原因：sandbox 程式碼早已陸續合進 main（paddle/checkout、webhook、PaddleProvider、libs/paddle 都在），分支落後 main 218 commits、領先 0 commits，硬 merge 反而會 revert 後續所有功能（Live Mode、Vocab、Marketplace 等）。
- Vercel preview env（已設）：`PADDLE_API_KEY`、`NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`、`NEXT_PUBLIC_PADDLE_ENV=sandbox`、4 個 sandbox Price ID、`PADDLE_WEBHOOK_SECRET`、`DATABASE_URL`（指 Neon preview branch `preview-paddle-sandbox` = `br-mute-darkness-a1i746p8`，舊的 `br-sparkling-hat-a1j73ctc` 24h TTL 過期已被刪）
- Paddle Sandbox webhook destination：`ntfset_01kp66qw6wj7f3z0htq5ktg2qy`（目前指到 preview URL）
- production merge 前要處理：移除 Vercel preview 的 sandbox env（或窄化成只綁該分支）、刪 Neon preview branch、Paddle sandbox webhook destination 移除或獨立

### Paddle production 上線清單（階段 2）
**Trigger 條件**：使用者 2026-11 決定正式上線（覆蓋原本「用戶數破 100 且命題人數超過 10 人」的條件）。
**完整可勾選清單**：`docs/paddle-production-go-live.md`（法務頁修正、Paddle 驗證 / domain approval、Vercel env 指令、webhook 事件、smoke test、回滾）。

Vercel env 現況（2026-11-14 只讀檢查，值未讀取）：
- production **已有**：`NEXT_PUBLIC_PADDLE_ENV`、4 個 `NEXT_PUBLIC_PADDLE_PRICE_*`（2026-04-20 建立、sensitive 無法讀回 → 清單建議刪掉重設）
- production **缺**：`PADDLE_API_KEY`、`NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`、`PADDLE_WEBHOOK_SECRET`
- preview：sandbox 那組全部只綁 `feature/paddle-sandbox` 分支（已刪分支），實際無作用，清單附刪除指令

4 個 production Price ID（金額需與 `AppConfig.ts` / `PricingSection.tsx` 一致，`AppConfig.pricing.test.ts` 守門）：
- `NEXT_PUBLIC_PADDLE_PRICE_PRO_MONTHLY` = `pri_01kp3nbts21fh1saqfxgat7kgb`（NT$299/月）
- `NEXT_PUBLIC_PADDLE_PRICE_PRO_YEARLY` = `pri_01kp3nerfqeama1ga5b54vgpk6`（NT$2,490/年）
- `NEXT_PUBLIC_PADDLE_PRICE_TEAM_MONTHLY` = `pri_01kp3nhjp1xw9g1jyxvxynhtp4`（NT$1,990/月）——**暫不設定**（學校方案未開放）
- `NEXT_PUBLIC_PADDLE_PRICE_TEAM_YEARLY` = `pri_01kp3nnjdzkj64jv7ra0ygtaf1`（NT$16,990/年）——**暫不設定**（學校方案未開放）

**學校方案（Team）暫不開放結帳**：上線時**不要**設 `NEXT_PUBLIC_PADDLE_PRICE_TEAM_MONTHLY/YEARLY`（席次 / 團隊功能尚未實作）；未設時定價頁學校卡顯示「即將開放」、checkout 拒收 team priceId（`PricingCard.test.tsx` / `route.test.ts` 守門）。Paddle 端 Team price 保留但不對外。

Production webhook destination：`https://quizflow-psi.vercel.app/api/webhook`（與 sandbox `ntfset_01kp66qw6wj7f3z0htq5ktg2qy` 不同條），事件勾 `subscription.*` 8 種。
`NEXT_PUBLIC_*` 是 build 時 inline，改完 env 一定要 redeploy。

## Agent 任務工作流
1. 開場先跑 `gh issue list --label "狀態:待處理" --json number,title,body` 找任務
2. 認領：`gh issue edit <N> --add-label "狀態:進行中" --remove-label "狀態:待處理"`
3. 開分支：`gh issue develop <N> --checkout`
4. 每做一個關鍵決策，就 `gh issue comment <N> --body "..."` 記錄原因（給下個 session / 給人）
5. 卡住 → 加「狀態:阻塞」label 並留言說明卡在哪，不要瞎猜硬幹
6. 完成 → 開 PR，描述寫 `Closes #<N>`，不要自己 merge（等人審）
