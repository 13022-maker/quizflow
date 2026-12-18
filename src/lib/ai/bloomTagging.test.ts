import { describe, expect, it } from 'vitest';

import { buildBloomTagRule, normalizeBloomLevel, parseBloomTags } from './bloomTagging';

describe('normalizeBloomLevel', () => {
  it('六個中文層級原樣接受', () => {
    expect(normalizeBloomLevel('記憶')).toBe('記憶');
    expect(normalizeBloomLevel('創造')).toBe('創造');
  });

  it('英文 key 與「評估」別名轉成統一的中文用語', () => {
    expect(normalizeBloomLevel('analyze')).toBe('分析');
    expect(normalizeBloomLevel('Evaluate')).toBe('評鑑');
    expect(normalizeBloomLevel('評估')).toBe('評鑑');
  });

  it('無法辨識或非字串一律回 null（不猜）', () => {
    expect(normalizeBloomLevel('綜合')).toBeNull();
    expect(normalizeBloomLevel(3)).toBeNull();
    expect(normalizeBloomLevel(undefined)).toBeNull();
  });
});

describe('parseBloomTags', () => {
  it('合法欄位轉成 bloomLevel / learningObjective / difficulty', () => {
    expect(parseBloomTags({ bloom_level: '應用', learning_objective: ' 能計算面積 ', difficulty: 3 })).toEqual({
      bloomLevel: '應用',
      learningObjective: '能計算面積',
      difficulty: 3,
    });
  });

  it('難度與層級無關：記憶題也可以是難度 5', () => {
    expect(parseBloomTags({ bloom_level: '記憶', learning_objective: '', difficulty: 5 })).toEqual({
      bloomLevel: '記憶',
      learningObjective: '',
      difficulty: 5,
    });
  });

  it('難度超出 1–5 或非整數時視為未判定，不影響層級', () => {
    expect(parseBloomTags({ bloom_level: '創造', difficulty: 6 })).toEqual({
      bloomLevel: '創造',
      learningObjective: '',
      difficulty: null,
    });
    expect(parseBloomTags({ bloom_level: '分析', difficulty: 2.5 }).difficulty).toBeNull();
  });

  it('AI 漏給或亂給層級時回 null，不硬貼預設值', () => {
    expect(parseBloomTags({ question: '題目' })).toEqual({
      bloomLevel: null,
      learningObjective: '',
      difficulty: null,
    });
    expect(parseBloomTags(null).bloomLevel).toBeNull();
  });
});

describe('buildBloomTagRule', () => {
  it('要求逐題輸出三個欄位，列出六個層級，並說明層級不等於難度', () => {
    const rule = buildBloomTagRule();

    expect(rule).toContain('"bloom_level"');
    expect(rule).toContain('"learning_objective"');
    expect(rule).toContain('"difficulty"');
    expect(rule).toContain('記憶、理解、應用、分析、評鑑、創造');
    expect(rule).toContain('層級不等於難度');
  });
});
