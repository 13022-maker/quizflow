import { describe, expect, it } from 'vitest';

import { AdaptiveEngine, type Item, type ItemBank, type KnowledgeGraph } from './engine';
import {
  BloomTutorLayer,
  collectStuck,
  hintMaxLevel,
  InMemoryTutorStateStore,
  leaksAnswer,
  type LearningEvent,
  normalizeTutorState,
  TemplateTutorProvider,
  TUTOR_CONFIG,
  type TutorProvider,
  type VariantSource,
} from './tutor';

const graph: KnowledgeGraph = {
  nodes: [
    { id: 'k1', name: '變數', prerequisites: [] },
    { id: 'k2', name: '迴圈', prerequisites: ['k1'] },
  ],
};

function makeBank(perKnowledge: number): ItemBank {
  const items: Item[] = [];
  for (const k of ['k1', 'k2']) {
    for (let i = 1; i <= perKnowledge; i++) {
      items.push({
        id: `${k}-${i}`,
        knowledgeId: k,
        difficulty: Math.min(1, 0.2 * i),
        prompt: `${k} 第 ${i} 題`,
        options: ['甲', '乙', '丙', '丁'],
        answerIndex: i % 4,
      });
    }
  }
  return { items };
}

function setup(opts: {
  perKnowledge?: number;
  variants?: (engine: AdaptiveEngine) => VariantSource;
  tutor?: TutorProvider;
  store?: InMemoryTutorStateStore;
} = {}) {
  const bank = makeBank(opts.perKnowledge ?? 5);
  const engine = new AdaptiveEngine(graph, bank);
  const events: LearningEvent[] = [];
  const store = opts.store ?? new InMemoryTutorStateStore();
  const layer = new BloomTutorLayer(engine, graph, bank, opts.tutor ?? new TemplateTutorProvider(), e => events.push(e), {
    store,
    variants: opts.variants?.(engine),
  });
  return { engine, layer, events, store };
}

describe('卡關狀態存進儲存層（模擬 Vercel 多台機器）', () => {
  it('連錯 2 題的計數在另一個導師層實例（共用同一個儲存層）也看得到，照樣觸發補強課文', async () => {
    const store = new InMemoryTutorStateStore();
    const a = setup({ store });
    await a.engine.registerStudent('s');
    for (let i = 0; i < 2; i++) {
      const step = await a.layer.getNextStep('s');
      if (step.type !== 'item') {
        throw new Error('預期派題');
      }
      await a.layer.submitAnswer('s', step.dispatch.item.id, false, 0, 20);
    }

    // 另一台機器：新的引擎與導師層，只共用儲存層（引擎狀態另外搬過去）
    const bBank = makeBank(5);
    const bEngine = new AdaptiveEngine(graph, bBank, (a.engine as unknown as { repo: never }).repo);
    const b = new BloomTutorLayer(bEngine, graph, bBank, new TemplateTutorProvider(), () => {}, { store });
    const step = await b.getNextStep('s');

    expect(step.type).toBe('lesson');
  });

  it('待讀課文與劃線問答存在儲存層，另一個實例可以接著完成閱讀', async () => {
    const store = new InMemoryTutorStateStore();
    const a = setup({ store });
    await a.engine.registerStudent('s');
    for (let i = 0; i < 2; i++) {
      const step = await a.layer.getNextStep('s');
      await a.layer.submitAnswer('s', (step as { dispatch: { item: Item } }).dispatch.item.id, false, 0, 20);
    }
    await a.layer.getNextStep('s'); // 產生課文
    await a.layer.askAnnotation('s', '某段', '為什麼？');

    const saved = await store.get('s');

    expect(saved.pendingLesson?.dialog).toHaveLength(1);

    const b = new BloomTutorLayer(a.engine, graph, makeBank(5), new TemplateTutorProvider(), () => {}, { store });
    await b.completeLesson('s');
    const after = await store.get('s');

    expect(after.pendingLesson).toBeNull();
    expect(after.lastLessonCompletedAt).not.toBeNull();
    expect(after.episodes.k1?.lastAnnotations).toEqual(['為什麼？']);
  });

  it('舊資料（空物件或缺欄位）讀出來會補齊成完整狀態', () => {
    const s = normalizeTutorState({ episodes: { k1: { wrongStreak: 1 } } });

    expect(s.pendingLesson).toBeNull();
    expect(s.episodes.k1).toMatchObject({ wrongStreak: 1, attempts: 0, stuck: null, wrongItemIds: [] });
    expect(normalizeTutorState({})).toEqual({
      episodes: {},
      pendingLesson: null,
      lastLessonCompletedAt: null,
      currentItemId: null,
      hint: null,
    });
  });
});

