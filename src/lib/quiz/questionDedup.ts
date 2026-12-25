/**
 * AI 出題去重（純函式）：同批內重複、與測驗現有題目的近似重複。
 *
 * 背景：老師分次對同一測驗 AI 出題時，AI 不知道測驗裡已經有什麼題目，
 * 常出到相同考點、相同問法的題目。本模組兩層處理：
 * 1. 出題前把現有題幹放進 prompt 要求避開（buildExistingQuestionsNote）
 * 2. 生成後程式端比對，近似重複直接移除並回報數量（dedupeGeneratedQuestions）
 *
 * 相似度用字元 bigram Dice 係數，門檻刻意保守（0.93）：
 * 寧可漏放一題近似題讓老師自己刪，也不要誤殺平行題
 * （例：「TCP 的特性」vs「UDP 的特性」只差一個詞，必須保留）。
 * 完全相同（正規化後相等）不受長度限制一律視為重複。
 */
import { stripClozeMarkers } from '@/lib/cloze';

/** 近似重複門檻：bigram Dice >= 此值視為重複（保守，防誤殺平行題） */
export const DUPLICATE_SIMILARITY_THRESHOLD = 0.93;

/** prompt 裡最多列幾題現有題幹（控制 token） */
export const EXISTING_STEMS_PROMPT_LIMIT = 50;
/** 每題現有題幹在 prompt 裡最多幾字 */
export const EXISTING_STEM_MAX_CHARS = 120;

/**
 * 題幹正規化（比對用）：克漏字標記換佔位符（不比答案）、全形轉半形、
 * 小寫、只留文字與數字（標點空白全去掉）。
 */
export function normalizeStemForDedup(stem: string): string {
  return stripClozeMarkers(stem, '___')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < text.length - 1; i++) {
    set.add(text.slice(i, i + 2));
  }
  return set;
}

/** 兩題幹的 bigram Dice 相似度（0~1）；任一為空回傳 0 */
export function stemSimilarity(a: string, b: string): number {
  const na = normalizeStemForDedup(a);
  const nb = normalizeStemForDedup(b);
  if (!na || !nb) {
    return 0;
  }
  if (na === nb) {
    return 1;
  }
  // 太短的題幹 bigram 樣本不足，相似度不可靠：只認完全相同（已在上面處理）
  if (na.length < 8 || nb.length < 8) {
    return 0;
  }
  const ba = bigrams(na);
  const bb = bigrams(nb);
  let intersection = 0;
  for (const gram of ba) {
    if (bb.has(gram)) {
      intersection += 1;
    }
  }
  return (2 * intersection) / (ba.size + bb.size);
}

export function isDuplicateStem(a: string, b: string): boolean {
  return stemSimilarity(a, b) >= DUPLICATE_SIMILARITY_THRESHOLD;
}

export type DedupRemoved = {
  /** 0-based，對回原始生成陣列 */
  index: number;
  reason: 'duplicate_in_batch' | 'duplicate_existing';
};

export type DedupResult<T> = {
  questions: T[];
  removed: DedupRemoved[];
};

/**
 * 生成後去重：依序保留第一題，移除與已保留題目或現有題幹近似重複的題目。
 * existingStems 為測驗現有題幹（拿不到脈絡時傳空陣列，只做同批內去重）。
 */
export function dedupeGeneratedQuestions<T extends { question?: string; body?: string }>(
  questions: T[],
  existingStems: string[] = [],
): DedupResult<T> {
  const kept: T[] = [];
  const keptStems: string[] = [];
  const removed: DedupRemoved[] = [];

  questions.forEach((q, index) => {
    const stem = q.question ?? q.body ?? '';
    if (!stem.trim()) {
      // 沒題幹的題目不在這裡處理（匯入驗證會攔），先保留避免誤刪
      kept.push(q);
      return;
    }
    if (existingStems.some(existing => isDuplicateStem(stem, existing))) {
      removed.push({ index, reason: 'duplicate_existing' });
      return;
    }
    if (keptStems.some(keptStem => isDuplicateStem(stem, keptStem))) {
      removed.push({ index, reason: 'duplicate_in_batch' });
      return;
    }
    kept.push(q);
    keptStems.push(stem);
  });

  return { questions: kept, removed };
}

/**
 * 出題 prompt 的「避開現有題目」段落：列出現有題幹（去克漏字答案、上限與截斷控 token），
 * 要求 AI 避開相同考點與相同問法。沒有現有題目時回傳空字串（prompt 不變）。
 */
export function buildExistingQuestionsNote(existingStems: string[]): string {
  const stems = existingStems
    .map(stem => stripClozeMarkers(stem, '___').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, EXISTING_STEMS_PROMPT_LIMIT);
  if (stems.length === 0) {
    return '';
  }
  const list = stems
    .map((stem, i) => `${i + 1}. ${stem.slice(0, EXISTING_STEM_MAX_CHARS)}`)
    .join('\n');
  return `

【避開已有題目】
這個測驗裡已經有以下題目，新題目不可與它們考相同考點或用相同問法（換句話說重出同一題也不行），請改考其他面向：
${list}`;
}
