/**
 * 適性學習的「題目輔助」AI 功能：同概念變化題、第 1 層觀念提示。
 * 兩者都走 generateAIText 分流（學生端＝Gemini → Grok → OpenAI），失敗一律回 null，
 * 由呼叫端改用備援（變化題產生不了 → 判卡關請老師；提示 → 模板提示）。
 * 解析與驗證抽成純函式，單元測試不需打 AI；generateAIText 延遲載入，
 * 讓只用純函式的模組（與測試）不必連帶載入環境變數與資料庫設定。
 */
import { z } from 'zod';

import { buildCodeSnippetRule } from '@/lib/ai/codeSnippetPrompt';

import { findExplanationKeyConflict } from './answerKeyCheck';
import type { Item, KnowledgeNode } from './engine';
import type { Subject } from './subjects';
import { leaksAnswer } from './tutor';

/** 延遲載入 AI 文字生成入口（見檔頭說明） */
async function callAI(opts: { prompt: string; system: string; maxTokens: number; json?: boolean }): Promise<string> {
  const { generateAIText } = await import('@/lib/ai/textModel');
  const { text } = await generateAIText(opts);
  return text;
}

/** 從模型輸出取出 JSON（容錯：剝掉可能的 Markdown 圍欄；同 generate-subject.ts 的 extractJson） */
function extractJson(text: string): unknown {
  const stripped = text.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  return JSON.parse(stripped);
}

const variantSchema = z.object({
  prompt: z.string().min(4).max(2000),
  options: z.array(z.string().min(1).max(300)).min(2).max(6),
  answerIndex: z.number().int().nonnegative(),
  explanation: z.string().min(4).max(1000),
});

/** 變化題的系統提示 */
export function buildVariantSystemPrompt(subject: Pick<Subject, 'name' | 'tutor'>): string {
  return `你是台灣高中「${subject.name}」老師，要為適性練習出一題「同概念變化題」。
規則：
1. 考的觀念、難度、題型要和來源題相同，但必須換數字、換變數名稱或換情境，不能只改字面。
2. 正確答案不能和來源題的正確答案相同（學生看過來源題的答案，換了才測得出是否真的會）。
3. 單選題，選項數量和來源題相同，只有一個正確答案；錯誤選項要對應常見誤解。
4. 解析要逐步推導，最後一句寫「所以答案是 <正確選項內容>」。
5. ${subject.tutor.formatRule}
6. 使用繁體中文。只輸出 JSON：{"prompt": string, "options": string[], "answerIndex": number, "explanation": string}
${buildCodeSnippetRule('prompt')}`;
}

/** 變化題的使用者訊息 */
export function buildVariantUserPrompt(source: Item, node: KnowledgeNode, existingPrompts: string[]): string {
  const avoid = existingPrompts.slice(-15).map(p => `- ${p.slice(0, 120)}`).join('\n');
  return `## 知識點
${node.name}

## 來源題（難度 ${source.difficulty.toFixed(1)}）
${source.prompt}
選項：${source.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join('　')}
正確答案：${String.fromCharCode(65 + source.answerIndex)}. ${source.options[source.answerIndex]}

## 已經有的題目（不要和這些重複）
${avoid || '（無）'}`;
}

/**
 * 解析並驗證模型輸出的變化題；不合格回 null。
 * 檢查：結構、選項數與來源題相同、選項不重複、答案索引在範圍內、
 * 正解內容和來源題不同、題幹不和既有題目相同、解析結論和答案鍵一致。
 */
export function parseVariant(
  text: string,
  source: Item,
  existingPrompts: string[],
): Omit<Item, 'id'> | null {
  let parsed: z.infer<typeof variantSchema>;
  try {
    parsed = variantSchema.parse(extractJson(text));
  } catch {
    return null;
  }
  const options = parsed.options.map(o => o.trim());
  if (options.length !== source.options.length || new Set(options).size !== options.length) {
    return null;
  }
  if (parsed.answerIndex >= options.length) {
    return null;
  }
  const norm = (s: string) => s.replace(/\s+/g, '');
  if (norm(options[parsed.answerIndex]!) === norm(source.options[source.answerIndex] ?? '')) {
    return null; // 正解和來源題一樣：背答案仍會答對
  }
  if (existingPrompts.some(p => norm(p) === norm(parsed.prompt))) {
    return null;
  }
  const candidate = {
    knowledgeId: source.knowledgeId,
    difficulty: source.difficulty,
    prompt: parsed.prompt.trim(),
    options,
    answerIndex: parsed.answerIndex,
    explanation: parsed.explanation.trim(),
    variantOf: source.id,
  };
  if (findExplanationKeyConflict({ id: 'variant', ...candidate })) {
    return null; // 解析推導出的答案和答案鍵不一致
  }
  return candidate;
}

/** 呼叫 AI 產生一題同概念變化題（最多試 2 次）；產生不了回 null */
export async function generateVariantItem(
  subject: Pick<Subject, 'name' | 'tutor'>,
  source: Item,
  node: KnowledgeNode,
  existingPrompts: string[],
): Promise<Omit<Item, 'id'> | null> {
  const system = buildVariantSystemPrompt(subject);
  const prompt = buildVariantUserPrompt(source, node, existingPrompts);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const text = await callAI({ prompt, system, maxTokens: 4096, json: true });
      const variant = parseVariant(text, source, existingPrompts);
      if (variant) {
        return variant;
      }
      console.warn(`[adaptive] 變化題第 ${attempt} 次未通過驗證（來源 ${source.id}）`);
    } catch (error) {
      console.warn(`[adaptive] 變化題產生失敗：${(error as Error).message}`);
      return null;
    }
  }
  return null;
}

/** 第 1 層觀念提示的系統提示 */
export function buildHintSystemPrompt(subject: Pick<Subject, 'name' | 'tutor'>): string {
  return `你是台灣高中「${subject.name}」老師，學生做選擇題卡住了，請給「第一層提示」。
規則：
1. 只指出要用的觀念或解題的第一步，60 字以內，一到兩句。
2. 絕對不可以說出答案、不可以說哪個選項對或錯、不可以引用任何選項的文字。
3. ${subject.tutor.formatRule}
4. 使用繁體中文，直接輸出提示文字，不要加標題或引號。`;
}

/** 整理並檢查模型產生的提示；過長、空白或洩漏答案回 null */
export function sanitizeHint(text: string, item: Item): string | null {
  const hint = text.trim().replace(/^["「『]|["」』]$/g, '').trim();
  if (hint.length < 4 || hint.length > 200) {
    return null;
  }
  if (leaksAnswer(hint, item)) {
    return null;
  }
  return hint;
}

/** 呼叫 AI 產生第 1 層觀念提示；失敗或不合格回 null（呼叫端改用模板） */
export async function generateConceptHint(
  subject: Pick<Subject, 'name' | 'tutor'>,
  item: Item,
  node: KnowledgeNode,
): Promise<string | null> {
  try {
    const text = await callAI({
      prompt: `知識點：${node.name}\n\n題目：\n${item.prompt}\n\n選項：${item.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join('　')}`,
      system: buildHintSystemPrompt(subject),
      maxTokens: 512,
    });
    return sanitizeHint(text, item);
  } catch (error) {
    console.warn(`[adaptive] 提示產生失敗：${(error as Error).message}`);
    return null;
  }
}
