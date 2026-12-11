import { describe, expect, it } from 'vitest';

import { describeAiSuspicion, detectAiSuspicion } from './aiSuspicion';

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
