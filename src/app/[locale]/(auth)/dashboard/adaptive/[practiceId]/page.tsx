import { auth } from '@clerk/nextjs/server';
import { and, desc, eq } from 'drizzle-orm';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { calcAdaptiveScore } from '@/libs/adaptive/adaptiveScore';
import { buildSpotCheckList, suggestTier, summarizeClassDiagnosis } from '@/libs/adaptive/classDiagnosis';
import {
  filterActiveStudentKeys,
  lastMonthRangeInTaipei,
  mondayInTaipei,
  monthStartInTaipei,
  parseDateRangeParams,
  todayInTaipei,
} from '@/libs/adaptive/dateRangeFilter';
import type { KnowledgeDiagnosis } from '@/libs/adaptive/engine';
import { getAdaptiveService } from '@/libs/adaptive/service';
import { collectStuck } from '@/libs/adaptive/tutor';
import { describeAiSuspicion } from '@/libs/aiSuspicion';
import { db } from '@/libs/DB';
import { adaptiveEventSchema, adaptivePracticeSchema, adaptiveStudentStateSchema } from '@/models/Schema';

import { AutoRefresh } from '../AutoRefresh';
import { CopyLinkButton } from '../CopyLinkButton';
import { ShareClassroomButton } from '../ShareClassroomButton';
import { AdaptiveExportButtons } from './AdaptiveExportButtons';
import { CopySpotCheckButton } from './CopySpotCheckButton';
import { DeletePracticeButton } from './DeleteButton';
import { GenerateWeakpointFlashcardsButton } from './GenerateWeakpointFlashcardsButton';
import { PreventLeaveToggle } from './PreventLeaveToggle';
import { ReleaseStuckButton } from './ReleaseStuckButton';
import { StartLiveModeButton } from './StartLiveModeButton';

export const dynamic = 'force-dynamic';

/** 事件類型 → 圖示與中文標籤（時間軸） */
const EVENT_META: Record<string, { icon: string; label: string }> = {
  remedial_lesson_dispatched: { icon: '📖', label: '觸發補強課文' },
  annotation_added: { icon: '✏️', label: '劃線提問' },
  lesson_completed: { icon: '✅', label: '讀完課文' },
  knowledge_mastered: { icon: '🏆', label: '達成精熟' },
  course_completed: { icon: '🎓', label: '完成課程' },
  student_stuck: { icon: '🚧', label: '卡關，需要老師協助' },
  stuck_released: { icon: '🤝', label: '老師解除卡關' },
};

/** 卡關原因 → 給老師看的說明 */
const STUCK_REASON_LABEL = {
  no_progress: '作答多題仍未精熟（課文也讀過了）',
  pool_exhausted: '題目都做過了仍未精熟，也產生不出新的變化題',
} as const;

const STATUS_META = {
  mastered: { label: '✅ 已精熟' },
  learning: { label: '📖 學習中' },
  locked: { label: '🔒 鎖定中' },
} as const;

/**
 * 依掌握率分級上色（熱力圖概念：綠=已掌握／黃=不穩定／紅=需加強），讓老師一眼看出誰卡在哪。
 * 鎖定中的知識點還沒派過題，mastery 只是引擎初始值、不代表學生真的卡住，維持中性灰不分級。
 */
function masteryColorMeta(mastery: number, status: keyof typeof STATUS_META) {
  if (status === 'locked') {
    return { bar: 'bg-gray-300' };
  }
  const pct = mastery * 100;
  if (pct >= 80) {
    return { bar: 'bg-green-500' };
  }
  if (pct >= 50) {
    return { bar: 'bg-amber-400' };
  }
  return { bar: 'bg-red-500' };
}

/**
 * 適性練習 — 班級儀表板
 * 全班 × 知識點精熟度總覽（重用引擎的診斷邏輯）＋學習日誌時間軸，10 秒自動刷新。
 */
