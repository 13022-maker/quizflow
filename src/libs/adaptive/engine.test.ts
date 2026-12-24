import { describe, expect, it } from 'vitest';

import type { Item, ItemBank } from './engine';
import { AdaptiveEngine, pickNearestByDifficulty } from './engine';

function makeItem(id: string, difficulty: number): Item {
  return {
    id,
    knowledgeId: 'k1',
    difficulty,
    prompt: `題目 ${id}`,
    options: ['A', 'B'],
    answerIndex: 0,
  };
}

describe('pickNearestByDifficulty', () => {
  it('只有一題最接近目標難度時，必挑那一題', () => {
    const pool = [makeItem('near', 0.5), makeItem('far', 0.9)];
    const picked = pickNearestByDifficulty(pool, 0.5);

    expect(picked.id).toBe('near');
  });

  it('多題並列最接近目標難度時，多次呼叫應有機會選到不同題目（隨機化生效）', () => {
    const pool = [makeItem('tie-a', 0.4), makeItem('tie-b', 0.6), makeItem('far', 0.9)];
    // 目標難度 0.5：tie-a 與 tie-b 距離都是 0.1，far 距離 0.4，far 永遠不該被選到
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      seen.add(pickNearestByDifficulty(pool, 0.5).id);
    }

    expect(seen.has('far')).toBe(false);
    expect(seen.size).toBe(2); // tie-a 與 tie-b 都應該在 200 次內至少出現過一次
  });
});

// ---------------------------------------------------------------------------
// 防背答案：做過的題（正解已揭露）不再當新題派，答對也不加精熟度
// ---------------------------------------------------------------------------
describe('AdaptiveEngine 防背答案', () => {
  const graph = { nodes: [{ id: 'k1', name: '觀念一', prerequisites: [] }] };
  const bank = (): ItemBank => ({
    items: [
      { id: 'a', knowledgeId: 'k1', difficulty: 0.4, prompt: 'A', options: ['0', '1', '2', '3'], answerIndex: 1 },
      { id: 'b', knowledgeId: 'k1', difficulty: 0.5, prompt: 'B', options: ['0', '1', '2', '3'], answerIndex: 2 },
    ],
  });

  it('答錯後下一題一定是沒做過的題，不會派回同一題', async () => {
    const eng = new AdaptiveEngine(graph, bank());
    await eng.registerStudent('s');
    const first = await eng.getNextItem('s');
    await eng.updateStudentState('s', first!.item.id, false, 0, 20);
    const second = await eng.getNextItem('s');

    expect(second!.item.id).not.toBe(first!.item.id);
    expect(second!.isReview).toBeUndefined();
  });

  it('題目都做過才派複習題，並標記 isReview，且優先派最久沒做的那題', async () => {
    const eng = new AdaptiveEngine(graph, bank());
    await eng.registerStudent('s');
    await eng.updateStudentState('s', 'a', false, 0, 20);
    await eng.updateStudentState('s', 'b', false, 0, 20);
    const next = await eng.getNextItem('s');

    expect(next!.isReview).toBe(true);
    expect(next!.item.id).toBe('a');
  });

  it('複習題答對：精熟度與目標難度都不變，只增加作答次數', async () => {
    const eng = new AdaptiveEngine(graph, bank());
    await eng.registerStudent('s');
    await eng.updateStudentState('s', 'a', false, 0, 20);
    const before = await eng.getKnowledgeSnapshot('s', 'k1');
    await eng.updateStudentState('s', 'a', true, 0, 20);
    const after = await eng.getKnowledgeSnapshot('s', 'k1');

    expect(after.mastery).toBe(before.mastery);
    expect(after.targetDifficulty).toBe(before.targetDifficulty);
    expect(after.attempts).toBe(2);
  });

  it('複習題答錯仍會扣精熟度', async () => {
    const eng = new AdaptiveEngine(graph, bank());
    await eng.registerStudent('s');
    await eng.updateStudentState('s', 'a', true, 0, 20);
    const before = await eng.getKnowledgeSnapshot('s', 'k1');
    await eng.updateStudentState('s', 'a', false, 0, 20);
    const after = await eng.getKnowledgeSnapshot('s', 'k1');

    expect(after.mastery).toBeLessThan(before.mastery);
  });

  it('addItems 加入變化題後可當新題派，且不改動原本傳入的題庫物件', async () => {
    const original = bank();
    const eng = new AdaptiveEngine(graph, original);
    await eng.registerStudent('s');
    await eng.updateStudentState('s', 'a', false, 0, 20);
    await eng.updateStudentState('s', 'b', false, 0, 20);

    expect(eng.addItems([{ id: 'VAR-1', knowledgeId: 'k1', difficulty: 0.4, prompt: 'A2', options: ['0', '1', '2', '3'], answerIndex: 3, variantOf: 'a' }])).toBe(1);
    expect(eng.addItems([{ id: 'VAR-1', knowledgeId: 'k1', difficulty: 0.4, prompt: 'A2', options: ['0', '1'], answerIndex: 0 }])).toBe(0);
    expect(original.items).toHaveLength(2);
    expect((await eng.getNextItem('s'))!.item.id).toBe('VAR-1');
  });

  it('reopenKnowledgeItems 讓做過的題重新變成新題', async () => {
    const eng = new AdaptiveEngine(graph, bank());
    await eng.registerStudent('s');
    await eng.updateStudentState('s', 'a', false, 0, 20);
    await eng.updateStudentState('s', 'b', false, 0, 20);

    expect(await eng.hasFreshItem('s', 'k1')).toBe(false);

    await eng.reopenKnowledgeItems('s', 'k1');

    expect(await eng.hasFreshItem('s', 'k1')).toBe(true);
  });
});
