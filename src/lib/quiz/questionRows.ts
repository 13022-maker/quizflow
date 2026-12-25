// 「AI 題型 → question 表欄位」的轉換規則。
// 原本寫死在 src/app/api/quizzes/[id]/questions/route.ts 裡，
// 抽出來讓「單一測驗匯入」跟「備課包批次匯入」共用同一套規則，不要維護兩份。
//
// 答案正規化原則：AI 回傳的答案格式五花八門（「(A)」、「A. 甲」、「對」、
// 「正確。」、boolean true…），能在程式端確定對應的就直接對應，
// 對應不了的就留空正解，交給 questionValidation 驗證器攔下回報老師，
// 絕不偽造正解（舊版 rank 對不上會拿選項原順序當正解、tf 看不懂一律當錯誤，
// 都會讓學生被錯誤的答案鍵扣分）。
import { type BloomLevel, normalizeBloomLevel } from '@/lib/ai/bloomTagging';
import { sanitizeStoredDiagramSvg } from '@/lib/ai/diagramSvg';
import { stripOptionLabel } from '@/lib/ai/optionText';
import { extractClozeAnswerEntries, normalizeAnswerText, splitAnswerAliases } from '@/lib/cloze';
import type { questionSchema } from '@/models/Schema';

export type FileQuestionType = 'mc' | 'tf' | 'fill' | 'short' | 'rank' | 'listening' | 'cloze';

export type GeneratedQuestion = {
  type: FileQuestionType;
  question: string;
  options?: string[];
  // optional：cloze 題型不需要 answer（正解從 body 的 [[ ]] 標記解析），
  // 跟 src/lib/ai/lessonPackageSchema.ts 的 Zod schema 型別保持一致。
  // boolean：是非題 AI 偶爾直接回 true/false 布林值，runtime 要能接住。
  answer?: string | string[] | boolean;
  explanation?: string;
  listeningText?: string; // 聽力題要念的口語化文字
  audioUrl?: string; // 聽力題已生成的音檔 URL
  audioDurationSec?: number; // 聽力題音檔秒數（Live Mode 計時用）
  imageUrl?: string; // 題目圖片網址
  diagramSvg?: string; // AI 自動生成的圖解 SVG(mc/tf/fill 題型才可能有)
  bloomLevel?: BloomLevel | null; // AI 判定的 Bloom 認知層級（帶 bloomMix / withBloom 出題時才有）
};

export type QuestionInsertRow = typeof questionSchema.$inferInsert;

// 題型對應：AI 短碼 → DB enum
export const DB_TYPE_MAP: Record<FileQuestionType, string> = {
  mc: 'single_choice',
  tf: 'true_false',
  fill: 'short_answer',
  short: 'short_answer',
  rank: 'ranking',
  listening: 'listening',
  cloze: 'cloze',
};

/** 選項／答案文字比對前的正規化：全形轉半形、去頭尾與多重空白、去字母標籤 */
function normalizeMatchText(text: string): string {
  return stripOptionLabel(text.normalize('NFKC'))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。．.!！?？]+$/, '')
    .toLowerCase();
}

/**
 * 把 AI 回傳的選擇題答案對應到選項 id，對應不了回傳 null。
 * 接受格式：「A」、「a」、「(A)」、「（Ａ）」、「A.」、「A)」、「A、」、
 * 「A. 甲」（字母＋選項文字）、純選項文字。
 * 字母與後面文字互相矛盾時（例如「A. 乙」但 A 選項是甲、乙是 B 選項）
 * 回傳 null 交給驗證器攔下，不猜哪個才對。
 */
export function matchChoiceAnswerId(
  answer: unknown,
  options: { id: string; text: string }[],
): string | null {
  if (typeof answer !== 'string') {
    return null;
  }
  const raw = answer.normalize('NFKC').trim();
  if (!raw) {
    return null;
  }

  // 先試純文字比對（選項文字本身剛好是單一字母等情況也涵蓋）
  const byText = options.find(o => normalizeMatchText(o.text) === normalizeMatchText(raw));
  // 「(A)」/「A. 甲」/「A」等帶字母標籤的格式。
  // 字母後必須有標點、括號或直接結束，避免把「Apple」這種純文字選項誤認成 A 標籤。
  const labelMatch = /^(?:\(\s*([a-z])\s*\)|([a-z])\s*[.、)）:：]|([a-z])\s*$)/i.exec(raw);
  const letter = (labelMatch?.[1] ?? labelMatch?.[2] ?? labelMatch?.[3])?.toLowerCase();
  const rest = labelMatch ? raw.slice(labelMatch[0].length).trim() : '';
  const byLetter = letter ? options.find(o => o.id === letter) : undefined;

  if (byLetter && !rest) {
    return byLetter.id;
  }
  if (byLetter && rest) {
    // 字母後面還帶文字：兩者必須指向同一個選項才算數
    if (normalizeMatchText(byLetter.text) === normalizeMatchText(rest)) {
      return byLetter.id;
    }
    return null;
  }
  return byText?.id ?? null;
}

const TF_TRUE_VALUES = new Set(['對', '正確', '是', '○', '◯', 'o', '✓', '✔', 'true', 't']);
const TF_FALSE_VALUES = new Set(['錯', '錯誤', '否', '✕', '✗', '×', 'x', 'false', 'f']);

