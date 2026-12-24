/**
 * 同概念變化題（純邏輯，不碰資料庫；資料庫存取由呼叫端注入）
 *
 * 背景：舊版學生答錯後會看到正解，之後又常被派回同一題，只背答案就能精熟。
 * 現在引擎只派「沒做過的題」；題目都做過仍未精熟時，導師層透過這裡補一題
 * 「同一知識點、同難度、換數字／換情境」的新題。變化題以練習為單位存進資料庫，
 * 同班同學之後也能派到；每個知識點有上限，避免 AI 成本失控。
 */
import type { AdaptiveEngine, Item, KnowledgeGraph } from './engine';
import type { TutorProvider, VariantSource } from './tutor';

/** 每個練習、每個知識點最多產生幾題變化題（超過就判定卡關請老師協助） */
export const MAX_VARIANTS_PER_KNOWLEDGE = 20;

/** 變化題在引擎裡的 id 前綴：VAR-<adaptive_item_variant.id> */
export const VARIANT_ID_PREFIX = 'VAR-';

/** adaptive_item_variant 資料列（只列這裡用到的欄位） */
export type VariantRow = {
  id: number;
  knowledgeId: string;
  sourceItemId: string;
  item: {
    prompt: string;
    options: string[];
    answerIndex: number;
    explanation?: string;
    difficulty: number;
  };
};

/** 變化題資料列 → 引擎 Item */
export function variantRowToItem(row: VariantRow): Item {
  return {
    id: `${VARIANT_ID_PREFIX}${row.id}`,
    knowledgeId: row.knowledgeId,
    difficulty: row.item.difficulty,
    prompt: row.item.prompt,
    options: row.item.options,
    answerIndex: row.item.answerIndex,
    explanation: row.item.explanation,
    variantOf: row.sourceItemId,
  };
}

/** 變化題儲存介面（QuizFlow 用 DrizzleVariantRepository） */
export type VariantStore = {
  listAfter: (afterId: number) => Promise<VariantRow[]>;
  insert: (sourceItemId: string, item: Omit<Item, 'id'>) => Promise<VariantRow>;
};

export type PracticeVariantSource = VariantSource & {
  /** 把資料庫裡新的變化題同步進引擎題庫（其他機器產生的也會進來） */
  sync: () => Promise<void>;
};

export function createVariantSource(deps: {
  engine: AdaptiveEngine;
  graph: KnowledgeGraph;
  tutor: TutorProvider;
  store: VariantStore;
}): PracticeVariantSource {
  const { engine, graph, tutor, store } = deps;
  let lastSyncedId = 0;

  async function sync(): Promise<void> {
    const rows = await store.listAfter(lastSyncedId);
    if (rows.length === 0) {
      return;
    }
    engine.addItems(rows.map(variantRowToItem));
    lastSyncedId = Math.max(lastSyncedId, ...rows.map(r => r.id));
  }

  async function ensureFreshItem(studentId: string, knowledgeId: string, sourceItem: Item): Promise<boolean> {
    await sync(); // 先看看別台機器／別的同學是否已產生過還沒做的變化題
    if (await engine.hasFreshItem(studentId, knowledgeId)) {
      return true;
    }
    const variantCount = engine.getItemsForKnowledge(knowledgeId).filter(it => it.variantOf).length;
    if (variantCount >= MAX_VARIANTS_PER_KNOWLEDGE || !tutor.generateVariant) {
      return false;
    }
    const node = graph.nodes.find(n => n.id === knowledgeId);
    if (!node) {
      return false;
    }
    const existingPrompts = engine.getItemsForKnowledge(knowledgeId).map(it => it.prompt);
    const variant = await tutor.generateVariant(sourceItem, node, existingPrompts);
    if (!variant) {
      return false;
    }
    const { id: _ignored, ...withoutId } = variant;
    const row = await store.insert(sourceItem.id, {
      ...withoutId,
      knowledgeId, // 一律綁回來源知識點（不信任 AI 回傳的 knowledgeId）
      difficulty: sourceItem.difficulty,
    });
    // 不更新 lastSyncedId：期間別人插入的較小 id 下次 sync 仍會讀到；addItems 會略過重複 id
    engine.addItems([variantRowToItem(row)]);
    return true;
  }

  return { sync, ensureFreshItem };
}
