---
name: verify
description: "實際執行並試著弄壞它，藉此檢查 QuizFlow 的改動。交付任何功能改動、commit 或 push 前使用；只改文件時不必使用。"
---

# QuizFlow Verify

原則：放手的前提是能自己驗收。沒有跑過的，不准宣稱完成；
驗證分四層分開回報，不准用一層的成功代替另一層：
**本機 → CI → 部署 → 正式站行為**。

## 0. 先確認基準（避免拿舊程式碼下結論）

```bash
git status --short --branch   # 落後遠端幾版、有無未 commit 改動
git log --oneline -3
```

- 本機落後 origin/main 或有他人未 commit 的改動時，先講清楚再動手，
  不要在舊基準上宣稱功能有無，也不要蓋掉未 commit 的工作。
- push 前先看遠端 main 是否已合併新 PR；直接推會蓋掉新功能就停下回報。

## 1. 本機四項（缺一不可，貼出實際輸出）

```bash
npm run lint          # 全專案，含 src/locales 三語 JSON 縮排，不要只 lint 改動檔
npm run check-types   # tsc --noEmit
npm run test          # vitest run；回報通過數，integration 排除與否要註明
npm run build         # next build
```

- 新增 i18n key 必須 zh/en/ja 三檔同時更新，`locales.test.ts` 對齊檢查要過。
- 改 `src/models/Schema.ts` 必須 `npm run db:generate`，migration 檔名改
  `YYYYMMDD_name.sql`（含 snapshot 與 `_journal.json` tag 同步），
  再跑一次 db:generate 確認 "No schema changes"。
- 正式 migration 走 Neon 主控台，由使用者操作；未經明確同意
  不准跑 `db:migrate` 對正式 DB 動手。

## 2. 實際跑起來，試著弄壞它

依改動範圍挑相關項，至少跑一條完整使用者路徑（老師建題 → 發布 → 學生作答 → 成績）：

- **出題正確性**：空測驗不可發布；不合格題目匯入時跳過＋回報（不靜默丟棄）；
  AI 簡答無參考答案要跳過；詳解與答案矛盾要擋匯入／發布。
- **批改**：答案正規化（全形/半形、空白、大小寫）與別名都要判對；
  填充題答案別名改了要實測批改結果，不是只看存進去。
- **適性學習**：建立前查重（含草稿／封存）要跳提示；`?subject=` 預選正確；
  `/adaptive/` 後面是建立練習產生的代碼，不可自行拼湊連結驗證。
- **學生端**：公開連結實際打開作答一題並交卷，確認房間代碼、題數、配分正確；
  防代答中陷阱以 0 分計、秒答只標記不直接判作弊。
- **邊界輸入**：空值、超長文字、重複送出（連點兩次）、做到一半取消、
  同一動作連做兩次，看會不會重複建資料或當掉。

## 3. 部署驗證（push 後）

- CI Lint & Build 必須 success，看的是這次 commit 的 run，不是上一版。
- Vercel production 部署狀態 READY，**且正式域名指向這次新部署**；
  網站回 200 不算數，200 的可能是上一版。
- 正式站登入後行為層（匯入、發布、出題、批改）沒實測就明說未實測；
  不准為了驗證在正式站建測試資料，除非使用者同意。

## 4. 回報格式

分層講，每層附證據（指令輸出、通過數、commit、部署狀態）：

1. 本機：lint / types / test（n 過）/ build 結果
2. CI：run 結果
3. 部署：Vercel READY 與否、正式域名指向哪個 commit
4. 正式站行為：實測了什麼、哪些還沒驗

發現先前回報錯了（例如線上其實是舊版），立刻主動更正，講清線上是哪一版。
