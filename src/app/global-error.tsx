'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

export default function GlobalError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[global-error]', props.error);
    Sentry.captureException(props.error);
  }, [props.error]);

  return (
    <html lang="zh-Hant">
      <body style={{ margin: 0, fontFamily: 'system-ui, -apple-system, sans-serif', background: '#f8fafc', color: '#0f172a' }}>
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div style={{ maxWidth: '420px', width: '100%', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '32px 24px', textAlign: 'center', boxShadow: '0 4px 16px rgba(15, 23, 42, 0.06)' }}>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 700 }}>系統發生未預期的錯誤</h1>
            <p style={{ marginTop: '10px', fontSize: '14px', color: '#475569', lineHeight: 1.6 }}>
              很抱歉，頁面暫時無法正常顯示。請點下方按鈕重新載入，或稍後再試一次。
            </p>
            {props.error.digest && (
              <p style={{ marginTop: '8px', fontSize: '12px', fontFamily: 'monospace', color: '#64748b' }}>
                錯誤代碼：
                {props.error.digest}
              </p>
            )}
            <button
              type="button"
              onClick={() => props.reset()}
              style={{ marginTop: '20px', padding: '10px 20px', fontSize: '14px', fontWeight: 600, color: '#fff', background: '#1e5a8a', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
            >
              重新載入
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
