/**
 * 精簡版／完整版介面模式（2026-12）
 *
 * 精簡版只留一條主線：出題 → 分享 → 看成績，進階功能隨發佈份數逐步解鎖。
 * 模式存在 cookie（不改資料庫）；老師沒選過時，測驗少於門檻的新老師預設精簡版，
 * 老用戶維持完整版。本檔只放純函數，server 端讀 cookie / 查 DB 在 uiModeServer.ts。
 */

export type UiMode = 'simple' | 'full';

export const UI_MODE_COOKIE = 'qf_ui_mode';

/** 沒選過模式時，測驗數「少於」此門檻預設精簡版 */
export const SIMPLE_MODE_QUIZ_THRESHOLD = 3;

export function parseUiMode(value: string | undefined | null): UiMode | null {
  return value === 'simple' || value === 'full' ? value : null;
}

export function resolveUiMode(cookieValue: string | undefined | null, totalQuizCount: number): UiMode {
  const chosen = parseUiMode(cookieValue);
  if (chosen) {
    return chosen;
  }
  return totalQuizCount < SIMPLE_MODE_QUIZ_THRESHOLD ? 'simple' : 'full';
}

export type CoreLoopStep = 'create' | 'share' | 'response';

export type CoreLoopProgress = {
  created: boolean;
  shared: boolean;
  gotResponse: boolean;
  doneCount: number;
  nextStep: CoreLoopStep | null;
};

/** 精簡版首頁的三步進度：出題 → 分享給學生 → 收到第一份作答 */
export function getCoreLoopProgress(stats: {
  totalQuizCount: number;
  publishedCount: number;
  totalResponses: number;
}): CoreLoopProgress {
  const created = stats.totalQuizCount > 0;
  const shared = stats.publishedCount > 0;
  const gotResponse = stats.totalResponses > 0;
  const doneCount = [created, shared, gotResponse].filter(Boolean).length;
  const nextStep: CoreLoopStep | null = !created
    ? 'create'
    : !shared
        ? 'share'
        : !gotResponse
            ? 'response'
            : null;
  return { created, shared, gotResponse, doneCount, nextStep };
}

export type SimpleUnlockKey = 'word-export' | 'live-mode' | 'vocab' | 'adaptive';

export type SimpleUnlock = {
  key: SimpleUnlockKey;
  emoji: string;
  title: string;
  description: string;
  href: string;
  unlockAt: number;
  unlocked: boolean;
  remaining: number;
};

const UNLOCK_DEFS: Omit<SimpleUnlock, 'unlocked' | 'remaining'>[] = [
  {
    key: 'word-export',
    emoji: '📥',
    title: '匯出 Word 考卷',
    description: '一鍵產出學校段考格式的學生卷與老師卷',
    href: '/dashboard/quizzes',
    unlockAt: 1,
  },
  {
    key: 'live-mode',
    emoji: '🎮',
    title: 'Live Mode 課堂競賽',
    description: '全班同步搶答、即時排行榜，課堂氣氛立刻熱起來',
    href: '/dashboard/quizzes',
    unlockAt: 3,
  },
  {
    key: 'vocab',
    emoji: '🔤',
    title: 'AI 單字卡',
    description: '輸入單字，AI 生成卡片與發音練習',
    href: '/dashboard/vocab',
    unlockAt: 5,
  },
  {
    key: 'adaptive',
    emoji: '🧭',
    title: '適性學習',
    description: '依學生程度自動調整題目難度',
    href: '/dashboard/adaptive',
    unlockAt: 5,
  },
];

/** 精簡版逐步解鎖：依已發佈份數決定哪些進階功能出現在首頁 */
export function getSimpleUnlocks(publishedCount: number): SimpleUnlock[] {
  return UNLOCK_DEFS.map(def => ({
    ...def,
    unlocked: publishedCount >= def.unlockAt,
    remaining: Math.max(0, def.unlockAt - publishedCount),
  }));
}
