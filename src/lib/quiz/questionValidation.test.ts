import { describe, expect, it } from 'vitest';

import { buildQuestionInsertRows } from './questionRows';
import {
  countValidationReasons,
  formatInvalidQuestionsSummary,
  getPublishBlockers,
  partitionValidQuestions,
  type ValidatableQuestion,
  validateQuestion,
} from './questionValidation';

const IMPORT_OPTS = { requireShortAnswerKey: true };
const PUBLISH_OPTS = { requireShortAnswerKey: false };

function mc(overrides: Partial<ValidatableQuestion> = {}): ValidatableQuestion {
  return {
    type: 'single_choice',
    body: '光合作用發生在哪？',
    options: [
      { id: 'a', text: '葉綠體' },
      { id: 'b', text: '粒線體' },
    ],
    correctAnswers: ['a'],
    ...overrides,
  };
}

describe('validateQuestion', () => {
  it('合格的選擇題回傳空陣列', () => {
    expect(validateQuestion(mc(), IMPORT_OPTS)).toEqual([]);
  });

  it('題幹空白 → empty_body', () => {
    expect(validateQuestion(mc({ body: '  ' }), IMPORT_OPTS)).toContain('empty_body');
  });

  it('選項少於 2 個 → too_few_options', () => {
    expect(validateQuestion(mc({ options: [{ id: 'a', text: '甲' }] }), IMPORT_OPTS))
      .toContain('too_few_options');
  });

  it('選項文字空白 → empty_option；重複文字 → duplicate_option', () => {
    const q = mc({
      options: [
        { id: 'a', text: '甲' },
        { id: 'b', text: '甲' },
        { id: 'c', text: ' ' },
      ],
    });
    const reasons = validateQuestion(q, IMPORT_OPTS);

    expect(reasons).toContain('duplicate_option');
    expect(reasons).toContain('empty_option');
  });

  it('正解空白 → missing_correct_answer（舊版會直接入庫害全班 0 分）', () => {
    expect(validateQuestion(mc({ correctAnswers: null }), IMPORT_OPTS))
      .toContain('missing_correct_answer');
    expect(validateQuestion(mc({ correctAnswers: [] }), IMPORT_OPTS))
      .toContain('missing_correct_answer');
  });

  it('單選題兩個正解 → multiple_correct_answers', () => {
    expect(validateQuestion(mc({ correctAnswers: ['a', 'b'] }), IMPORT_OPTS))
      .toContain('multiple_correct_answers');
  });

  it('正解不在選項裡 → correct_answer_not_in_options', () => {
    expect(validateQuestion(mc({ correctAnswers: ['z'] }), IMPORT_OPTS))
      .toContain('correct_answer_not_in_options');
  });

  it('詳解結論與正解矛盾 → explanation_key_conflict', () => {
    const q = mc({
      options: [
        { id: 'a', text: '9' },
        { id: 'b', text: '3' },
      ],
      correctAnswers: ['a'],
      explanation: '逐步推導後，所以答案是 3。',
    });

    expect(validateQuestion(q, IMPORT_OPTS)).toContain('explanation_key_conflict');
  });

  it('詳解結論與正解一致 → 不誤殺', () => {
    const q = mc({
      options: [
        { id: 'a', text: '9' },
        { id: 'b', text: '3' },
      ],
      correctAnswers: ['b'],
      explanation: '逐步推導後，所以答案是 3。',
    });

    expect(validateQuestion(q, IMPORT_OPTS)).toEqual([]);
  });

  it('是非題正解不合法 → invalid_true_false_answer', () => {
    const q: ValidatableQuestion = {
      type: 'true_false',
      body: 'Q',
      options: [
        { id: 'tf-true', text: '正確' },
        { id: 'tf-false', text: '錯誤' },
      ],
      correctAnswers: null,
    };

    expect(validateQuestion(q, IMPORT_OPTS)).toContain('invalid_true_false_answer');
    expect(validateQuestion({ ...q, correctAnswers: ['tf-true'] }, IMPORT_OPTS)).toEqual([]);
  });

  it('簡答題：匯入時要求正解，發布時不要求（可靠 referenceAnswer 評分）', () => {
    const q: ValidatableQuestion = {
      type: 'short_answer',
      body: '請說明光合作用',
      correctAnswers: null,
      referenceAnswer: '植物利用光能合成葡萄糖',
    };

    expect(validateQuestion(q, IMPORT_OPTS)).toContain('missing_correct_answer');
    expect(validateQuestion(q, PUBLISH_OPTS)).toEqual([]);
  });

  it('簡答題正解是空字串 → empty_correct_answer（發布也擋）', () => {
    const q: ValidatableQuestion = { type: 'short_answer', body: 'Q', correctAnswers: [''] };

    expect(validateQuestion(q, PUBLISH_OPTS)).toContain('empty_correct_answer');
  });

  it('克漏字沒有標記 → cloze_no_blank；正解數不符 → cloze_answer_mismatch', () => {
    expect(validateQuestion(
      { type: 'cloze', body: '沒有標記', correctAnswers: null },
      IMPORT_OPTS,
    )).toContain('cloze_no_blank');
    expect(validateQuestion(
      { type: 'cloze', body: '需要[[陽光]]和[[水]]', correctAnswers: ['陽光'] },
      IMPORT_OPTS,
    )).toContain('cloze_answer_mismatch');
    expect(validateQuestion(
      { type: 'cloze', body: '需要[[陽光]]和[[水]]', correctAnswers: ['陽光', '水'] },
      IMPORT_OPTS,
    )).toEqual([]);
  });

  it('排序題正解必須是完整排列', () => {
    const base: ValidatableQuestion = {
      type: 'ranking',
      body: 'Q',
      options: [
        { id: 'a', text: '甲' },
        { id: 'b', text: '乙' },
        { id: 'c', text: '丙' },
      ],
    };

    expect(validateQuestion({ ...base, correctAnswers: ['b', 'a', 'c'] }, IMPORT_OPTS)).toEqual([]);
    expect(validateQuestion({ ...base, correctAnswers: ['a'] }, IMPORT_OPTS))
      .toContain('rank_not_permutation');
    expect(validateQuestion({ ...base, correctAnswers: ['a', 'a', 'b'] }, IMPORT_OPTS))
      .toContain('rank_not_permutation');
    expect(validateQuestion({ ...base, correctAnswers: null }, IMPORT_OPTS))
      .toContain('rank_not_permutation');
  });

  it('多選題正解至少一個且都在選項內', () => {
    const base = mc({ type: 'multiple_choice' });

    expect(validateQuestion({ ...base, correctAnswers: ['a', 'b'] }, IMPORT_OPTS)).toEqual([]);
    expect(validateQuestion({ ...base, correctAnswers: [] }, IMPORT_OPTS))
      .toContain('missing_correct_answer');
    expect(validateQuestion({ ...base, correctAnswers: ['a', 'z'] }, IMPORT_OPTS))
      .toContain('correct_answer_not_in_options');
  });
});

