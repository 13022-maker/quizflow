'use client';

// 精簡版逐步解鎖卡片：已解鎖的功能可點進去，第一次看到會標「新解鎖」；未解鎖顯示還差幾份
import Link from 'next/link';
import { useEffect, useState } from 'react';

import type { SimpleUnlock } from '@/libs/uiMode';

const STORAGE_KEY = 'qf_simple_seen_unlocks';

export function UnlockCards({ unlocks }: { unlocks: SimpleUnlock[] }) {
  const [freshKeys, setFreshKeys] = useState<string[]>([]);

  useEffect(() => {
    let seen: string[] = [];
    try {
      seen = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    } catch {
      seen = [];
    }
    const unlockedKeys = unlocks.filter(u => u.unlocked).map(u => u.key);
    setFreshKeys(unlockedKeys.filter(k => !seen.includes(k)));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(unlockedKeys));
  }, [unlocks]);

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {unlocks.map((u) => {
        const body = (
          <>
            <span className={`text-2xl ${u.unlocked ? '' : 'grayscale'}`} aria-hidden="true">
              {u.unlocked ? u.emoji : '🔒'}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-sm font-bold text-foreground">
                {u.title}
                {freshKeys.includes(u.key) && (
                  <span className="animate-pulse rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                    新解鎖
                  </span>
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {u.unlocked ? u.description : `再發佈 ${u.remaining} 份測驗就能解鎖`}
              </p>
            </div>
          </>
        );

        return u.unlocked
          ? (
              <Link
                key={u.key}
                href={u.href}
                className="flex items-start gap-3 rounded-xl border bg-card p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                {body}
              </Link>
            )
          : (
              <div key={u.key} className="flex items-start gap-3 rounded-xl border border-dashed bg-card/60 p-4 opacity-70">
                {body}
              </div>
            );
      })}
    </div>
  );
}
