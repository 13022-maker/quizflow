'use client';

// 精簡版首頁：上次來之後有新的學生作答就顯示「🎉 新的 N 份作答」，把老師拉回去看成績
import Link from 'next/link';
import { useEffect, useState } from 'react';

const STORAGE_KEY = 'qf_simple_seen_responses';

export function NewResponsesBanner({
  totalResponses,
  latestResultsHref,
}: {
  totalResponses: number;
  latestResultsHref: string | null;
}) {
  const [newCount, setNewCount] = useState(0);

  useEffect(() => {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const seen = raw === null ? null : Number(raw);
    // 第一次進來不算「新」，只記下目前數量
    if (seen !== null && Number.isFinite(seen) && totalResponses > seen) {
      setNewCount(totalResponses - seen);
    }
    window.localStorage.setItem(STORAGE_KEY, String(totalResponses));
  }, [totalResponses]);

  if (newCount <= 0) {
    return null;
  }

  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4">
      <span className="text-2xl" aria-hidden="true">🎉</span>
      <p className="min-w-0 flex-1 text-sm font-semibold text-emerald-900">
        你不在的時候，學生交了
        {' '}
        <span className="text-xl font-black">{newCount}</span>
        {' '}
        份作答！
      </p>
      {latestResultsHref && (
        <Link
          href={latestResultsHref}
          className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          看成績 →
        </Link>
      )}
    </div>
  );
}