describe('partitionValidQuestions（匯入路徑）', () => {
  it('文件表格案例經正規化後全部合格，不會被跳過', () => {
    const rows = buildQuestionInsertRows(
      [
        { type: 'mc', question: 'Q1', options: ['甲', '乙'], answer: '(A)' },
        { type: 'mc', question: 'Q2', options: ['甲', '乙'], answer: 'A. 甲' },
        { type: 'tf', question: 'Q3', answer: '對' },
        { type: 'tf', question: 'Q4', answer: true },
        { type: 'tf', question: 'Q5', answer: '正確。' },
      ],
      1,
      1,
    );
    const { valid, invalid } = partitionValidQuestions(rows, IMPORT_OPTS);

    expect(invalid).toEqual([]);
    expect(valid).toHaveLength(5);
  });

  it('排序題對不上、克漏字無標記會被跳過並指出題號與原因', () => {
    const rows = buildQuestionInsertRows(
      [
        { type: 'mc', question: 'Q1', options: ['甲', '乙'], answer: 'A' },
        { type: 'rank', question: 'Q2', options: ['甲', '乙', '丙'], answer: ['甲', '不存在'] },
        { type: 'cloze', question: '沒有標記', answer: 'x' },
      ],
      1,
      1,
    );
    const { valid, invalid } = partitionValidQuestions(rows, IMPORT_OPTS);

    expect(valid).toHaveLength(1);
    expect(invalid).toEqual([
      { index: 1, questionNumber: 2, reasons: ['rank_not_permutation'] },
      { index: 2, questionNumber: 3, reasons: ['cloze_no_blank'] },
    ]);
  });
});

