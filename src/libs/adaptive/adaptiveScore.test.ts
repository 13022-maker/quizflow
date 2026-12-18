import { describe, expect, it } from 'vitest';

import { calcAdaptiveScore } from './adaptiveScore';
import type { KnowledgeDiagnosis } from './engine';

const diag = (status: KnowledgeDiagnosis['status'], mastery: number, attempts: number) =>
  ({ knowledgeId: `k${mastery}`, name: 'k', status, mastery, attempts }) as unknown as KnowledgeDiagnosis;

describe('calcAdaptiveScore', () => {
  // 已解鎖兩個知識點 mastery 0.9、0.7 → 平均 0.8 → 80 分；作答 3+2+0=5 次
  const diagnosis = [diag('mastered', 0.9, 3), diag('learning', 0.7, 2), diag('locked', 0.1, 0)];

  it('一般學生照精熟度算分', () => {
    expect(calcAdaptiveScore(diagnosis)).toEqual({ score: 80, totalAttempts: 5 });
  });

  it('防 AI 代答：陷阱觸發的學生以 0 分計算，作答次數照實列', () => {
    expect(calcAdaptiveScore(diagnosis, { aiKicked: true })).toEqual({ score: 0, totalAttempts: 5 });
  });
});
