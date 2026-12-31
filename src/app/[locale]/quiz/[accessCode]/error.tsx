'use client';

import { useEffect } from 'react';

export default function QuizError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[quiz-error]', error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="max-w-md rounded-lg border bg-card p-8 text-center">
        <p className="text-lg font-semibold">載入測驗時發生錯誤</p>
        <p className="mt-2 text-sm text-muted-foreground">
          系統暫時發生問題，請重新載入頁面或稍後再試。
        </p>
        {error.digest && (
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            錯誤代碼：
            {error.digest}
          </p>
        )}
        <button
          type="button"
          onClick={reset}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          重新載入
        </button>
      </div>
    </div>
  );
}
