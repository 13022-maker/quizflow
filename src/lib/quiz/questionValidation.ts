/**
 * 題目正確性驗證（純函式，前後端都可 import）
 *
 * 背景：AI 出題的答案格式稍有不同（例如「(A)」、「對」、「正確。」），
 * 舊匯入流程會把正解空白或錯誤的題目直接存進 DB，學生作答時該題全班 0 分。
 * 本模組在「匯入前」與「發布前」逐題檢查結構正確性：
 * 正解必須存在、對得上選項、排序必須是完整排列、詳解結論不得與答案鍵矛盾。
 *
 * 注意：這只驗證結構與自洽，不驗證答案本身的學科正確性。
 */
import { extractClozeAnswerAliases, splitAnswerAliases } from '@/lib/cloze';
import { findExplanationKeyConflict } from '@/libs/adaptive/answerKeyCheck';

export type QuestionValidationReason =
  | 'no_questions'
  | 'empty_body'
  | 'too_few_options'
  | 'empty_option'
  | 'duplicate_option'
  | 'duplicate_option_id'
  | 'missing_correct_answer'
  | 'correct_answer_not_in_options'
  | 'multiple_correct_answers'
  | 'invalid_true_false_answer'
  | 'empty_correct_answer'
  | 'cloze_no_blank'
  | 'cloze_answer_mismatch'
  | 'rank_not_permutation'
  | 'explanation_key_conflict'
  | 'unknown_type';

/** 給老師看的中文原因說明（匯入報告 / 發布擋下訊息共用） */
export const QUESTION_VALIDATION_MESSAGES: Record<QuestionValidationReason, string> = {
  no_questions: '測驗還沒有任何題目',
  empty_body: '題幹是空的',
  too_few_options: '選項少於 2 個',
  empty_option: '有選項文字是空的',
  duplicate_option: '有重複的選項文字',
  duplicate_option_id: '有重複的選項編號',
  missing_correct_answer: '沒有正解（答案格式無法對應到選項）',
  correct_answer_not_in_options: '正解不在選項裡面',
  multiple_correct_answers: '單選題卻有一個以上的正解',
  invalid_true_false_answer: '是非題答案不是合法的正確／錯誤',
  empty_correct_answer: '正解是空字串',
  cloze_no_blank: '克漏字題沒有 [[ ]] 空格標記',
  cloze_answer_mismatch: '克漏字正解數量與空格數量不一致',
  rank_not_permutation: '排序題正解不是選項的完整排列（有漏掉、重複或對不上）',
  explanation_key_conflict: '詳解結論與正解矛盾，請人工確認哪個才對',
  unknown_type: '不認識的題型',
};

/** 驗證對象：DB question 列或 buildQuestionInsertRows 產出的待插入列都符合這個形狀 */
export type ValidatableQuestion = {
  type: string;
  body: string;
  options?: { id: string; text: string }[] | null;
  correctAnswers?: string[] | null;
  explanation?: string | null;
  referenceAnswer?: string | null;
};

export type InvalidQuestion = {
  /** 0-based，呼叫端對回原始陣列用 */
  index: number;
  /** 1-based，給老師看的題號 */
  questionNumber: number;
  reasons: QuestionValidationReason[];
};

export type ValidateOptions = {
  /**
   * 簡答／填空是否必須有正解。
   * AI 匯入時為 true（AI 沒給答案的題目不該入庫）；
   * 發布閘門為 false（老師手動建的簡答題可以靠 referenceAnswer 或 AI 依題幹評分，
   * 沒有 correctAnswers 是合法狀態，不能擋發布）。
   */
  requireShortAnswerKey: boolean;
};

const CHOICE_TYPES = new Set(['single_choice', 'listening']);
const KNOWN_TYPES = new Set([
  'single_choice',
  'multiple_choice',
  'true_false',
  'short_answer',
  'ranking',
  'listening',
  'cloze',
]);

