/**
 * generate-questions 的 Bloom 逐題標註（withBloom）。
 * Gemini SDK mock 成直接回傳 JSON，驗證 prompt 有沒有帶標註規則、回應有沒有逐題驗證。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const geminiGenerate = vi.hoisted(() => vi.fn());

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'user_1' }) }));
vi.mock('@/actions/aiUsageActions', () => ({
  checkAndIncrementAiUsage: async () => ({ allowed: true, remaining: 99 }),
}));
vi.mock('@/libs/Plan', () => ({ isProOrAbove: async () => false, isUserProOrAbove: async () => false }));
vi.mock('@/libs/DB', () => ({ db: {} }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent: (...args: unknown[]) => geminiGenerate(...args) };
  },
}));

function geminiReturns(questions: unknown[]) {
  geminiGenerate.mockResolvedValue({
    text: JSON.stringify({ title: '光合作用', questions }),
    candidates: [{ finishReason: 'STOP' }],
  });
}

function promptSent(): string {
  const args = geminiGenerate.mock.calls[0]?.[0] as { contents: { parts: { text: string }[] }[] };
  return args.contents[0]!.parts[0]!.text;
}

async function post(body: unknown) {
  const { POST } = await import('./route');
  const res = await POST(new Request('http://localhost/api/ai/generate-questions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return res.json();
}

const MC = { type: 'mc', question: '題目', options: ['(A)甲', '(B)乙', '(C)丙', '(D)丁'], answer: 'B', explanation: '說明' };

describe('generate-questions withBloom', () => {
  beforeEach(() => {
    geminiGenerate.mockReset();
  });

  it('withBloom=true：prompt 帶逐題標註規則，回應逐題轉成 bloomLevel / learningObjective / difficulty', async () => {
    // 三題題幹要不同：同批近似重複會被生成後去重移除（P1），這裡驗的是 Bloom 標註
    geminiReturns([
      { ...MC, question: '比較光反應與暗反應的差異，下列何者正確？', bloom_level: '分析', learning_objective: '能比較光反應與暗反應', difficulty: 4 },
      { ...MC, question: '判斷這個光合作用實驗設計是否合理，下列何者正確？', bloom_level: '評估', learning_objective: '能判斷實驗設計', difficulty: 9 },
      { ...MC, question: '光合作用的主要產物是什麼？' },
    ]);

    const data = await post({ topic: '光合作用', types: ['mc'], count: 3, withBloom: true });

    expect(promptSent()).toContain('【Bloom 認知層級逐題標註】');
    expect(data.questions[0]).toMatchObject({ bloomLevel: '分析', learningObjective: '能比較光反應與暗反應', difficulty: 4 });
    expect(data.questions[1]).toMatchObject({ bloomLevel: '評鑑', difficulty: null });
    expect(data.questions[2]).toMatchObject({ bloomLevel: null, learningObjective: '', difficulty: null });
  });

  it('未帶 withBloom：prompt 與回應都維持原樣（其他出題入口不受影響）', async () => {
    geminiReturns([{ ...MC }]);

    const data = await post({ topic: '光合作用', types: ['mc'], count: 1 });

    expect(promptSent()).not.toContain('Bloom 認知層級逐題標註');
    expect(data.questions[0]).not.toHaveProperty('bloomLevel');
  });

  it('帶 bloomMix：prompt 帶配比與評鑑／創造品質規則，且蓋過單一 Bloom 框架', async () => {
    geminiReturns([{ ...MC, bloom_level: '記憶', difficulty: 1 }]);

    const data = await post({
      topic: '光合作用',
      types: ['mc', 'short'],
      count: 5,
      framework: 'bloom-remember',
      bloomMix: { 記憶: 30, 理解: 30, 應用: 20, 分析: 10, 評鑑: 5, 創造: 5 },
    });

    const prompt = promptSent();

    expect(prompt).toContain('本次所有題型合計 10 題');
    expect(prompt).toContain('【評鑑／創造題命題規則】');
    expect(prompt).not.toContain('請依 Bloom 認知層次「記憶」');
    expect(data.questions[0]).toMatchObject({ bloomLevel: '記憶', difficulty: 1 });
  });
});
