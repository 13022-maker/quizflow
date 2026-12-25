import { describe, expect, it } from 'vitest';

import {
  buildExistingQuestionsNote,
  dedupeGeneratedQuestions,
  isDuplicateStem,
  normalizeStemForDedup,
  stemSimilarity,
} from './questionDedup';

describe('normalizeStemForDedup / stemSimilarity', () => {
  it('標點空白全半形不影響比對；克漏字答案不參與比對', () => {
    expect(normalizeStemForDedup('下列何者正確？')).toBe(normalizeStemForDedup('下列何者正確'));
    expect(stemSimilarity('光合作用需要[[陽光]]和[[水]]', '光合作用需要[[氧氣]]和[[土]]')).toBe(1);
  });

  it('完全相同或只差標點 → 重複', () => {
    expect(isDuplicateStem('下列何者是 TCP 的特性？', '下列何者是TCP的特性')).toBe(true);
  });

  it('平行題只差關鍵詞（TCP vs UDP）→ 不誤殺', () => {
    const a = '下列何者是 TCP 傳輸協定的主要特性？';
    const b = '下列何者是 UDP 傳輸協定的主要特性？';

    expect(stemSimilarity(a, b)).toBeLessThan(0.93);
    expect(isDuplicateStem(a, b)).toBe(false);
  });

  it('換句話說的近似題（長題幹只改少數字）→ 重複', () => {
    const a = '在作業系統中，當行程等待的事件發生後，它會從等待狀態轉移到哪一個狀態？';
    const b = '在作業系統中，當行程等待的事件發生後，它會從等待狀態轉換到哪一個狀態？';

    expect(isDuplicateStem(a, b)).toBe(true);
  });

  it('短題幹只認完全相同，不靠相似度誤殺', () => {
    expect(isDuplicateStem('何者正確', '何者錯誤')).toBe(false);
    expect(isDuplicateStem('何者正確', '何者正確')).toBe(true);
  });
});

describe('dedupeGeneratedQuestions', () => {
  it('同批內重複移除後面的，保留第一題', () => {
    const result = dedupeGeneratedQuestions([
      { question: '下列何者是 TCP 的特性？' },
      { question: '下列何者是 UDP 的特性？' },
      { question: '下列何者是TCP的特性' },
    ]);

    expect(result.questions).toHaveLength(2);
    expect(result.removed).toEqual([{ index: 2, reason: 'duplicate_in_batch' }]);
  });

  it('與現有題目近似重複移除並標 duplicate_existing', () => {
    const result = dedupeGeneratedQuestions(
      [
        { question: '下列何者是 TCP 傳輸協定的主要特性？' },
        { question: 'DNS 查詢的第一步通常是向哪一台伺服器發出請求？' },
      ],
      ['下列何者是 TCP 傳輸協定的主要特性'],
    );

    expect(result.questions).toHaveLength(1);
    expect(result.removed).toEqual([{ index: 0, reason: 'duplicate_existing' }]);
  });

  it('沒題幹的題目不刪（交匯入驗證處理）', () => {
    const result = dedupeGeneratedQuestions([{ question: '' }, { question: '下列何者正確？' }]);

    expect(result.questions).toHaveLength(2);
    expect(result.removed).toEqual([]);
  });
});

describe('buildExistingQuestionsNote', () => {
  it('沒有現有題目回傳空字串（prompt 不變）', () => {
    expect(buildExistingQuestionsNote([])).toBe('');
  });

  it('列出現有題幹、去掉克漏字答案、截斷長題幹、上限 50 題', () => {
    const note = buildExistingQuestionsNote([
      '光合作用需要[[陽光||sunlight]]和[[水]]。',
      '長'.repeat(200),
      ...Array.from({ length: 60 }, (_, i) => `題目${i}`),
    ]);

    expect(note).toContain('避開已有題目');
    expect(note).toContain('光合作用需要___和___');
    expect(note).not.toContain('sunlight');
    expect(note).not.toContain('長'.repeat(121));
    expect(note).toContain('50. ');
    expect(note).not.toContain('51. ');
  });
});