function normalizeOptionText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 檢查單題，回傳原因代碼陣列（空陣列 = 合格） */
export function validateQuestion(
  q: ValidatableQuestion,
  options: ValidateOptions,
): QuestionValidationReason[] {
  const reasons: QuestionValidationReason[] = [];
  const add = (reason: QuestionValidationReason) => {
    if (!reasons.includes(reason)) {
      reasons.push(reason);
    }
  };

  if (!q.body || !q.body.trim()) {
    add('empty_body');
  }
  if (!KNOWN_TYPES.has(q.type)) {
    add('unknown_type');
    return reasons;
  }

  const opts = q.options ?? [];
  const correct = q.correctAnswers ?? [];

  // 選項結構檢查（有選項的題型共用；是非題選項可為 null，作答端有預設值）
  const checkOptions = (minCount: number) => {
    if (opts.length < minCount) {
      add('too_few_options');
    }
    const seenTexts = new Set<string>();
    const seenIds = new Set<string>();
    for (const opt of opts) {
      if (!opt.text || !opt.text.trim()) {
        add('empty_option');
      }
      const normalized = normalizeOptionText(opt.text ?? '');
      if (normalized && seenTexts.has(normalized)) {
        add('duplicate_option');
      }
      seenTexts.add(normalized);
      if (seenIds.has(opt.id)) {
        add('duplicate_option_id');
      }
      seenIds.add(opt.id);
    }
  };

  if (CHOICE_TYPES.has(q.type) || q.type === 'multiple_choice' || q.type === 'ranking') {
    checkOptions(2);
  }

  if (CHOICE_TYPES.has(q.type)) {
    if (correct.length === 0) {
      add('missing_correct_answer');
    } else if (correct.length > 1) {
      add('multiple_correct_answers');
    } else if (!opts.some(o => o.id === correct[0])) {
      add('correct_answer_not_in_options');
    } else if (q.explanation) {
      // 詳解結論與答案鍵矛盾：沿用適性學習的保守檢查（結論恰好只提到
      // 一個選項且不是答案鍵才回報，寧可漏抓不誤殺）
      const answerIndex = opts.findIndex(o => o.id === correct[0]);
      const conflict = findExplanationKeyConflict({
        id: 'import',
        options: opts.map(o => o.text),
        answerIndex,
        explanation: q.explanation,
      });
      if (conflict) {
        add('explanation_key_conflict');
      }
    }
  } else if (q.type === 'multiple_choice') {
    if (correct.length === 0) {
      add('missing_correct_answer');
    } else if (correct.some(id => !opts.some(o => o.id === id))) {
      add('correct_answer_not_in_options');
    } else if (new Set(correct).size !== correct.length) {
      add('correct_answer_not_in_options');
    }
  } else if (q.type === 'true_false') {
    if (opts.length > 0) {
      checkOptions(2);
    }
    const validIds = opts.length > 0 ? opts.map(o => o.id) : ['tf-true', 'tf-false'];
    if (correct.length !== 1 || !validIds.includes(correct[0]!)) {
      add('invalid_true_false_answer');
    }
  } else if (q.type === 'ranking') {
    const optionIds = opts.map(o => o.id);
    const isPermutation = correct.length === optionIds.length
      && new Set(correct).size === correct.length
      && correct.every(id => optionIds.includes(id));
    if (!isPermutation) {
      add('rank_not_permutation');
    }
  } else if (q.type === 'cloze') {
    // 每格別名清單（[[中文||English]]）；correctAnswers 每格一筆、別名以 || 連接，
    // 兩邊空格數要一致，且每格至少一個非空別名
    const blankAliases = extractClozeAnswerAliases(q.body ?? '');
    if (blankAliases.length === 0) {
      add('cloze_no_blank');
    } else if (correct.length !== blankAliases.length) {
      add('cloze_answer_mismatch');
    } else if (
      blankAliases.some(aliases => aliases.length === 0)
      || correct.some(entry => splitAnswerAliases(entry).length === 0)
    ) {
      add('empty_correct_answer');
    }
  } else if (q.type === 'short_answer') {
    // correctAnswers 是別名清單（填空題中英別名任一命中即對）：至少一個非空
    if (correct.some(a => !a.trim())) {
      add('empty_correct_answer');
    } else if (options.requireShortAnswerKey && correct.length === 0) {
      add('missing_correct_answer');
    }
  }

  return reasons;
}

/** 逐題驗證，回傳不合格清單（含題號與原因代碼） */
export function validateQuestions(
  questions: ValidatableQuestion[],
  options: ValidateOptions,
): InvalidQuestion[] {
  const invalid: InvalidQuestion[] = [];
  questions.forEach((q, index) => {
    const reasons = validateQuestion(q, options);
    if (reasons.length > 0) {
      invalid.push({ index, questionNumber: index + 1, reasons });
    }
  });
  return invalid;
}

/**
 * 把題目分成合格／不合格兩堆（匯入路徑用：只匯入合格題，不合格回報老師）。
 * valid 保留原始物件參照，呼叫端可直接拿去插入。
 */
export function partitionValidQuestions<T extends ValidatableQuestion>(
  questions: T[],
  options: ValidateOptions,
): { valid: T[]; invalid: InvalidQuestion[] } {
  const invalid = validateQuestions(questions, options);
  const invalidIndices = new Set(invalid.map(i => i.index));
  return {
    valid: questions.filter((_, index) => !invalidIndices.has(index)),
    invalid,
  };
}

/**
 * 發布閘門判斷（純函式）：回傳擋下發布的原因清單，空陣列 = 可以發布。
 * 簡答題不要求 correctAnswers（見 ValidateOptions 說明）；空測驗不可發布。
 */
export function getPublishBlockers(
  questions: ValidatableQuestion[],
): { questionNumber: number | null; reasons: QuestionValidationReason[] }[] {
  if (questions.length === 0) {
    return [{ questionNumber: null, reasons: ['no_questions'] }];
  }
  return validateQuestions(questions, { requireShortAnswerKey: false })
    .map(({ questionNumber, reasons }) => ({ questionNumber, reasons }));
}

/** 把不合格清單整理成一行給老師看的中文摘要（最多列 maxListed 題） */
export function formatInvalidQuestionsSummary(
  invalid: { questionNumber: number | null; reasons: QuestionValidationReason[] }[],
  maxListed = 10,
): string {
  const parts = invalid.slice(0, maxListed).map((item) => {
    const messages = item.reasons.map(r => QUESTION_VALIDATION_MESSAGES[r]).join('、');
    return item.questionNumber === null ? messages : `第 ${item.questionNumber} 題：${messages}`;
  });
  if (invalid.length > maxListed) {
    parts.push(`…還有 ${invalid.length - maxListed} 題`);
  }
  return parts.join('；');
}

/**
 * 驗證失敗原因計數（server log 用）。
 * 只記原因代碼與數量，不記題目內容、不記學生資料。
 */
export function countValidationReasons(
  invalid: { reasons: QuestionValidationReason[] }[],
): Partial<Record<QuestionValidationReason, number>> {
  const counts: Partial<Record<QuestionValidationReason, number>> = {};
  for (const item of invalid) {
    for (const reason of item.reasons) {
      counts[reason] = (counts[reason] ?? 0) + 1;
    }
  }
  return counts;
}
