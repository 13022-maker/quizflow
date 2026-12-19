'use client';

/** 複製抽問名單純文字（老師貼到備忘錄或 LINE 提醒自己巡視時照著問） */
import { useState } from 'react';

export function CopySpotCheckButton({
  text,
  label,
  copiedLabel,
}: {
  text: string;
  label: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 剪貼簿權限被拒時不中斷，名單仍顯示在畫面上可手動抄
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted ${
        copied ? 'text-emerald-600' : ''
      }`}
    >
      {copied ? copiedLabel : label}
    </button>
  );
}
