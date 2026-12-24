/**
 * 模擬測試：用內建學科題庫跑三種學生，確認「精熟」判定可靠。
 * 2026-12 改版前（main@564a103）同樣模擬的結果（cpp、各 200 次）：
 *   - 只背答案的學生：200/200 全部精熟，中位數 20 題
 *   - 對錯交替的學生：200/200 作答 80 題仍沒結束，系統也沒提醒老師
 *   - 85% 答對的學生：200/200 精熟，中位數 11 題
 */
import { describe, expect, it } from 'vitest';

import { AdaptiveEngine } from './engine';
import { getSubject } from './subjects';
import { BloomTutorLayer, TemplateTutorProvider, type VariantSource } from './tutor';

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Agent = 'memorizer' | 'alternator' | 'learner85';

/** 假的變化題來源：複製來源題成新 id、新題幹（模擬 AI 產生同概念換數字的題），每個知識點最多 20 題 */
function fakeVariants(engine: AdaptiveEngine): VariantSource {
  let n = 0;
  return {
    ensureFreshItem: async (_s, k, source) => {
      if (engine.getItemsForKnowledge(k).filter(i => i.variantOf).length >= 20) {
        return false;
      }
      n++;
      engine.addItems([{ ...source, id: `VAR-${n}`, prompt: `${source.prompt}（變化 ${n}）`, knowledgeId: k, variantOf: source.id }]);
      return true;
    },
  };
}

async function simulate(subjectId: string, agent: Agent, seed: number, withVariants: boolean) {
  const rnd = mulberry32(seed);
  const origRandom = Math.random;
  Math.random = rnd; // 讓派題的隨機挑題可重現
  try {
    const s = getSubject(subjectId);
    const engine = new AdaptiveEngine(s.graph, s.itemBank);
    const layer = new BloomTutorLayer(engine, s.graph, s.itemBank, new TemplateTutorProvider(), () => {}, {
      variants: withVariants ? fakeVariants(engine) : undefined,
    });
    await engine.registerStudent('sim');
    const seenAnswers = new Set<string>(); // 作答後系統會揭露正解：背答案的學生記住看過的題幹
    let answered = 0;
    let toggle = true;
    while (answered < 80) {
      const step = await layer.getNextStep('sim');
      if (step.type === 'completed') {
        return { outcome: 'mastered_all', answered };
      }
      if (step.type === 'stuck') {
        return { outcome: `stuck:${step.reason}`, answered };
      }
      if (step.type === 'lesson') {
        await layer.completeLesson('sim');
        continue;
      }
      const item = engine.findItem(step.dispatch.item.id)!;
      let correct: boolean;
      if (agent === 'memorizer') {
        correct = seenAnswers.has(item.prompt) || Math.floor(rnd() * item.options.length) === item.answerIndex;
      } else if (agent === 'alternator') {
        correct = toggle;
        toggle = !toggle;
      } else {
        correct = rnd() < 0.85;
      }
      await layer.submitAnswer('sim', item.id, correct, 0, 20);
      seenAnswers.add(item.prompt);
      answered++;
    }
    return { outcome: 'not_finished', answered };
  } finally {
    Math.random = origRandom;
  }
}

async function tally(subjectId: string, agent: Agent, withVariants: boolean, runs = 200) {
  const counts: Record<string, number> = {};
  for (let seed = 1; seed <= runs; seed++) {
    const r = await simulate(subjectId, agent, seed, withVariants);
    counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  }
  return counts;
}

describe('適性學習模擬（cpp 題庫，各 200 次）', () => {
  it('只背答案、題目用完又沒有變化題：沒有人被判精熟，全部停下來請老師協助', async () => {
    expect(await tally('cpp', 'memorizer', false)).toEqual({ 'stuck:pool_exhausted': 200 });
  });

  it('只背答案、有變化題可補：絕大多數停在卡關，只剩極少數靠猜對過關（≤ 5%）', async () => {
    const counts = await tally('cpp', 'memorizer', true);

    expect(counts.mastered_all ?? 0).toBeLessThanOrEqual(10);
    expect(counts.not_finished ?? 0).toBe(0);
  });

  it('對錯交替：不再無限循環，一定會停下來通知老師', async () => {
    expect(await tally('cpp', 'alternator', true)).toEqual({ 'stuck:no_progress': 200 });
    expect(await tally('cpp', 'alternator', false)).toEqual({ 'stuck:pool_exhausted': 200 });
  });

  it('85% 答對的學生在有變化題時全部能精熟（不會被新規則誤擋）', async () => {
    expect(await tally('cpp', 'learner85', true)).toEqual({ mastered_all: 200 });
  });
}, 60000);
