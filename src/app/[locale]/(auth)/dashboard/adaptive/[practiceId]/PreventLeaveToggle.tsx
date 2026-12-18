'use client';

/**
 * 驗證模式開關（班級儀表板）
 * 開啟後學生端偵測切換分頁／離開頁面，次數累計顯示在學生列表；
 * 關閉回到學習模式。已累計的次數保留，不會因關閉而清除。
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';

import { setAdaptivePracticePreventLeave } from '@/actions/adaptiveActions';

export function PreventLeaveToggle({
  practiceId,
  initialPreventLeave,
}: {
  practiceId: number;
  initialPreventLeave: boolean;
}) {
  const t = useTranslations('AdaptiveVerification');
  const router = useRouter();
  const [preventLeave, setPreventLeave] = useState(initialPreventLeave);
  const [isPending, startTransition] = useTransition();

  function handleChange(next: boolean) {
    setPreventLeave(next); // 樂觀更新，失敗時在下方還原
    startTransition(async () => {
      try {
        await setAdaptivePracticePreventLeave(practiceId, next);
        router.refresh();
      } catch {
        setPreventLeave(!next);
      }
    });
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
      <label htmlFor="adaptive-prevent-leave-toggle" className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <input
          id="adaptive-prevent-leave-toggle"
          type="checkbox"
          checked={preventLeave}
          disabled={isPending}
          onChange={e => handleChange(e.target.checked)}
          className="size-4 rounded border accent-primary disabled:opacity-50"
        />
        {t('teacher_label')}
      </label>
      {preventLeave && (
        <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
          {t('badge_on')}
        </span>
      )}
      <p className="w-full text-xs text-muted-foreground">{t('teacher_hint')}</p>
    </div>
  );
}
