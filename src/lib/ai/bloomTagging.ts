/**
 * Bloom 認知層級逐題標註：AI 出題時要求每題回傳 bloom_level / learning_objective / difficulty，
 * 由這裡用 Zod 驗證後轉成前端與 DB 使用的格式。
 *
 * 原則：
 * - 層級（思考歷程）與難度（1–5）是兩件事，分開驗證、分開儲存
 * - AI 漏給或亂給層級時回 null，不硬貼預設值（舊版 BloomQuizGenerator 依按鈕整批貼同一個標籤）
 * - 用語統一為「評鑑」（台灣修訂版 Bloom 常用譯名），「評估」視為別名
 */
import { z } from 'zod';

export const BLOOM_LEVELS = ['記憶', '理解', '應用', '分析', '評鑑', '創造'] as const;
export type BloomLevel = (typeof BLOOM_LEVELS)[number];

const BLOOM_ALIASES: Record<string, BloomLevel> = {
  remember: '記憶',
  understand: '理解',
  apply: '應用',
  analyze: '分析',
  analyse: '分析',
  evaluate: '評鑑',
  create: '創造',
  評估: '評鑑',
};

export function normalizeBloomLevel(value: unknown): BloomLevel | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if ((BLOOM_LEVELS as readonly string[]).includes(trimmed)) {
    return trimmed as BloomLevel;
  }
  return BLOOM_ALIASES[trimmed.toLowerCase()] ?? null;
}

// 每個欄位各自 catch：一個欄位壞掉不連累其他欄位
const bloomTagSchema = z.object({
  bloom_level: z.unknown().transform(normalizeBloomLevel),
  learning_objective: z.string().trim().max(200).catch(''),
  difficulty: z.number().int().min(1).max(5).nullable().catch(null),
}).partial();

export type BloomTags = {
  bloomLevel: BloomLevel | null;
  learningObjective: string;
  difficulty: number | null;
};

export function parseBloomTags(raw: unknown): BloomTags {
  const parsed = bloomTagSchema.safeParse(raw ?? {});
  const data = parsed.success ? parsed.data : {};
  return {
    bloomLevel: data.bloom_level ?? null,
    learningObjective: data.learning_objective ?? '',
    difficulty: data.difficulty ?? null,
  };
}

/** 串在出題 prompt 尾端：要求 AI 逐題標註層級、學習目標與難度 */
export function buildBloomTagRule(): string {
  return `

【Bloom 認知層級逐題標註】
每一題的 JSON 都要多加三個欄位：
- "bloom_level"：這題實際考的認知層級，只能是 記憶、理解、應用、分析、評鑑、創造 其中之一。依學生作答時真正需要的思考歷程判定，不要依題型或難度推測（例如題幹情境是教材原文的例子，只是換句話說，仍屬記憶或理解）
- "learning_objective"：這題檢核的學習目標，一句話，以「能…」開頭，30 字以內
- "difficulty"：1–5 的整數（1 最簡單、5 最難）。層級不等於難度：冷僻的記憶題可以是 4，簡單的應用題可以是 2`;
}

// ---------- 認知層級配比（雙向細目表） ----------

/** 各層級百分比（整數，總和 100） */
export type BloomMix = Record<BloomLevel, number>;

/** 預設配比：對齊段考命題助手的雙向細目表警示（記憶＋理解 ≤ 70%） */
export const DEFAULT_BLOOM_MIX: BloomMix = { 記憶: 30, 理解: 30, 應用: 20, 分析: 10, 評鑑: 5, 創造: 5 };

/** 記憶＋理解占比超過此值時，雙向細目表會警示高層次題目偏少 */
export const MAX_LOW_LEVEL_SHARE = 70;

export function lowLevelShare(mix: BloomMix): number {
  return mix.記憶 + mix.理解;
}

const percentSchema = z.number().int().min(0).max(100);

/** 驗證老師送來的配比；接受物件或 JSON 字串（FormData），不合法一律回 null（視為未指定） */
export function parseBloomMix(raw: unknown): BloomMix | null {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const mix: BloomMix = { 記憶: 0, 理解: 0, 應用: 0, 分析: 0, 評鑑: 0, 創造: 0 };
  for (const [key, pct] of Object.entries(value)) {
    const level = normalizeBloomLevel(key);
    if (!level || !percentSchema.safeParse(pct).success) {
      return null;
    }
    mix[level] += pct as number;
  }
  const total = BLOOM_LEVELS.reduce((sum, l) => sum + mix[l], 0);
  return total === 100 ? mix : null;
}

