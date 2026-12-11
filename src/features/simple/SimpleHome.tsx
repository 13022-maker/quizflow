// 精簡版首頁：一條主線（出題 → 分享 → 看成績）+ 連勝森林 + 逐步解鎖
import Link from 'next/link';

import { StreakCard } from '@/features/dashboard/StreakCard';
import type { DashboardData } from '@/features/dashboard/templates/types';
import { relativeDate, STATUS_LABEL } from '@/features/dashboard/templates/types';
import { getCoreLoopProgress, getSimpleUnlocks } from '@/libs/uiMode';

import { NewResponsesBanner } from './NewResponsesBanner';
import { SimpleQuickStart } from './SimpleQuickStart';
import { UiModeToggle } from './UiModeToggle';
import { UnlockCards } from './UnlockCards';

const MAX_RECENT = 5;

export function SimpleHome({ data }: { data: DashboardData }) {
  const progress = getCoreLoopProgress(data);
  const latestWithResults = data.recentQuizzes.find(q => q.responseCount > 0);
  const latestQuiz = data.recentQuizzes[0];
  const latestPublished = data.recentQuizzes.find(q => q.status === 'published');
  const latestDraft = data.recentQuizzes.find(q => q.status === 'draft');

  // 匯出 Word / Live Mode 解鎖後在出題頁出現，卡片直接帶到最近一份已發佈的測驗
  const editorHref = latestPublished ? `/dashboard/quizzes/${latestPublished.id}/edit` : '/dashboard/quizzes';
  const unlocks = getSimpleUnlocks(data.publishedCount).map(u => (
    u.key === 'word-export' || u.key === 'live-mode' ? { ...u, href: editorHref } : u
  ));

  const steps = [
    {
      done: progress.created,
      title: '出一份測驗',
      hint: '輸入主題或上傳講義，AI 幫你出題',
      action: null,
    },
    {
      done: progress.shared,
      title: '分享給學生',
      hint: 'QR Code、LINE、房間碼，學生不用登入',
      action: progress.nextStep === 'share' && latestDraft
        ? { href: `/dashboard/quizzes/${latestDraft.id}/edit?share=1`, label: '去分享' }
        : null,
    },
    {
      done: progress.gotResponse,
      title: '收到第一份作答',
      hint: '學生交卷後自動批改，成績馬上看得到',
      action: progress.nextStep === 'response' && latestPublished
        ? { href: `/dashboard/quizzes/${latestPublished.id}/edit?share=1`, label: '再分享一次' }
        : null,
    },
  ];

  return (
    <div className="mx-auto max-w-3xl px-4 pb-10">
      <NewResponsesBanner
        totalResponses={data.totalResponses}
        latestResultsHref={latestWithResults ? `/dashboard/quizzes/${latestWithResults.id}/results` : null}
      />

      {/* 主入口 */}
      <div className="mb-6 rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-500 px-6 py-8 text-white shadow-lg sm:px-8 sm:py-10">
        <h1 className="text-2xl font-black tracking-tight sm:text-4xl">今天要考什麼？</h1>
        <p className="mb-5 mt-2 text-sm text-white/80 sm:text-base">
          輸入主題，AI 一分鐘出好題目，掃 QR Code 學生就能作答。
        </p>
        <SimpleQuickStart />
      </div>

      {/* 三步進度 */}
      {progress.nextStep !== null && (
        <div className="mb-6 rounded-xl border bg-card p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-bold">新手三步驟</h2>
            <span className="text-sm font-semibold text-violet-600">
              {progress.doneCount}
              {' '}
              / 3 完成
            </span>
          </div>
          <div className="mb-4 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-gradient-to-r from-violet-500 to-amber-400 transition-all"
              style={{ width: `${(progress.doneCount / 3) * 100}%` }}
            />
          </div>
          <ol className="space-y-3">
            {steps.map((s, i) => (
              <li key={s.title} className="flex items-center gap-3">
                <span
                  className={`flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                    s.done ? 'bg-emerald-500 text-white' : 'border-2 text-muted-foreground'
                  }`}
                >
                  {s.done ? '✓' : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-semibold ${s.done ? 'text-muted-foreground line-through' : ''}`}>{s.title}</p>
                  <p className="text-xs text-muted-foreground">{s.hint}</p>
                </div>
                {s.action && (
                  <Link
                    href={s.action.href}
                    className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
                  >
                    {s.action.label}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* 三步完成後：一句話成績摘要 */}
      {progress.nextStep === null && (
        <div className="mb-6 grid grid-cols-3 divide-x overflow-hidden rounded-xl border bg-card text-center shadow-sm">
          <Stat value={String(data.publishedCount)} label="已分享測驗" />
          <Stat value={String(data.totalResponses)} label="學生作答" />
          <Stat value={data.avgScorePercent !== null ? `${data.avgScorePercent}%` : '—'} label="平均答對率" />
        </div>
      )}

      {/* 連勝森林 */}
      <div className="mb-6">
        <StreakCard totalResponses={data.totalResponses} />
      </div>

      {/* 最近的測驗 */}
      {latestQuiz && (
        <div className="mb-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-bold">最近的測驗</h2>
            {data.totalQuizCount > MAX_RECENT && (
              <Link href="/dashboard/quizzes" className="text-sm text-primary hover:underline">
                查看全部 →
              </Link>
            )}
          </div>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card shadow-sm">
            {data.recentQuizzes.slice(0, MAX_RECENT).map(q => (
              <li key={q.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <Link href={`/dashboard/quizzes/${q.id}/edit`} className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold hover:underline">{q.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {STATUS_LABEL[q.status] ?? q.status}
                    {' · '}
                    {relativeDate(new Date(q.createdAt))}
                    {' · '}
                    {q.responseCount}
                    {' '}
                    人作答
                  </p>
                </Link>
                <div className="flex shrink-0 gap-2">
                  <Link
                    href={`/dashboard/quizzes/${q.id}/edit?share=1`}
                    className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
                  >
                    🔗 分享
                  </Link>
                  <Link
                    href={`/dashboard/quizzes/${q.id}/results`}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      q.responseCount > 0
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'border text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    📊 看成績
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 逐步解鎖 */}
      <div className="mb-8">
        <h2 className="mb-1 text-base font-bold">更多好用功能</h2>
        <p className="mb-3 text-xs text-muted-foreground">每分享一份測驗，就會解鎖新工具</p>
        <UnlockCards unlocks={unlocks} />
      </div>

      <div className="flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
        <p>需要批閱、市集、實作模擬等所有功能？</p>
        <UiModeToggle mode="simple" />
      </div>
    </div>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="px-3 py-4">
      <p className="text-2xl font-bold tracking-tight">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