/**
 * 把 AI 回傳的是非題答案正規化成 'tf-true' / 'tf-false'，看不懂回傳 null。
 * 接受：boolean、對／錯、正確／錯誤（含「正確。」等尾隨標點）、○／✕、
 * O／X、true／false 字串。看不懂絕不預設成「錯誤」。
 */
export function normalizeTrueFalseAnswer(answer: unknown): 'tf-true' | 'tf-false' | null {
  if (typeof answer === 'boolean') {
    return answer ? 'tf-true' : 'tf-false';
  }
  if (typeof answer !== 'string') {
    return null;
  }
  const normalized = answer
    .normalize('NFKC')
    .trim()
    .replace(/^[（(]\s*/, '')
    .replace(/\s*[)）]$/, '')
    .replace(/[。．.!！?？、，,；;：:]+$/, '')
    .trim()
    .toLowerCase();
  if (TF_TRUE_VALUES.has(normalized)) {
    return 'tf-true';
  }
  if (TF_FALSE_VALUES.has(normalized)) {
    return 'tf-false';
  }
  return null;
}

/**
 * 把 AI 產生的題目陣列轉成可直接 `db.insert(questionSchema).values(rows)` 的列陣列。
 * position 從 startPosition 開始，逐題遞增（呼叫端負責算好新測驗該從幾號開始接）。
 * 注意：本函式只做格式轉換與正規化，不保證每列都合格；
 * 插入前必須先過 questionValidation 的 partitionValidQuestions。
 */
export function buildQuestionInsertRows(
  questions: GeneratedQuestion[],
  quizId: number,
  startPosition: number,
): QuestionInsertRow[] {
  let position = startPosition;

  return questions.map((q) => {
    const type = (DB_TYPE_MAP[q.type] ?? 'short_answer') as QuestionInsertRow['type'];
    let options: { id: string; text: string }[] | null = null;
    let correctAnswers: string[] = [];

    if (q.type === 'cloze') {
      // 克漏字題：body 直接是 AI 回傳含 [[詞彙]] 標記的文章，答案從標記反推，
      // 每格一筆、[[中文||English]] 別名以 || 連接存同一筆。
      // 沒標記就留空正解讓驗證器攔下，不再靜默退回簡答題。
      correctAnswers = extractClozeAnswerEntries(q.question ?? '');
    } else if (q.type === 'mc' || q.type === 'listening' || q.type === 'rank') {
      options = (q.options ?? []).map((text, i) => ({
        id: String.fromCharCode(97 + i), // a, b, c, d
        text: stripOptionLabel(typeof text === 'string' ? text : ''),
      }));
      if (q.type === 'rank') {
        // 排序題：answer 陣列逐項對映（文字或「(A)甲」等格式皆可）。
        // 對映失敗的項目直接略過，長度不符會被驗證器以 rank_not_permutation 攔下，
        // 不再 fallback 成選項原順序偽造正解。
        const answerArr = Array.isArray(q.answer) ? q.answer : [];
        correctAnswers = answerArr
          .map(ansText => matchChoiceAnswerId(ansText, options!))
          .filter((id): id is string => Boolean(id));
      } else {
        const matchedId = matchChoiceAnswerId(q.answer, options);
        correctAnswers = matchedId ? [matchedId] : [];
      }
    } else if (q.type === 'tf') {
      options = [
        { id: 'tf-true', text: '正確' },
        { id: 'tf-false', text: '錯誤' },
      ];
      const normalized = normalizeTrueFalseAnswer(q.answer);
      correctAnswers = normalized ? [normalized] : [];
    } else {
      // 填空 / 簡答：answer 字串存單一正解；陣列視為別名清單
      // （中文／英文／縮寫任一命中即對，見 responseActions 精準比對）。
      // fill 字串若用 || 分隔別名也拆開；short 是參考答案全文，不拆。
      // 別名去空白、依正規化去重複（Ready 與 ready 只留一個）；全空視為沒給答案。
      const rawAliases = Array.isArray(q.answer)
        ? q.answer.flatMap(a => (typeof a === 'string' ? splitAnswerAliases(a) : []))
        : typeof q.answer === 'string'
          ? (q.type === 'fill' ? splitAnswerAliases(q.answer) : [q.answer.trim()].filter(Boolean))
          : [];
      const seenNormalized = new Set<string>();
      correctAnswers = rawAliases.filter((alias) => {
        const key = normalizeAnswerText(alias);
        if (!key || seenNormalized.has(key)) {
          return false;
        }
        seenNormalized.add(key);
        return true;
      });
    }

    return {
      quizId,
      type,
      body: q.question,
      imageUrl: q.imageUrl || null,
      diagramSvg: sanitizeStoredDiagramSvg(q.diagramSvg),
      options,
      correctAnswers: correctAnswers.length ? correctAnswers : null,
      audioUrl: q.audioUrl || null,
      audioDurationSec: q.audioDurationSec ?? null,
      audioTranscript: q.listeningText || null,
      explanation: q.explanation || null,
      // client 傳來的值不信任，只收六個層級之一
      bloomLevel: normalizeBloomLevel(q.bloomLevel),
      points: 1,
      position: position++,
    };
  });
}
