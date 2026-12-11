'use client';

// Dashboard 右上角「精簡版 ⇄ 完整版」切換按鈕
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

import { setUiMode } from '@/actions/uiModeActions';
import type { UiMode } from '@/libs/uiMode';

export function UiModeToggle({ mode }: { mode: UiMode }) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const next: UiMode = mode === 'simple' ? 'full' : 'simple';

  const handleClick = () => {
    startTransition(async () => {
      await setUiMode({ mode: next });
      router.push('/dashboard');
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      title={mode === 'simple' ? '顯示所有進階功能' : '只保留出題、分享、看成績'}
      className="whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground disabled:opacity-60"
    >
      {isPending ? '切換中⋯' : mode === 'simple' ? '切換完整版' : '切換精簡版'}
    </button>
  );
}