/**
 * 依配比把總題數分到各層級：最大餘數法，餘數相同時低層級優先
 * （題數少時寧可多出基礎題，避免一份 5 題的卷子硬塞創造題）
 */
export function allocateBloomCounts(mix: BloomMix, total: number): Record<BloomLevel, number> {
  const exact = BLOOM_LEVELS.map(l => (mix[l] * total) / 100);
  const counts = exact.map(Math.floor);
  let remaining = total - counts.reduce((a, b) => a + b, 0);
  const order = BLOOM_LEVELS
    .map((_, i) => i)
    .sort((a, b) => (exact[b]! - counts[b]!) - (exact[a]! - counts[a]!) || a - b);
  for (const i of order) {
    if (remaining <= 0) {
      break;
    }
    counts[i]!++;
    remaining--;
  }
  return Object.fromEntries(BLOOM_LEVELS.map((l, i) => [l, counts[i]!])) as Record<BloomLevel, number>;
}

/**
 * 串在出題 prompt 尾端：要求依配比配題。
 * allowCreate=false（老師沒勾簡答題）時不出創造題，創造的比例併入評鑑——
 * 選擇題無法真正考「產出新方案」，硬出只會變成假的創造題。
 */
export function buildBloomMixRule(mix: BloomMix, total: number, opts: { allowCreate: boolean }): string {
  const effective: BloomMix = opts.allowCreate
    ? mix
    : { ...mix, 評鑑: mix.評鑑 + mix.創造, 創造: 0 };
  const counts = allocateBloomCounts(effective, total);
  const plan = BLOOM_LEVELS
    .filter(l => counts[l] > 0)
    .map(l => `${l} ${counts[l]} 題`)
    .join('、');
  return `

【Bloom 認知層級配比】
本次所有題型合計 ${total} 題，請依下列認知層級配題，各層級題數必須完全相符：${plan}。
層級定義：記憶＝回憶事實與術語；理解＝解釋、摘要、推論、舉例；應用＝在新情境運用規則或方法；分析＝拆解結構、區辨元素關係與隱含假設；評鑑＝依明確判準判斷優劣；${opts.allowCreate ? '創造＝組合元素產出新方案或設計' : '本次沒有簡答題，不出創造題'}。
每題的 bloom_level 必須標註該題實際考的層級，不可為了湊配比而亂標。`;
}

/** 評鑑／創造題的命題品質規則（第 4 項：評鑑給判準、創造附評分規準） */
export function buildBloomQualityRule(): string {
  return `

【評鑑／創造題命題規則】
- 評鑑題：題幹必須明確寫出判斷依據的判準（例如「依成本與環境衝擊兩項標準」），讓學生依判準判斷，不可只問「你認為哪個最好」；選擇題版本的正解必須是依題幹判準唯一成立的選項
- 創造題：一律出成簡答題（short）；answer 欄位必須包含「參考答案」與「評分規準」兩段，格式為「參考答案：…\\n評分規準：①面向（x 分）：滿分表現…／部分給分表現…」，列 3–4 個評分面向，配分加總等於該題滿分 10 分`;
}

/**
 * 出題 route 共用：依請求參數決定要不要逐題標註、要串哪些 Bloom 規則。
 * - withBloom / 有效配比 / 選了 bloom-* 命題框架 → 逐題標註 + 評鑑／創造品質規則
 * - 有效配比 → 再加配比規則，並蓋過單一層級的 bloom-* 框架（兩者互相矛盾）
 */
export function resolveBloomOptions(params: {
  withBloom?: unknown;
  bloomMix?: unknown;
  framework?: unknown;
  types: string[];
  countPerType: number;
}): { tag: boolean; promptSuffix: string; overridesFramework: boolean } {
  const mix = parseBloomMix(params.bloomMix);
  const isBloomFramework = typeof params.framework === 'string' && params.framework.startsWith('bloom-');
  const tag = params.withBloom === true || params.withBloom === 'true' || mix !== null || isBloomFramework;
  if (!tag) {
    return { tag: false, promptSuffix: '', overridesFramework: false };
  }
  const mixRule = mix
    ? buildBloomMixRule(mix, params.countPerType * params.types.length, { allowCreate: params.types.includes('short') })
    : '';
  return {
    tag: true,
    promptSuffix: `${buildBloomTagRule()}${mixRule}${buildBloomQualityRule()}`,
    overridesFramework: mix !== null && isBloomFramework,
  };
}
