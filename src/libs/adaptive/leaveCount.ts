/**
 * 適性學習驗證模式 — 離開頁面次數（leaveCount）純邏輯
 * 沿用一般測驗考試模式的語意（quiz.preventLeave / response.leaveCount），
 * 差別在適性學習是逐題送出、可續學，沒有單一交卷時刻：
 * 學生端累計本次開啟頁面後的離開次數，每次送出答案／完成課文時
 * 只夾帶「尚未回報的新增次數」（delta），伺服器端累加進
 * adaptive_student_state.leave_count，跨次續學不重複計、也不漏計。
 */

/** 單次送出可接受的最大新增離開次數（正常作答遠低於此，超過視為竄改） */
export const MAX_LEAVE_COUNT_DELTA = 100;

/**
 * 驗證學生端送來的 leaveCountDelta。
 * 未傳入（undefined／null）視為 0，讓舊版學生端向後相容；
 * 非整數、負數或異常大回傳 null，呼叫端應回 400。
 */
export function parseLeaveCountDelta(value: unknown): number | null {
  if (value === undefined || value === null) {
    return 0;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }
  if (value < 0 || value > MAX_LEAVE_COUNT_DELTA) {
    return null;
  }
  return value;
}

/** 本次尚未回報給伺服器的離開次數（總數 − 已回報數，不小於 0） */
export function pendingLeaveDelta(totalLeaveCount: number, reportedLeaveCount: number): number {
  return Math.max(0, totalLeaveCount - reportedLeaveCount);
}

/** 是否啟動離開偵測：驗證模式開啟、學生已加入、尚未完課才偵測 */
export function shouldTrackLeave(options: {
  preventLeave: boolean;
  joined: boolean;
  completed: boolean;
}): boolean {
  return options.preventLeave && options.joined && !options.completed;
}

/** 警告等級：null（無）／'warning'（1–2 次黃色）／'danger'（3+ 次紅色），與一般測驗一致 */
export function leaveWarningLevel(leaveCount: number): 'warning' | 'danger' | null {
  if (leaveCount >= 3) {
    return 'danger';
  }
  if (leaveCount >= 1) {
    return 'warning';
  }
  return null;
}
