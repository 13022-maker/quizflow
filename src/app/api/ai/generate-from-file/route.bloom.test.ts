/**
 * 上傳教材出題（generate-from-file）的 Bloom 層級配比與逐題標註。
 * 用 Markdown 檔上傳（純文字，不經 pdf-lib），Gemini SDK mock 成直接回 JSON。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const geminiGenerate = vi.hoisted(() => {
  // route 在 module 載入時判斷有沒有 GEMINI_API_KEY，要在 import 之前設好
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  delete process.env.ANTHROPIC_API_KEY;
  return vi.fn();
});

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

const MC = { type: 'mc', question: '題目', options: ['(A)甲', '(B)乙', '(C)丙', '(D)丁'], answer: 'B', explanation: '說明' };

function geminiReturns(questions: unknown[]) {
  geminiGenerate.mockResolvedValue({
    text: JSON.stringify({ title: '光合作用', questions }),
    candidates: [{ finishReason: 'STOP' }],
  });
}

function promptSent(): string {
  const args = geminiGenerate.mock.calls[0]?.[0] as { contents: { parts: { text?: string }[] }[] };
  return args.contents[0]!.parts.map(p => p.text ?? '').join('');
}

async function post(fields: Record<string, string>) {
  const fd = new FormData();
  fd.append('file', new File(['# 光合作用\n\n植物利用葉綠素吸收陽光，把二氧化碳和水轉成養分與氧氣。'], 'notes.md', { type: 'text/markdown' }));
  for (const [k, v] of Object.entries(fields)) {
    fd.append(k, v);
  }
  const { POST } = await import('./route');
  const res = await POST(new Request('http://localhost/api/ai/generate-from-file', { method: 'POST', body: fd }));
  return res.json();
}

describe('generate-from-file Bloom 配比', () => {
  beforeEach(() => {
    geminiGenerate.mockReset();
  });

  it('帶 bloomMix（JSON 字串）：prompt 帶配比，回應逐題轉成 bloomLevel', async () => {
    geminiReturns([{ ...MC, bloom_level: '應用', learning_objective: '能判斷光合作用條件', difficulty: 3 }]);

    const data = await post({
      types: JSON.stringify(['mc']),
      count: '10',
      bloomMix: JSON.stringify({ 記憶: 30, 理解: 30, 應用: 20, 分析: 10, 評鑑: 5, 創造: 5 }),
    });

    const prompt = promptSent();

    expect(prompt).toContain('本次所有題型合計 10 題');
    expect(prompt).toContain('本次沒有簡答題，不出創造題');
    expect(data.questions[0]).toMatchObject({ bloomLevel: '應用', learningObjective: '能判斷光合作用條件', difficulty: 3 });
  });

  it('沒帶 bloomMix：prompt 與回應維持原樣', async () => {
    geminiReturns([{ ...MC }]);

    const data = await post({ types: JSON.stringify(['mc']), count: '1' });

    expect(promptSent()).not.toContain('Bloom');
    expect(data.questions[0]).not.toHaveProperty('bloomLevel');
  });
});