/** 照順序作答：pattern[i] 決定第 i 題對錯；遇到課文就讀完 */
async function runPattern(layer: BloomTutorLayer, pattern: (i: number) => boolean, max: number) {
  const steps: string[] = [];
  let answered = 0;
  while (answered < max) {
    const step = await layer.getNextStep('s');
    steps.push(step.type);
    if (step.type === 'lesson') {
      await layer.completeLesson('s');
      continue;
    }
    if (step.type !== 'item') {
      return { last: step, steps, answered };
    }
    await layer.submitAnswer('s', step.dispatch.item.id, pattern(answered), 0, 20);
    answered++;
  }
  return { last: null, steps, answered };
}

describe('對錯交替不再無限循環', () => {
  it('對錯交替的學生：作答 6 題後派一篇補強課文，作答 12 題仍未精熟就停止派題並通知老師', async () => {
    let n = 0;
    const variants = (engine: AdaptiveEngine): VariantSource => ({
      ensureFreshItem: async (_s, k, source) => {
        n++;
        engine.addItems([{ ...source, id: `VAR-${n}`, prompt: `變化 ${n}`, knowledgeId: k, variantOf: source.id }]);
        return true;
      },
    });
    const { engine, layer, events } = setup({ variants });
    await engine.registerStudent('s');
    const result = await runPattern(layer, i => i % 2 === 0, 50);

    expect(result.answered).toBe(TUTOR_CONFIG.STUCK_MAX_ATTEMPTS);
    expect(result.last).toEqual({ type: 'stuck', knowledgeId: 'k1', knowledgeName: '變數', reason: 'no_progress' });
    expect(result.steps.filter(t => t === 'lesson')).toHaveLength(1);
    expect(events.filter(e => e.eventType === 'student_stuck')).toHaveLength(1);

    // 卡關後再要下一步，仍停在卡關畫面，不會派題，也不會重複記事件
    expect((await layer.getNextStep('s')).type).toBe('stuck');
    expect(events.filter(e => e.eventType === 'student_stuck')).toHaveLength(1);
    expect(collectStuck(await layer.getState('s')).map(s => s.knowledgeId)).toEqual(['k1']);
  });

  it('題目都做過、又沒有變化題可補：停止派題，原因是題目用完', async () => {
    const { engine, layer } = setup({ perKnowledge: 3 });
    await engine.registerStudent('s');
    // 對錯錯…：第 1 題對，之後一直錯；每連錯 2 題會讀一次課文
    const result = await runPattern(layer, i => i === 0, 50);

    expect(result.answered).toBe(3);
    expect(result.last).toMatchObject({ type: 'stuck', reason: 'pool_exhausted' });
  });

  it('題目用完但變化題來源補得出新題：派變化題而不是重派做過的題', async () => {
    const calls: string[] = [];
    const variants = (engine: AdaptiveEngine): VariantSource => ({
      ensureFreshItem: async (_s, k, source) => {
        calls.push(source.id);
        engine.addItems([{ ...source, id: 'VAR-1', prompt: '變化題', knowledgeId: k, variantOf: source.id }]);
        return true;
      },
    });
    const { engine, layer } = setup({ perKnowledge: 2, variants });
    await engine.registerStudent('s');
    await runPattern(layer, () => true, 2);
    const step = await layer.getNextStep('s');

    expect(step.type).toBe('item');
    expect((step as { dispatch: { item: Item } }).dispatch.item.id).toBe('VAR-1');
    expect(calls).toHaveLength(1);
  });

  it('老師解除卡關後，題目重新開放，學生可以繼續作答', async () => {
    const { engine, layer, events } = setup({ perKnowledge: 3 });
    await engine.registerStudent('s');
    await runPattern(layer, i => i === 0, 50);
    await layer.releaseStuck('s', 'k1');
    const step = await layer.getNextStep('s');

    expect(step.type).toBe('item');
    expect(collectStuck(await layer.getState('s'))).toEqual([]);
    expect(events.map(e => e.eventType)).toContain('stuck_released');
  });
});

