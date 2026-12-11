/**
 * 防 AI 代答偵測（例如 Meta Muse 這類能直接操作網頁的 AI 代理）。
 *
 * 只做「標記」不做「阻擋」：老師在成績頁看到標記後自行判斷，
 * 避免誤判直接影響學生成績。
 *
 * 兩種訊號：
 * 1. honeypot：作答頁藏一個人眼看不到、AI 讀網頁時會讀到的「作答確認碼」欄位與指令，
 *    真人學生不會填，AI 照指令填了就留下證據。對「透過眼鏡／鏡頭看螢幕」的 AI 無效。
 * 2. too_fast：整份測驗交卷時間低於「題數 × 每題最低秒數」，讀題時間短得不合理。
 */

/** 隱藏陷阱欄位的指令內容（AI 讀網頁時會看到） */
export const HONEYPOT_CODE = 'QF-7391';

/** 每題最少合理作答秒數，低於此平均值視為太快 */
export const MIN_SECONDS_PER_QUESTION = 4;

/** 題數少於此值不判斷速度（1、2 題秒答很正常） */
export const MIN_QUESTIONS_FOR_SPEED_CHECK = 3;

export type AiSuspectReason = 'honeypot' | 'too_fast';

const REASON_LABELS: Record<AiSuspectReason, string> = {
  honeypot: '填了只有 AI 看得到的陷阱欄位',
  too_fast: '作答速度快得不合理',
};

export function detectAiSuspicion(input: {
  honeypot?: string;
  durationSec?: number;
  questionCount: number;
}): AiSuspectReason[] {
  const reasons: AiSuspectReason[] = [];

  if (input.honeypot && input.honeypot.trim() !== '') {
    reasons.push('honeypot');
  }

  if (
    input.durationSec !== undefined
    && input.questionCount >= MIN_QUESTIONS_FOR_SPEED_CHECK
    && input.durationSec < input.questionCount * MIN_SECONDS_PER_QUESTION
  ) {
    reasons.push('too_fast');
  }

  return reasons;
}

/** 成績頁 / CSV 用的中文說明；無有效理由回傳 null */
export function describeAiSuspicion(reasons: readonly string[]): string | null {
  const labels = reasons
    .filter((r): r is AiSuspectReason => r in REASON_LABELS)
    .map(r => REASON_LABELS[r]);
  return labels.length > 0 ? labels.join('、') : null;
}
