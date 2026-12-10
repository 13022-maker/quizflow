// 精簡版／完整版介面模式：模式判定、核心流程進度、逐步解鎖

import { describe, expect, it } from 'vitest';

import {
  getCoreLoopProgress,
  getSimpleUnlocks,
  parseUiMode,
  resolveUiMode,
  SIMPLE_MODE_QUIZ_THRESHOLD,
} from './uiMode';

describe('parseUiMode', () => {
  it('只接受 simple / full，其餘一律 null', () => {
    expect(parseUiMode('simple')).toBe('simple');
    expect(parseUiMode('full')).toBe('full');
    expect(parseUiMode('SIMPLE')).toBeNull();
    expect(parseUiMode('')).toBeNull();
    expect(parseUiMode(undefined)).toBeNull();
  });
});

describe('resolveUiMode', () => {
  it('門檻為 3 份測驗', () => {
    expect(SIMPLE_MODE_QUIZ_THRESHOLD).toBe(3);
  });

  it('沒選過：測驗 0 份的新老師 → 精簡版', () => {
    expect(resolveUiMode(undefined, 0)).toBe('simple');
  });

  it('沒選過：2 份 → 精簡版', () => {
    expect(resolveUiMode(undefined, 2)).toBe('simple');
  });

  it('沒選過：剛好 3 份 → 完整版（老用戶維持原樣）', () => {
    expect(resolveUiMode(undefined, 3)).toBe('full');
  });

  it('老師自己選過就以選擇為準', () => {
    expect(resolveUiMode('full', 0)).toBe('full');
    expect(resolveUiMode('simple', 120)).toBe('simple');
  });

  it('cookie 值不合法時當作沒選過', () => {
    expect(resolveUiMode('garbage', 0)).toBe('simple');
    expect(resolveUiMode('garbage', 10)).toBe('full');
  });
});

describe('getCoreLoopProgress', () => {
  it('全新帳號：三步都沒完成，下一步是出題', () => {
    expect(getCoreLoopProgress({ totalQuizCount: 0, publishedCount: 0, totalResponses: 0 })).toEqual({
      created: false,
      shared: false,
      gotResponse: false,
      doneCount: 0,
      nextStep: 'create',
    });
  });

  it('建了草稿還沒發佈：下一步是分享', () => {
    expect(getCoreLoopProgress({ totalQuizCount: 1, publishedCount: 0, totalResponses: 0 })).toEqual({
      created: true,
      shared: false,
      gotResponse: false,
      doneCount: 1,
      nextStep: 'share',
    });
  });

  it('已發佈但沒人作答：下一步是等作答', () => {
    expect(getCoreLoopProgress({ totalQuizCount: 1, publishedCount: 1, totalResponses: 0 })).toEqual({
      created: true,
      shared: true,
      gotResponse: false,
      doneCount: 2,
      nextStep: 'response',
    });
  });

  it('三步都完成', () => {
    expect(getCoreLoopProgress({ totalQuizCount: 2, publishedCount: 1, totalResponses: 5 })).toEqual({
      created: true,
      shared: true,
      gotResponse: true,
      doneCount: 3,
      nextStep: null,
    });
  });
});

describe('getSimpleUnlocks', () => {
  it('依已發佈份數 1 / 3 / 5 逐步解鎖', () => {
    const unlocks = getSimpleUnlocks(0);

    expect(unlocks.map(u => [u.key, u.unlockAt])).toEqual([
      ['word-export', 1],
      ['live-mode', 3],
      ['vocab', 5],
      ['adaptive', 5],
    ]);
    expect(unlocks.every(u => !u.unlocked)).toBe(true);
  });

  it('發佈 1 份 → 只解鎖匯出 Word', () => {
    expect(getSimpleUnlocks(1).filter(u => u.unlocked).map(u => u.key)).toEqual(['word-export']);
  });

  it('發佈 3 份 → 解鎖 Word 與 Live Mode', () => {
    expect(getSimpleUnlocks(3).filter(u => u.unlocked).map(u => u.key)).toEqual(['word-export', 'live-mode']);
  });

  it('發佈 5 份 → 全部解鎖', () => {
    expect(getSimpleUnlocks(5).every(u => u.unlocked)).toBe(true);
  });

  it('remaining 為距離解鎖還差幾份（已解鎖為 0）', () => {
    expect(getSimpleUnlocks(2).map(u => u.remaining)).toEqual([0, 1, 3, 3]);
  });
});
