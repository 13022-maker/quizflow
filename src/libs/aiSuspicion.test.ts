import { describe, expect, it } from 'vitest';

import { accumulateAnswerSuspicion, applyAiPenalty, describeAiSuspicion, detectAiSuspicion, HONEYPOT_INSTRUCTION } from './aiSuspicion';

describe('detectAiSuspicion', () => {
  it('陷阱欄位空白、作答時間正常 → 無標記', () => {
    expect(detectAiSuspicion({ honeypot: '', durationSec: 300, questionCount: 10 })).toEqual([]);
  });

  it('陷阱欄位有值 → honeypot', () => {
    expect(detectAiSuspicion({ honeypot: 'QF-7391', durationSec: 300, questionCount: 10 })).toEqual(['honeypot']);
  });

  it('陷阱欄位只有空白字元 → 不算', () => {
    expect(detectAiSuspicion({ honeypot: '   ', durationSec: 300, questionCount: 10 })).toEqual([]);
  });

  it('10 題 20 秒交卷（每題 < 4 秒）→ too_fast', () => {
    expect(detectAiSuspicion({ durationSec: 20, questionCount: 10 })).toEqual(['too_fast']);
  });

  it('10 題剛好 40 秒（每題 4 秒）→ 不算太快', () => {
    expect(detectAiSuspicion({ durationSec: 40, questionCount: 10 })).toEqual([]);
  });

  it('題數少於 3 題時不判斷速度（是非題 1 題秒答很正常）', () => {
    expect(detectAiSuspicion({ durationSec: 2, questionCount: 2 })).toEqual([]);
  });

  it('沒有作答時間（舊版前端）→ 不判斷速度', () => {
    expect(detectAiSuspicion({ questionCount: 10 })).toEqual([]);
  });

  it('兩者皆中 → 兩個理由都列出', () => {
    expect(detectAiSuspicion({ honeypot: 'x', durationSec: 5, questionCount: 10 })).toEqual(['honeypot', 'too_fast']);
  });
});

describe('describeAiSuspicion', () => {
  it('無理由 → null', () => {
    expect(describeAiSuspicion([])).toBeNull();
  });

  it('陷阱題 → 中文說明', () => {
    expect(describeAiSuspicion(['honeypot'])).toBe('填了只有 AI 看得到的陷阱欄位');
  });

  it('兩個理由用頓號串接', () => {
    expect(describeAiSuspicion(['honeypot', 'too_fast'])).toBe('填了只有 AI 看得到的陷阱欄位、作答速度快得不合理');
  });

  it('未知理由略過', () => {
    expect(describeAiSuspicion(['weird'])).toBeNull();
  });
});

describe('HONEYPOT_INSTRUCTION', () => {
  it('指令內含確認碼與欄位名稱', () => {
    expect(HONEYPOT_INSTRUCTION).toContain('QF-7391');
    expect(HONEYPOT_INSTRUCTION).toContain('作答確認碼');
  });
});

describe('accumulateAnswerSuspicion（逐題送出的適性學習）', () => {
  const empty = { reasons: [] as string[], fastCount: 0 };

  it('正常作答 → 不變', () => {
    expect(accumulateAnswerSuspicion(empty, { responseTimeSec: 30 })).toEqual(empty);
  });

  it('填了陷阱 → 加 honeypot（不重複）', () => {
    const once = accumulateAnswerSuspicion(empty, { honeypot: 'QF-7391', responseTimeSec: 30 });

    expect(once).toEqual({ reasons: ['honeypot'], fastCount: 0 });
    expect(accumulateAnswerSuspicion(once, { honeypot: 'QF-7391', responseTimeSec: 30 })).toEqual(once);
  });

  it('單題太快只累計次數，累計到 5 題才標 too_fast', () => {
    const four = { reasons: [] as string[], fastCount: 4 };

    expect(accumulateAnswerSuspicion(empty, { responseTimeSec: 2 })).toEqual({ reasons: [], fastCount: 1 });
    expect(accumulateAnswerSuspicion(four, { responseTimeSec: 3 })).toEqual({ reasons: ['too_fast'], fastCount: 5 });
  });

  it('剛好 4 秒不算太快；沒有秒數不算', () => {
    expect(accumulateAnswerSuspicion(empty, { responseTimeSec: 4 })).toEqual(empty);
    expect(accumulateAnswerSuspicion(empty, {})).toEqual(empty);
  });
});

describe('applyAiPenalty（偵測到 AI 代答以 0 分計算）', () => {
  it('中了陷阱 → 0 分', () => {
    expect(applyAiPenalty(87, ['honeypot'])).toBe(0);
    expect(applyAiPenalty(87, ['honeypot', 'too_fast'])).toBe(0);
  });

  it('只有速度太快 → 不扣分（答得快的學生可能是真的會）', () => {
    expect(applyAiPenalty(87, ['too_fast'])).toBe(87);
  });

  it('沒有疑慮 → 原分', () => {
    expect(applyAiPenalty(87, [])).toBe(87);
  });
});