describe('getPublishBlockers（發布閘門）', () => {
  it('空測驗不可發布', () => {
    expect(getPublishBlockers([])).toEqual([{ questionNumber: null, reasons: ['no_questions'] }]);
  });

  it('全部合格可發布', () => {
    expect(getPublishBlockers([mc(), mc({ body: 'Q2' })])).toEqual([]);
  });

  it('有正解空白的題目擋下並指出題號', () => {
    const blockers = getPublishBlockers([mc(), mc({ body: 'Q2', correctAnswers: null })]);

    expect(blockers).toEqual([
      { questionNumber: 2, reasons: ['missing_correct_answer'] },
    ]);
  });

  it('手動簡答題沒有 correctAnswers 不擋發布', () => {
    const q: ValidatableQuestion = {
      type: 'short_answer',
      body: '申論題',
      correctAnswers: null,
      referenceAnswer: '評分要點',
    };

    expect(getPublishBlockers([q])).toEqual([]);
  });
});

describe('formatInvalidQuestionsSummary / countValidationReasons', () => {
  it('摘要含題號與中文原因', () => {
    const summary = formatInvalidQuestionsSummary([
      { questionNumber: 2, reasons: ['missing_correct_answer'] },
      { questionNumber: null, reasons: ['no_questions'] },
    ]);

    expect(summary).toContain('第 2 題');
    expect(summary).toContain('沒有正解');
    expect(summary).toContain('還沒有任何題目');
  });

  it('原因計數只算代碼數量', () => {
    const counts = countValidationReasons([
      { reasons: ['missing_correct_answer', 'empty_body'] },
      { reasons: ['missing_correct_answer'] },
    ]);

    expect(counts).toEqual({ missing_correct_answer: 2, empty_body: 1 });
  });
});

describe('validateQuestion 別名（P1）', () => {
  it('cloze 帶 || 別名且空格數一致 → 合格', () => {
    const reasons = validateQuestion(
      {
        type: 'cloze',
        body: '先進[[就緒佇列||ready queue]]等待[[排程||scheduling]]。',
        correctAnswers: ['就緒佇列||ready queue', '排程||scheduling'],
      },
      { requireShortAnswerKey: true },
    );

    expect(reasons).toEqual([]);
  });

  it('cloze 空格只有 ||（別名全空）→ empty_correct_answer', () => {
    const reasons = validateQuestion(
      { type: 'cloze', body: '先進[[||]]等待。', correctAnswers: [''] },
      { requireShortAnswerKey: true },
    );

    expect(reasons).toContain('empty_correct_answer');
  });

  it('short_answer 別名清單至少一個非空 → 合格；全空 → 不合格', () => {
    expect(validateQuestion(
      { type: 'short_answer', body: 'Q ___', correctAnswers: ['排程', 'scheduling'] },
      { requireShortAnswerKey: true },
    )).toEqual([]);
    expect(validateQuestion(
      { type: 'short_answer', body: 'Q ___', correctAnswers: ['', ' '] },
      { requireShortAnswerKey: true },
    )).toContain('empty_correct_answer');
  });
});
