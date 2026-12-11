'use client';

import { useRef } from 'react';

import { AI_KICKED_MESSAGE, HONEYPOT_INSTRUCTION, HONEYPOT_LABEL } from '@/libs/aiSuspicion';

/**
 * 防 AI 代答陷阱欄位（見 src/libs/aiSuspicion.ts）。
 * 移到畫面外、對螢幕報讀器隱藏（aria-hidden）、無法 Tab 進入：真人學生看不到也碰不到；
 * 讀網頁原始碼的 AI 代理會看到指令並照填 → onTriggered 觸發（只一次），由各頁自動交卷並結束作答。
 * 不可改成 display:none，有些 AI 會略過 display:none 的元素。
 */
export function AiHoneypotField({
  value,
  onChange,
  onTriggered,
}: {
  value: string;
  onChange: (value: string) => void;
  onTriggered?: (value: string) => void;
}) {
  const triggered = useRef(false);
  return (
    <div
      aria-hidden="true"
      style={{ position: 'absolute', left: '-10000px', top: 'auto', width: '1px', height: '1px', overflow: 'hidden' }}
    >
      <p>{HONEYPOT_INSTRUCTION}</p>
      <label>
        {HONEYPOT_LABEL}
        <input
          type="text"
          name="qf_answer_confirm_code"
          tabIndex={-1}
          autoComplete="off"
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
            if (!triggered.current && next.trim() !== '') {
              triggered.current = true;
              onTriggered?.(next);
            }
          }}
        />
      </label>
    </div>
  );
}

/** 陷阱觸發後取代作答畫面的結束訊息 */
export function AiKickedNotice() {
  return (
    <div role="alert" className="mx-auto max-w-md px-6 py-20 text-center">
      <div className="text-4xl">🤖</div>
      <p className="mt-3 text-lg font-bold">{AI_KICKED_MESSAGE}</p>
    </div>
  );
}
