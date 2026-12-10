'use client';

// 精簡版首頁主入口：「今天要考什麼？」輸入主題 → 建立測驗並帶主題直達 AI 出題
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { createQuiz } from '@/actions/quizActions';
import { DAILY_QUIZ_LIMIT_PRICING_PATH } from '@/libs/quizQuota';

const EXAMPLE_TOPICS = [
  '國一數學 一元一次方程式',
  '國小自然 植物的光合作用',
  '國中英文 過去式',
  '高中歷史 臺灣日治時期',
];

function getDefaultTitle(): string {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()} 出題`;
}

export function SimpleQuickStart() {
  const [topic, setTopic] = useState('');
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const start = () => {
    const trimmed = topic.trim().slice(0, 300);
    startTransition(async () => {
      // 標題維持預設 pattern，AI 出題完成後會自動接上主題
      const result = await createQuiz({
        title: getDefaultTitle(),
        ...(trimmed ? { prefill: trimmed } : {}),
      });
      // 成功會 server-side redirect 到編輯頁並自動開啟 AI 出題；只有失敗才走到這裡
      if (result?.error) {
        if (result.error === 'QUOTA_EXCEEDED') {
          router.push(DAILY_QUIZ_LIMIT_PRICING_PATH);
          return;
        }
        // eslint-disable-next-line no-alert
        alert(result.error);
      }
    });
  };

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <input
          value={topic}
          onChange={e => setTopic(e.target.value)}
          placeholder="例如：國一數學 一元一次方程式"
          aria-label="今天要考什麼？"
          maxLength={300}
          disabled={isPending}
          className="min-w-0 flex-1 rounded-xl border-0 bg-white px-4 py-3.5 text-base text-gray-900 shadow-inner outline-none ring-2 ring-white/40 placeholder:text-gray-400 focus:ring-4 focus:ring-white/70"
        />
        <button
          type="submit"
          disabled={isPending}
          className="shrink-0 rounded-xl bg-amber-400 px-6 py-3.5 text-base font-bold text-amber-950 shadow-md transition-all hover:-translate-y-0.5 hover:bg-amber-300 disabled:opacity-70"
        >
          {isPending ? 'AI 準備中⋯' : '✨ AI 幫我出題'}
        </button>
      </form>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-white/70">試試看：</span>
        {EXAMPLE_TOPICS.map(t => (
          <button
            key={t}
            type="button"
            onClick={() => setTopic(t)}
            disabled={isPending}
            className="rounded-full bg-white/15 px-3 py-1 text-white/90 transition-colors hover:bg-white/25"
          >
            {t}
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-white/60">
        有講義或課本 PDF？按「AI 幫我出題」後可直接上傳檔案出題。
      </p>
    </div>
  );
}
