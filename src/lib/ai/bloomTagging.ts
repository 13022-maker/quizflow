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
