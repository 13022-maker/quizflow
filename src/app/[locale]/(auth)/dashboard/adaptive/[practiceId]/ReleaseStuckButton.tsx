'use client';

/**
 * 解除卡關按鈕（班級儀表板「需要老師協助」清單）
 * 老師當面協助後按下：清除該生在該知識點的卡關標記，題目重新開放作答。
 */
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { releaseAdaptiveStuck } from '@/actions/adaptiveActions';

export function ReleaseStuckButton({
  practiceId,
  studentKey,
  knowledgeId,
}: {
  practiceId: number;
  studentKey: string;
  knowledgeId: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  return (
    <button
      type="button"
      disabled={isPending}
      onClick={() => {
        setFailed(false);
        startTransition(async () => {
          try {
            await releaseAdaptiveStuck(practiceId, studentKey, knowledgeId);
            router.refresh();
          } catch {
            setFailed(true);
          }
        });
      }}
      className="rounded-md border bg-background px-2.5 py-1 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50"
    >
      {isPending ? '處理中…' : failed ? '失敗，再試一次' : '我已協助，讓他繼續'}
    </button>
  );
}