describe('分層提示', () => {
  async function firstItem() {
    const ctx = setup();
    await ctx.engine.registerStudent('s');
    const step = await ctx.layer.getNextStep('s');
    if (step.type !== 'item') {
      throw new Error('預期派題');
    }
    return { ...ctx, item: ctx.engine.findItem(step.dispatch.item.id)! };
  }

  it('第 1 層給觀念提示，第 2、3 層各刪去一個錯誤選項，永遠不刪正解、至少留 2 個選項', async () => {
    const { layer, item } = await firstItem();
    const h1 = await layer.getHint('s', item.id);

    expect(h1).toMatchObject({ level: 1, maxLevel: 3, eliminatedIndices: [] });
    expect(h1.text).toContain('變數');

    const h2 = await layer.getHint('s', item.id);
    const h3 = await layer.getHint('s', item.id);

    expect(h2.eliminatedIndices).toHaveLength(1);
    expect(h3.eliminatedIndices).toHaveLength(2);
    expect(h3.eliminatedIndices).not.toContain(item.answerIndex);
    expect(new Set(h3.eliminatedIndices).size).toBe(2);

    // 已到最後一層：再按也不會多刪
    const h4 = await layer.getHint('s', item.id);

    expect(h4.level).toBe(3);
    expect(h4.eliminatedIndices).toEqual(h3.eliminatedIndices);
  });

  it('只能對目前派出的題目看提示', async () => {
    const { layer, item } = await firstItem();
    const other = item.id === 'k1-1' ? 'k1-2' : 'k1-1';

    await expect(layer.getHint('s', other)).rejects.toThrow('不是目前派給你的題目');
  });

  it('出題者寫好的提示優先，其次 AI 提示，AI 提示洩漏答案時改用模板', async () => {
    const leaky: TutorProvider = {
      ...new TemplateTutorProvider(),
      generateLesson: new TemplateTutorProvider().generateLesson,
      answerAnnotation: new TemplateTutorProvider().answerAnnotation,
      generateHint: async item => `答案是 ${item.options[item.answerIndex]}`,
    };
    const ctx = setup({ tutor: leaky });
    await ctx.engine.registerStudent('s');
    const step = await ctx.layer.getNextStep('s');
    const id = (step as { dispatch: { item: Item } }).dispatch.item.id;
    const h = await ctx.layer.getHint('s', id);

    expect(h.text).toContain('這題考的是「變數」');
  });

  it('伺服器記錄的提示層數會算進作答（前端回報 0 也一樣扣證據力）', async () => {
    const withHint = await firstItem();
    await withHint.layer.getHint('s', withHint.item.id);
    await withHint.layer.getHint('s', withHint.item.id);
    await withHint.layer.submitAnswer('s', withHint.item.id, true, 0, 20);

    const noHint = setup();
    await noHint.engine.registerStudent('s');
    await noHint.layer.getNextStep('s');
    await noHint.layer.submitAnswer('s', withHint.item.id, true, 0, 20);

    const a = await withHint.engine.getKnowledgeSnapshot('s', 'k1');
    const b = await noHint.engine.getKnowledgeSnapshot('s', 'k1');

    expect(a.mastery).toBeLessThan(b.mastery);
  });

  it('hintMaxLevel：4 個選項 3 層、2 個選項只有 1 層', () => {
    const base = { id: 'x', knowledgeId: 'k1', difficulty: 0.5, prompt: 'p', answerIndex: 0 };

    expect(hintMaxLevel({ ...base, options: ['a', 'b', 'c', 'd'] })).toBe(3);
    expect(hintMaxLevel({ ...base, options: ['對', '錯'] })).toBe(1);
  });

  it('leaksAnswer：含正解全文或「答案是 X」視為洩漏', () => {
    const item: Item = { id: 'x', knowledgeId: 'k1', difficulty: 0.5, prompt: 'p', options: ['int', 'double', 'char', 'bool'], answerIndex: 1 };

    expect(leaksAnswer('想想 double 的精度', item)).toBe(true);
    expect(leaksAnswer('答案是B', item)).toBe(true);
    expect(leaksAnswer('先想想混合運算時型別會怎麼提升', item)).toBe(false);
    expect(leaksAnswer('答案是 丙', { ...item, options: ['甲', '乙', '丙', '丁'], answerIndex: 2 })).toBe(true);
    expect(leaksAnswer('丙組的人先想想', { ...item, options: ['甲', '乙', '丙', '丁'], answerIndex: 2 })).toBe(false);
  });
});
