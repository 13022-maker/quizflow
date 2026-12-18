import { describe, expect, it } from 'vitest';

import {
  allocateBloomCounts,
  buildBloomMixRule,
  buildBloomQualityRule,
  buildBloomTagRule,
  DEFAULT_BLOOM_MIX,
  lowLevelShare,
  normalizeBloomLevel,
  parseBloomMix,
  parseBloomTags,
  resolveBloomOptions,
} from './bloomTagging';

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

describe('parseBloomMix', () => {
  it('合法配比（總和 100）照收，缺的層級補 0', () => {
    expect(parseBloomMix({ 記憶: 40, 理解: 40, 應用: 20 })).toEqual({
      記憶: 40,
      理解: 40,
      應用: 20,
      分析: 0,
      評鑑: 0,
      創造: 0,
    });
  });

  it('接受 JSON 字串（上傳教材出題用 FormData 傳）與英文 key', () => {
    expect(parseBloomMix('{"remember":50,"evaluate":50}')).toMatchObject({ 記憶: 50, 評鑑: 50, 創造: 0 });
  });

  it('總和不是 100、負數、非整數、未知層級或壞 JSON 一律回 null', () => {
    expect(parseBloomMix({ 記憶: 50, 理解: 40 })).toBeNull();
    expect(parseBloomMix({ 記憶: 110, 理解: -10 })).toBeNull();
    expect(parseBloomMix({ 記憶: 50.5, 理解: 49.5 })).toBeNull();
    expect(parseBloomMix({ 綜合: 100 })).toBeNull();
    expect(parseBloomMix('{壞掉')).toBeNull();
    expect(parseBloomMix(undefined)).toBeNull();
  });

  it('預設配比對齊雙向細目表：記憶＋理解 ≤ 70%', () => {
    expect(DEFAULT_BLOOM_MIX).toEqual({ 記憶: 30, 理解: 30, 應用: 20, 分析: 10, 評鑑: 5, 創造: 5 });
    expect(lowLevelShare(DEFAULT_BLOOM_MIX)).toBe(60);
  });
});

describe('allocateBloomCounts', () => {
  it('10 題套預設配比：最大餘數法，同餘數時低層級優先 → 3/3/2/1/1/0', () => {
    expect(allocateBloomCounts(DEFAULT_BLOOM_MIX, 10)).toEqual({
      記憶: 3,
      理解: 3,
      應用: 2,
      分析: 1,
      評鑑: 1,
      創造: 0,
    });
  });

  it('20 題套預設配比剛好整除 → 6/6/4/2/1/1', () => {
    expect(allocateBloomCounts(DEFAULT_BLOOM_MIX, 20)).toEqual({
      記憶: 6,
      理解: 6,
      應用: 4,
      分析: 2,
      評鑑: 1,
      創造: 1,
    });
  });

  it('5 題：1.5/1.5/1/0.5/0.25/0.25 → 2/2/1/0/0/0', () => {
    expect(allocateBloomCounts(DEFAULT_BLOOM_MIX, 5)).toEqual({
      記憶: 2,
      理解: 2,
      應用: 1,
      分析: 0,
      評鑑: 0,
      創造: 0,
    });
  });
});

describe('buildBloomMixRule', () => {
  it('列出各層級題數（0 題的層級不列），總題數為所有題型合計', () => {
    const rule = buildBloomMixRule(DEFAULT_BLOOM_MIX, 10, { allowCreate: true });

    expect(rule).toContain('本次所有題型合計 10 題');
    expect(rule).toContain('記憶 3 題、理解 3 題、應用 2 題、分析 1 題、評鑑 1 題');
    expect(rule).not.toContain('創造 0 題');
  });

  it('沒有勾選簡答題時不出創造題，創造的比例併入評鑑', () => {
    const rule = buildBloomMixRule(DEFAULT_BLOOM_MIX, 20, { allowCreate: false });

    expect(rule).toContain('評鑑 2 題');
    expect(rule).not.toMatch(/創造 \d+ 題/);
    expect(rule).toContain('本次沒有簡答題，不出創造題');
  });
});

describe('buildBloomQualityRule', () => {
  it('評鑑題要求題幹給判準；創造題要求簡答並在 answer 附評分規準', () => {
    const rule = buildBloomQualityRule();

    expect(rule).toContain('評鑑題');
    expect(rule).toContain('判準');
    expect(rule).toContain('創造題');
    expect(rule).toContain('評分規準');
  });
});

describe('resolveBloomOptions', () => {
  const base = { types: ['mc', 'short'], countPerType: 5 };

  it('什麼都沒指定：不標註、prompt 不變', () => {
    expect(resolveBloomOptions({ ...base })).toEqual({ tag: false, promptSuffix: '', overridesFramework: false });
  });

  it('選了單一 Bloom 命題框架：自動逐題標註並套命題品質規則', () => {
    const r = resolveBloomOptions({ ...base, framework: 'bloom-evaluate' });

    expect(r.tag).toBe(true);
    expect(r.overridesFramework).toBe(false);
    expect(r.promptSuffix).toContain('【Bloom 認知層級逐題標註】');
    expect(r.promptSuffix).toContain('【評鑑／創造題命題規則】');
    expect(r.promptSuffix).not.toContain('【Bloom 認知層級配比】');
  });

  it('帶配比：總題數＝每題型題數 × 題型數，配比蓋過單一 Bloom 框架', () => {
    const r = resolveBloomOptions({ ...base, framework: 'bloom-remember', bloomMix: DEFAULT_BLOOM_MIX });

    expect(r.tag).toBe(true);
    expect(r.overridesFramework).toBe(true);
    expect(r.promptSuffix).toContain('本次所有題型合計 10 題');
  });

  it('配比不會蓋過非 Bloom 的框架（例如 108 課綱）', () => {
    expect(resolveBloomOptions({ ...base, framework: '108-jhs-math', bloomMix: DEFAULT_BLOOM_MIX }).overridesFramework).toBe(false);
  });

  it('配比不合法時視為沒帶，但 withBloom 仍照常標註', () => {
    const r = resolveBloomOptions({ ...base, withBloom: true, bloomMix: { 記憶: 10 } });

    expect(r.tag).toBe(true);
    expect(r.promptSuffix).not.toContain('【Bloom 認知層級配比】');
  });
});