export default async function AdaptiveBoardPage({
  params,
  searchParams,
}: {
  params: { practiceId: string };
  searchParams: { sort?: string; start?: string; end?: string };
}) {
  const { userId } = await auth();
  if (!userId) {
    return null;
  }

  const practiceId = Number(params.practiceId);
  if (!Number.isInteger(practiceId)) {
    notFound();
  }

  // 只能看自己的練習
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
    notFound();
  }

  const t = await getTranslations('AdaptiveVerification');
  const td = await getTranslations('AdaptiveDeepening');
  const service = await getAdaptiveService(practice.id, practice.subjectId);

  // 全班診斷：引擎的 mastered / learning / locked 判定逐生計算
  const states = await service.repo.list();
  const names = await service.repo.getDisplayNames();
  // 防 AI 代答標記（見 src/libs/aiSuspicion.ts）＋驗證模式累計離開次數，同一查詢一起取
  const suspicionRows = await db
    .select({
      studentKey: adaptiveStudentStateSchema.studentKey,
      reasons: adaptiveStudentStateSchema.aiSuspectReasons,
      leaveCount: adaptiveStudentStateSchema.leaveCount,
    })
    .from(adaptiveStudentStateSchema)
    .where(eq(adaptiveStudentStateSchema.practiceId, practice.id));
  const suspicion = new Map(suspicionRows.map(r => [r.studentKey, r.reasons]));
  const leaveCounts = new Map(suspicionRows.map(r => [r.studentKey, r.leaveCount]));
  const students: {
    studentKey: string;
    displayName: string;
    aiSuspicion: string | null;
    aiKicked: boolean; // 中了陷阱 → 學習後分數以 0 分計算
    leaveCount: number;
    diagnosis: KnowledgeDiagnosis[];
  }[]
    = await Promise.all(
      states.map(async s => ({
        studentKey: s.studentId,
        displayName: names.get(s.studentId) ?? s.studentId,
        aiSuspicion: describeAiSuspicion(suspicion.get(s.studentId) ?? []),
        aiKicked: (suspicion.get(s.studentId) ?? []).includes('honeypot'),
        leaveCount: leaveCounts.get(s.studentId) ?? 0,
        diagnosis: await service.engine.getDiagnosis(s.studentId),
      })),
    );

  // 卡關名單：導師層停止派題、等老師協助的學生（存在 tutor_state）
  const tutorStates = await service.tutorStore.listAll();
  const stuckList = [...tutorStates.entries()].flatMap(([studentKey, ts]) =>
    collectStuck(ts).map(s => ({ ...s, studentKey, displayName: names.get(studentKey) ?? studentKey })));
  const stuckKeys = new Set(stuckList.map(s => s.studentKey));

  // 學習日誌時間軸（最新在前）
  const events = await db
    .select()
    .from(adaptiveEventSchema)
    .where(eq(adaptiveEventSchema.practiceId, practice.id))
    .orderBy(desc(adaptiveEventSchema.createdAt))
    .limit(50);
  const knowledgeNames = new Map(service.subject.graph.nodes.map(n => [n.id, n.name]));

  // 知識點欄位以第一位學生的診斷排序為準（引擎回傳已按學習路徑排序）
  const knowledgeColumns = students[0]?.diagnosis ?? [];

  // 弱點概念卡取材：全班每題累計答錯次數加總，取錯最多的前3題
  const itemWrongTotals = new Map<string, number>();
  for (const s of states) {
    for (const [itemId, count] of Object.entries(s.itemWrongCounts)) {
      itemWrongTotals.set(itemId, (itemWrongTotals.get(itemId) ?? 0) + count);
    }
  }
  const topWrongItems = [...itemWrongTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([itemId, wrongCount]) => {
      const item = service.engine.findItem(itemId); // 含 AI 變化題
      if (!item) {
        return null;
      }
      return {
        prompt: item.prompt,
        wrongCount,
        knowledgeName: knowledgeNames.get(item.knowledgeId) ?? item.knowledgeId,
      };
    })
    .filter((v): v is { prompt: string; wrongCount: number; knowledgeName: string } => v !== null);

  const scoredStudents = students.map(s => ({
    ...s,
    ...calcAdaptiveScore(s.diagnosis, { aiKicked: s.aiKicked }),
  }));

  // 本週診斷摘要（AI 教學深化第 3 件）：四個訊號＋一句 if-then 教學建議
  const diagnosisSummary = summarizeClassDiagnosis(students.map(s => ({
    diagnosis: s.diagnosis,
    aiFlagged: s.aiSuspicion !== null,
    leaveCount: s.leaveCount,
  })));

  // 抽問名單：被標記／卡關者依優先序排好，附提問焦點，老師巡視照著問
  const spotCheckList = buildSpotCheckList(students.map(s => ({
    studentKey: s.studentKey,
    displayName: s.displayName,
    diagnosis: s.diagnosis,
    aiFlagged: s.aiSuspicion !== null,
    leaveCount: s.leaveCount,
  })));
  const spotCheckText = spotCheckList.map((item, i) => {
    const reasons = item.reasons.map(r => td(`spot_reason_${r}`)).join('、');
    const focus = item.weakestKnowledgeName !== null && item.weakestMastery !== null
      ? `｜${td('spot_focus', { name: item.weakestKnowledgeName, pct: Math.round(item.weakestMastery * 100) })}`
      : '';
    return `${i + 1}. ${item.displayName}（${item.studentKey}）｜${reasons}${focus}`;
  }).join('\n');

  // 依網址 ?sort= 排序（無分數者視為最低分排在後面）；未指定則維持加入順序
  const sort = searchParams.sort === 'score_asc' || searchParams.sort === 'score_desc'
    ? searchParams.sort
    : null;
  if (sort === 'score_desc') {
    scoredStudents.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  } else if (sort === 'score_asc') {
    scoredStudents.sort((a, b) => (a.score ?? -1) - (b.score ?? -1));
  }

  // 日期區間篩選（簡易版）：依 updated_at 判斷「這段期間有沒有活動過」，
  // 分數仍是累計精熟度，不是該區間單獨算出來的成績（見 dateRangeFilter.ts 說明）
  const dateRange = parseDateRangeParams(searchParams);
  const updatedAtRows = await db
    .select({
      studentKey: adaptiveStudentStateSchema.studentKey,
      updatedAt: adaptiveStudentStateSchema.updatedAt,
    })
    .from(adaptiveStudentStateSchema)
    .where(eq(adaptiveStudentStateSchema.practiceId, practice.id));
  const updatedAtByKey = new Map(updatedAtRows.map(r => [r.studentKey, r.updatedAt]));
  const activeKeys = filterActiveStudentKeys(updatedAtByKey, dateRange);
  const visibleStudents = activeKeys
    ? scoredStudents.filter(s => activeKeys.has(s.studentKey))
    : scoredStudents;

  // 產生查詢字串：預設沿用目前的 sort／start／end，傳 null 明確清掉該欄位
  // （quick 連結、排序連結、匯出按鈕共用，避免互相覆蓋掉彼此的參數）
  const buildQuery = (overrides: { sort?: string | null; start?: string | null; end?: string | null }) => {
    const nextSort = overrides.sort !== undefined ? overrides.sort : sort;
    const nextStart = overrides.start !== undefined ? overrides.start : searchParams.start;
    const nextEnd = overrides.end !== undefined ? overrides.end : searchParams.end;
    const qs = new URLSearchParams();
    if (nextSort) {
      qs.set('sort', nextSort);
    }
    if (nextStart) {
      qs.set('start', nextStart);
    }
    if (nextEnd) {
      qs.set('end', nextEnd);
    }
    const str = qs.toString();
    return str ? `?${str}` : '';
  };
  const today = todayInTaipei();
  const quickPresets: { label: string; start: string; end: string }[] = [
    { label: '本週', start: mondayInTaipei(), end: today },
    { label: '本月', start: monthStartInTaipei(), end: today },
    { label: '上個月', ...lastMonthRangeInTaipei() },
  ];
  const exportHref = `/api/adaptive-practices/${practice.id}/export-csv${buildQuery({})}`;
  const sheetHref = `/api/adaptive-practices/${practice.id}/export-sheet${buildQuery({})}`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <AutoRefresh />

      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">
          📊
          {' '}
          {practice.title}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <StartLiveModeButton practiceId={practice.id} itemCount={service.subject.itemBank.items.length} />
          <GenerateWeakpointFlashcardsButton subjectName={service.subject.name} topWrongItems={topWrongItems} />
          <CopyLinkButton path={`/adaptive/${practice.accessCode}`} />
          <ShareClassroomButton path={`/adaptive/${practice.accessCode}`} title={practice.title} />
          <AdaptiveExportButtons csvHref={exportHref} sheetHref={sheetHref} />
          <DeletePracticeButton id={practice.id} />
        </div>
      </div>
      <p className="mb-6 text-sm text-muted-foreground">
        {service.subject.name}
        {' · 學生連結：'}
        <code className="rounded bg-muted px-1.5 py-0.5">{`/adaptive/${practice.accessCode}`}</code>
        {' · 每 10 秒自動刷新'}
        {' · '}
        <Link href="/dashboard/adaptive" className="hover:underline">← 回練習清單</Link>
      </p>

      {/* 驗證模式開關：開啟後學生端記錄離開頁面次數，標記在下方學生姓名旁 */}
      <PreventLeaveToggle practiceId={practice.id} initialPreventLeave={practice.preventLeave} />

      {/* 需要老師協助：卡關的學生已停止派題，老師協助後按解除讓他繼續 */}
      {stuckList.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <h2 className="mb-1 font-semibold text-amber-900">
            🚧 需要老師協助（
            {stuckList.length}
            ）
          </h2>
          <p className="mb-3 text-xs text-amber-800">
            這些學生在某個知識點練了很多題仍未精熟，系統已停止派題，避免一直重複。協助後按「我已協助」，題目會重新開放。
          </p>
          <ul className="space-y-2 text-sm">
            {stuckList.map(s => (
              <li key={`${s.studentKey}:${s.knowledgeId}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{s.displayName}</span>
                <span className="text-xs text-muted-foreground">
                  （
                  {s.studentKey}
                  ）
                </span>
                <span className="rounded bg-background px-1.5 py-0.5 text-xs">
                  {knowledgeNames.get(s.knowledgeId) ?? s.knowledgeId}
                </span>
                <span className="text-xs text-amber-900">{STUCK_REASON_LABEL[s.reason]}</span>
                {s.recentResults.length > 0 && (
                  <span className="font-mono text-xs tracking-wider text-muted-foreground" title="最近幾題的對錯（○ 對、× 錯）">
                    {s.recentResults.map(r => (r ? '○' : '×')).join('')}
                  </span>
                )}
                <ReleaseStuckButton practiceId={practice.id} studentKey={s.studentKey} knowledgeId={s.knowledgeId} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 本週診斷摘要：掌握率／完成率／被標記人數＋教學建議（標記只是抽問訊號，不判定作弊） */}
      {students.length > 0 && (
        <div className="mb-4 rounded-lg border bg-muted/30 p-4">
          <h2 className="mb-2 font-semibold">{td('title')}</h2>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>{td('started', { started: diagnosisSummary.startedCount, total: diagnosisSummary.totalStudents })}</span>
            <span>{td('mastered_all', { count: diagnosisSummary.masteredAllCount })}</span>
            <span>
              {diagnosisSummary.weakest
                ? td('weakest', {
                  name: diagnosisSummary.weakest.name,
                  pct: Math.round((diagnosisSummary.weakest.avgMastery ?? 0) * 100),
                })
                : td('not_started')}
            </span>
            <span>
              {td('flagged', {
                count: diagnosisSummary.flaggedCount,
                ai: diagnosisSummary.aiFlaggedCount,
                leave: diagnosisSummary.leaveFlaggedCount,
              })}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {diagnosisSummary.knowledge.map(k => (
              <span key={k.knowledgeId} className="rounded-full border px-2.5 py-0.5 text-xs tabular-nums">
                {k.name}
                {' '}
                {k.avgMastery === null ? '—' : `${Math.round(k.avgMastery * 100)}%`}
              </span>
            ))}
          </div>
          <p className="mt-2 text-sm font-medium">{td(`advice_${diagnosisSummary.advice}`)}</p>
          <p className="mt-1 text-xs text-muted-foreground">{td('flagged_note')}</p>
          {spotCheckList.length > 0 && (
            <div className="mt-3 border-t pt-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{td('spot_check_title', { count: spotCheckList.length })}</h3>
                <CopySpotCheckButton
                  text={spotCheckText}
                  label={td('spot_copy')}
                  copiedLabel={td('spot_copied')}
                />
              </div>
              <ol className="space-y-1 text-sm">
                {spotCheckList.map((item, i) => (
                  <li key={item.studentKey} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="tabular-nums text-muted-foreground">
                      {i + 1}
                      .
                    </span>
                    <span className="font-medium">{item.displayName}</span>
                    <span className="text-xs text-muted-foreground">
                      （
                      {item.studentKey}
                      ）
                    </span>
                    <span className="text-xs">
                      {item.reasons.map(r => td(`spot_reason_${r}`)).join('、')}
                    </span>
                    {item.weakestKnowledgeName !== null && item.weakestMastery !== null && (
                      <span className="text-xs text-muted-foreground">
                        {td('spot_focus', {
                          name: item.weakestKnowledgeName,
                          pct: Math.round(item.weakestMastery * 100),
                        })}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}

      {/* 日期區間篩選（簡易版）：依 updated_at 篩「這段期間有活動的學生」，分數仍是累計精熟度 */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
        <div className="flex flex-wrap gap-1.5">
          {quickPresets.map(p => (
            <Link
              key={p.label}
              href={buildQuery({ start: p.start, end: p.end })}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                searchParams.start === p.start && searchParams.end === p.end
                  ? 'border-foreground bg-foreground text-background'
                  : 'hover:bg-muted'
              }`}
            >
              {p.label}
            </Link>
          ))}
          {dateRange && (
            <Link
              href={buildQuery({ start: null, end: null })}
              className="rounded-full border px-3 py-1 text-xs font-medium transition-colors hover:bg-muted"
            >
              全部
            </Link>
          )}
        </div>
        <form method="GET" className="flex flex-wrap items-center gap-1.5 text-xs">
          {sort && <input type="hidden" name="sort" value={sort} />}
          <input
            type="date"
            name="start"
            defaultValue={searchParams.start ?? ''}
            className="rounded-md border px-2 py-1"
          />
          <span className="text-muted-foreground">～</span>
          <input
            type="date"
            name="end"
            defaultValue={searchParams.end ?? ''}
            className="rounded-md border px-2 py-1"
          />
          <button
            type="submit"
            className="rounded-md border px-3 py-1 font-medium transition-colors hover:bg-muted"
          >
            查詢
          </button>
        </form>
        {dateRange && (
          <p className="w-full text-xs text-muted-foreground">
            💡 只顯示區間內有活動的學生，分數仍為累計精熟度，非該區間單獨成績
          </p>
        )}
      </div>

      {students.length === 0
        ? (
            // 空狀態：老師剛建好練習、還沒人加入時，讓他先看懂這頁之後會長怎樣，並把連結遞給他
            <div className="rounded-xl border-2 border-dashed py-12 text-center">
              <div className="mb-3 text-4xl">👥</div>
              <p className="mb-1.5 text-sm font-semibold">還沒有學生加入</p>
              <p className="mx-auto mb-5 max-w-sm text-sm text-muted-foreground">
                學生開始作答後，這裡會自動顯示每個人對各知識點的掌握程度（✅已精熟／📖學習中／🔒鎖定中），並記錄學習日誌時間軸。
              </p>
              <div className="flex justify-center">
                <CopyLinkButton path={`/adaptive/${practice.accessCode}`} />
              </div>
            </div>
          )
        : visibleStudents.length === 0
          ? (
              <div className="rounded-lg border p-6 text-sm text-muted-foreground">
                這段期間沒有學生的活動紀錄。
              </div>
            )
          : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left">
                    <tr>
                      <th className="px-4 py-2 font-medium">學生</th>
                      {knowledgeColumns.map(k => (
                        <th key={k.knowledgeId} className="px-4 py-2 font-medium">{k.name}</th>
                      ))}
                      <th className="px-4 py-2 font-medium">
                        {/* 點擊切換排序：高→低 ⇄ 低→高（router.refresh 會保留網址，與 10 秒自動刷新相容） */}
                        <Link
                          href={buildQuery({ sort: sort === 'score_desc' ? 'score_asc' : 'score_desc' })}
                          className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                          title="依學習後分數排序"
                        >
                          學習後分數
                          <span className="text-xs text-muted-foreground">
                            {sort === 'score_desc' ? '▼' : sort === 'score_asc' ? '▲' : '⇅'}
                          </span>
                        </Link>
                      </th>
                      <th className="px-4 py-2 font-medium">總作答次數</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStudents.map((s) => {
                      const score = s.score;
                      // 分數區間配色：≥80 綠（大致精熟）、≥60 藍（過半）、其餘灰
                      const scoreColor = score === null
                        ? 'text-muted-foreground'
                        : score >= 80
                          ? 'text-green-600'
                          : score >= 60
                            ? 'text-blue-600'
                            : 'text-gray-500';
                      return (
                        <tr key={s.studentKey} className="border-t">
                          <td className="px-4 py-3">
                            <span className="font-medium">{s.displayName}</span>
                            <span className="ml-1 text-xs text-muted-foreground">
                              （
                              {s.studentKey}
                              ）
                            </span>
                            {stuckKeys.has(s.studentKey) && (
                              <span
                                className="ml-2 inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900"
                                title="卡關中，系統已停止派題，見上方「需要老師協助」"
                              >
                                🚧 卡關
                              </span>
                            )}
                            {s.aiSuspicion && (
                              <span
                                className="ml-2 inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800"
                                title={`疑似 AI 代答：${s.aiSuspicion}。僅供參考，請與學生確認`}
                              >
                                🤖 疑似 AI 代答
                              </span>
                            )}
                            <span
                              className="ml-2 inline-flex items-center rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700"
                              title={td('tier_title')}
                            >
                              {td(`tier_${suggestTier(s.diagnosis).toLowerCase()}`)}
                            </span>
                            {s.leaveCount > 0 && (
                              <span
                                className="ml-2 inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium tabular-nums text-red-700"
                                title="驗證模式期間離開作答頁面的累計次數。僅供參考，請與學生確認"
                              >
                                {t('leave_count', { count: s.leaveCount })}
                              </span>
                            )}
                          </td>
                          {s.diagnosis.map((d) => {
                            const meta = STATUS_META[d.status];
                            const colorMeta = masteryColorMeta(d.mastery, d.status);
                            return (
                              <td key={d.knowledgeId} className="px-4 py-3">
                                <div className="text-xs">
                                  {meta.label}
                                  {' '}
                                  {(d.mastery * 100).toFixed(0)}
                                  %
                                </div>
                                <div className="my-1.5 h-1.5 w-24 overflow-hidden rounded bg-muted">
                                  <div
                                    className={`h-full ${colorMeta.bar}`}
                                    style={{ width: `${Math.round(d.mastery * 100)}%` }}
                                  />
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  作答
                                  {' '}
                                  {d.attempts}
                                  {' '}
                                  次
                                </div>
                              </td>
                            );
                          })}
                          <td className="px-4 py-3">
                            <span className={`text-base font-bold tabular-nums ${scoreColor}`}>
                              {score === null ? '—' : score}
                            </span>
                            {score !== null && (
                              <span className="ml-0.5 text-xs text-muted-foreground">分</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span className="tabular-nums text-muted-foreground">{s.totalAttempts}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

      {/* 學習日誌時間軸 */}
      <h2 className="mb-2 mt-8 font-semibold">🕐 學習日誌時間軸</h2>
      {events.length === 0
        ? <p className="text-sm text-muted-foreground">尚無學習事件。</p>
        : (
            <div className="rounded-lg border px-4 py-1">
              {events.map((e) => {
                const meta = EVENT_META[e.eventType] ?? { icon: '📌', label: e.eventType };
                return (
                  <div key={e.id} className="flex items-baseline gap-2.5 border-b py-2 text-sm last:border-b-0">
                    <span className="w-36 shrink-0 text-xs tabular-nums text-muted-foreground">
                      {e.createdAt.toLocaleString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })}
                    </span>
                    <span className="shrink-0">{meta.icon}</span>
                    <span>
                      <span className="font-medium">{e.displayName}</span>
                      {' '}
                      {meta.label}
                      {e.knowledgeId && (
                        <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-xs">
                          {knowledgeNames.get(e.knowledgeId) ?? e.knowledgeId}
                        </span>
                      )}
                      {e.detail && (
                        <span className="ml-1.5 text-xs text-muted-foreground">{e.detail}</span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
    </div>
  );
}
