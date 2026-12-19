import { describe, expect, it } from 'vitest';

import {
  type DiagnosisEntry,
  isLeaveFlagged,
  type StudentDiagnosisInput,
  suggestTier,
  summarizeClassDiagnosis,
} from './classDiagnosis';

function entry(
  knowledgeId: string,
  status: DiagnosisEntry['status'],
  mastery: number,
  attempts = status === 'locked' ? 0 : 3,
): DiagnosisEntry {
  return { knowledgeId, name: knowledgeId, status, mastery, attempts };
}

function student(
  diagnosis: DiagnosisEntry[],
  extra: Partial<StudentDiagnosisInput> = {},
): StudentDiagnosisInput {
  return { diagnosis, ...extra };
}

describe('summarizeClassDiagnosis', () => {
  it('空班級：no_data、無最低知識點', () => {
    const s = summarizeClassDiagnosis([]);

    expect(s.totalStudents).toBe(0);
    expect(s.weakest).toBeNull();
    expect(s.advice).toBe('no_data');
    expect(s.flaggedCount).toBe(0);
  });

  it('平均掌握率只算已開始（非 locked）學生，locked 初始值不拉低平均', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'mastered', 0.9), entry('k2', 'locked', 0.1)]),
      student([entry('k1', 'learning', 0.5), entry('k2', 'locked', 0.1)]),
    ]);

    expect(s.knowledge[0]?.avgMastery).toBeCloseTo(0.7);
    expect(s.knowledge[1]?.avgMastery).toBeNull();
    expect(s.knowledge[1]?.lockedCount).toBe(2);
    expect(s.weakest?.knowledgeId).toBe('k1');
  });

  it('最低知識點 < 50% → reteach（全班重講換例子）', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'learning', 0.3), entry('k2', 'mastered', 0.9)]),
      student([entry('k1', 'learning', 0.4), entry('k2', 'mastered', 0.95)]),
    ]);

    expect(s.weakest?.knowledgeId).toBe('k1');
    expect(s.advice).toBe('reteach');
  });

  it('最低知識點 50–80% → peer_teaching（小組互教）', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'learning', 0.6)]),
      student([entry('k1', 'learning', 0.7)]),
    ]);

    expect(s.advice).toBe('peer_teaching');
  });

  it('最低知識點 > 80% → challenge（進挑戰）', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'mastered', 0.9), entry('k2', 'mastered', 0.85)]),
    ]);

    expect(s.advice).toBe('challenge');
    expect(s.masteredAllCount).toBe(1);
  });

  it('邊界：剛好 50% 與 80% 都屬 peer_teaching', () => {
    expect(summarizeClassDiagnosis([student([entry('k1', 'learning', 0.5)])]).advice)
      .toBe('peer_teaching');
    expect(summarizeClassDiagnosis([student([entry('k1', 'learning', 0.8)])]).advice)
      .toBe('peer_teaching');
  });

  it('完成率：startedCount 只算有作答者，masteredAllCount 需全部精熟', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'mastered', 0.9), entry('k2', 'mastered', 0.9)]),
      student([entry('k1', 'learning', 0.6), entry('k2', 'locked', 0.1)]),
      student([entry('k1', 'locked', 0.1), entry('k2', 'locked', 0.1)]),
    ]);

    expect(s.startedCount).toBe(2);
    expect(s.masteredAllCount).toBe(1);
    expect(s.totalStudents).toBe(3);
  });

  it('被標記人數：AI 標記與 leaveCount danger 取聯集，同一人不重複計', () => {
    const s = summarizeClassDiagnosis([
      student([entry('k1', 'learning', 0.6)], { aiFlagged: true, leaveCount: 5 }),
      student([entry('k1', 'learning', 0.6)], { leaveCount: 3 }),
      student([entry('k1', 'learning', 0.6)], { leaveCount: 2 }), // 警告等級不列入
      student([entry('k1', 'learning', 0.6)]),
    ]);

    expect(s.aiFlaggedCount).toBe(1);
    expect(s.leaveFlaggedCount).toBe(2);
    expect(s.flaggedCount).toBe(2);
  });
});

describe('isLeaveFlagged', () => {
  it('3 次以上才算異常，1–2 次只是警告', () => {
    expect(isLeaveFlagged(undefined)).toBe(false);
    expect(isLeaveFlagged(0)).toBe(false);
    expect(isLeaveFlagged(2)).toBe(false);
    expect(isLeaveFlagged(3)).toBe(true);
  });
});

describe('suggestTier', () => {
  it('全部精熟 → C 挑戰', () => {
    expect(suggestTier([entry('k1', 'mastered', 0.9), entry('k2', 'mastered', 0.85)])).toBe('C');
  });

  it('已開始但有知識點 < 50% → A 鷹架', () => {
    expect(suggestTier([entry('k1', 'learning', 0.3), entry('k2', 'locked', 0.1)])).toBe('A');
  });

  it('學習中且掌握率 ≥ 50% → B 標準', () => {
    expect(suggestTier([entry('k1', 'mastered', 0.9), entry('k2', 'learning', 0.6)])).toBe('B');
  });

  it('尚未開始（全 locked）→ B 標準起步，不先貼 A 標籤', () => {
    expect(suggestTier([entry('k1', 'locked', 0.1), entry('k2', 'locked', 0.1)])).toBe('B');
    expect(suggestTier([])).toBe('B');
  });
});
