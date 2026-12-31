/**
 * 免費備援層測試：主力（Gemini）失敗後，付費 gpt-6-luna 之前先走
 * OpenRouter :free → Gemini Flash-Lite。
 *
 * 外部服務全部 mock（Gemini SDK + fetch），不真的呼叫任何 API。
 * 主力錯誤用不可重試的 400，避免 withAIRetry 的 backoff 拖慢測試；
 * 429 額度錯誤的跳過邏輯用 shouldSkipGeminiFlashLite 純函式驗證。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_GEMINI_FLASH_LITE_MODEL,
  DEFAULT_OPENROUTER_FREE_MODEL,
  generateAIText,
  isParseableJsonText,
  resolveGeminiFlashLiteModel,
  resolveOpenRouterFreeModel,
  shouldSkipGeminiFlashLite,
} from './textModel';

const geminiGenerate = vi.hoisted(() => vi.fn());

vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: null }),
}));

vi.mock('@/libs/Plan', () => ({
  isProOrAbove: async () => false,
  getUserPlanId: async () => 'free',
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent: (...args: unknown[]) => geminiGenerate(...args) };
  },
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { stream: vi.fn() };
  },
}));

const fetchMock = vi.fn();

const JSON_TEXT = JSON.stringify({ title: '光合作用', questions: [] });

function okChatResponse(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => '',
  };
}

function errChatResponse(status: number, body = 'error') {
  return {
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  };
}

/** 這次測試打了幾次某個 host 的 fetch */
function fetchCount(host: string): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes(host)).length;
}

/** Gemini SDK 被呼叫的 model 清單（依序） */
function geminiModelsCalled(): string[] {
  return geminiGenerate.mock.calls.map(([arg]) => (arg as { model: string }).model);
}

const ENV_KEYS = [
  'GEMINI_API_KEY',
  'GEMINI_API_KEY_BACKUP',
  'GROK_API_KEY',
  'OPENAI_API_KEY',
  'OPENAI_API_KEY_BACKUP',
  'OPENROUTER_API_KEY',
  'OPENROUTER_FREE_MODEL',
  'GEMINI_FLASH_LITE_MODEL',
] as const;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.OPENAI_API_KEY = 'test-openai-key';
  delete process.env.GEMINI_API_KEY_BACKUP;
  delete process.env.GROK_API_KEY;
  delete process.env.OPENAI_API_KEY_BACKUP;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_FREE_MODEL;
  delete process.env.GEMINI_FLASH_LITE_MODEL;

  geminiGenerate.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 主力 Gemini 失敗（不可重試的 400），Flash-Lite 成功 */
function mockGeminiPrimaryFailsFlashLiteSucceeds() {
  geminiGenerate.mockImplementation(async ({ model }: { model: string }) => {
    if (model === 'gemini-2.5-flash') {
      throw Object.assign(new Error('Gemini 400 bad request'), { status: 400 });
    }
    return { text: JSON_TEXT, candidates: [{ finishReason: 'STOP' }] };
  });
}

describe('免費備援純函式', () => {
  it('OpenRouter 模型：未設環境變數用預設，有設用環境變數', () => {
    expect(resolveOpenRouterFreeModel(undefined)).toBe(DEFAULT_OPENROUTER_FREE_MODEL);
    expect(resolveOpenRouterFreeModel('  ')).toBe(DEFAULT_OPENROUTER_FREE_MODEL);
    expect(resolveOpenRouterFreeModel('some/model:free')).toBe('some/model:free');
  });

  it('Flash-Lite 模型：未設環境變數用預設，有設用環境變數', () => {
    expect(resolveGeminiFlashLiteModel(undefined)).toBe(DEFAULT_GEMINI_FLASH_LITE_MODEL);
    expect(resolveGeminiFlashLiteModel('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
  });

  it('shouldSkipGeminiFlashLite：金鑰無效/權限錯誤跳過，429 額度錯誤不跳過', () => {
    expect(shouldSkipGeminiFlashLite(Object.assign(new Error('unauthorized'), { status: 401 }))).toBe(true);
    expect(shouldSkipGeminiFlashLite(Object.assign(new Error('forbidden'), { status: 403 }))).toBe(true);
    expect(shouldSkipGeminiFlashLite(new Error('API_KEY_INVALID'))).toBe(true);
    expect(shouldSkipGeminiFlashLite(new Error('API key not valid. Please pass a valid API key.'))).toBe(true);
    // 429：Flash-Lite 額度桶獨立，仍值得試
    expect(shouldSkipGeminiFlashLite(Object.assign(new Error('quota exceeded'), { status: 429 }))).toBe(false);
    expect(shouldSkipGeminiFlashLite(new Error('overloaded'))).toBe(false);
    expect(shouldSkipGeminiFlashLite(new Error('GEMINI_TRUNCATED'))).toBe(false);
  });

  it('isParseableJsonText：合法 JSON（含前後雜訊）true，說明文字 false', () => {
    expect(isParseableJsonText(JSON_TEXT)).toBe(true);
    expect(isParseableJsonText(`以下是題目：\n${JSON_TEXT}`)).toBe(true);
    expect(isParseableJsonText('抱歉，我無法生成')).toBe(false);
    expect(isParseableJsonText('{壞掉的 json')).toBe(false);
  });
});

describe('generateAIText 免費備援鏈（主力 Gemini 失敗時）', () => {
  it('沒設 OPENROUTER_API_KEY：跳過 OpenRouter 層，直接試 Flash-Lite 成功，不打付費 OpenAI', async () => {
    mockGeminiPrimaryFailsFlashLiteSucceeds();

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('gemini-flash-lite');
    expect(result.text).toBe(JSON_TEXT);
    expect(fetchCount('openrouter.ai')).toBe(0);
    expect(fetchCount('api.openai.com')).toBe(0);
    expect(geminiModelsCalled()).toEqual(['gemini-2.5-flash', DEFAULT_GEMINI_FLASH_LITE_MODEL]);
  });

  it('OpenRouter 成功：用免費模型回傳，不打 Flash-Lite 也不打付費 OpenAI', async () => {
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    geminiGenerate.mockRejectedValue(Object.assign(new Error('Gemini 400'), { status: 400 }));
    fetchMock.mockResolvedValue(okChatResponse(JSON_TEXT));

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('openrouter');
    expect(fetchCount('openrouter.ai')).toBe(1);
    expect(fetchCount('api.openai.com')).toBe(0);
    // 只打了主力 Gemini，沒打 Flash-Lite
    expect(geminiModelsCalled()).toEqual(['gemini-2.5-flash']);

    // 送出的 model 是預設免費模型
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));

    expect(body.model).toBe(DEFAULT_OPENROUTER_FREE_MODEL);
  });

  it('OpenRouter 失敗：往下走 Flash-Lite 成功', async () => {
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    mockGeminiPrimaryFailsFlashLiteSucceeds();
    fetchMock.mockResolvedValue(errChatResponse(429, 'rate limited'));

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('gemini-flash-lite');
    expect(fetchCount('openrouter.ai')).toBe(1); // 只打一次，不重試轟炸免費額度
    expect(fetchCount('api.openai.com')).toBe(0);
  });

  it('OpenRouter 回傳非 JSON：視為該層失敗，往下走 Flash-Lite', async () => {
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    mockGeminiPrimaryFailsFlashLiteSucceeds();
    fetchMock.mockResolvedValue(okChatResponse('抱歉，我無法生成題目'));

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('gemini-flash-lite');
    expect(result.text).toBe(JSON_TEXT);
  });

  it('主力因金鑰無效失敗：跳過 Flash-Lite（同一把鑰匙救不回來），直接走付費 OpenAI', async () => {
    geminiGenerate.mockRejectedValue(new Error('API_KEY_INVALID'));
    fetchMock.mockResolvedValue(okChatResponse(JSON_TEXT));

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('openai');
    expect(geminiModelsCalled()).toEqual(['gemini-2.5-flash']);
    expect(fetchCount('api.openai.com')).toBe(1);
  });

  it('免費層全失敗：走付費 OpenAI 成功（最後防線不變）', async () => {
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    geminiGenerate.mockRejectedValue(Object.assign(new Error('Gemini 400'), { status: 400 }));
    fetchMock.mockImplementation(async (url: string) =>
      String(url).includes('openrouter.ai')
        ? errChatResponse(500)
        : okChatResponse(JSON_TEXT));

    const result = await generateAIText({ prompt: '出題', json: true });

    expect(result.usedModel).toBe('openai');
    expect(fetchCount('openrouter.ai')).toBe(1);
    expect(fetchCount('api.openai.com')).toBe(1);
  });

  it('全鏈失敗且有 OPENAI_API_KEY：拋 OpenAI 的錯誤（與加免費層之前一致）', async () => {
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    geminiGenerate.mockRejectedValue(Object.assign(new Error('Gemini 400'), { status: 400 }));
    fetchMock.mockImplementation(async (url: string) =>
      String(url).includes('openrouter.ai')
        ? errChatResponse(500, 'openrouter down')
        : errChatResponse(500, 'openai down'));

    await expect(generateAIText({ prompt: '出題', json: true }))
      .rejects.toThrow(/gpt-6-luna 500/);
  });

  it('全鏈失敗且沒設 OPENAI_API_KEY：拋主力錯誤（與加免費層之前一致）', async () => {
    delete process.env.OPENAI_API_KEY;
    geminiGenerate.mockImplementation(async ({ model }: { model: string }) => {
      if (model === 'gemini-2.5-flash') {
        throw Object.assign(new Error('Gemini 主力錯誤'), { status: 400 });
      }
      throw Object.assign(new Error('Flash-Lite 也失敗'), { status: 400 });
    });

    await expect(generateAIText({ prompt: '出題', json: true }))
      .rejects.toThrow('Gemini 主力錯誤');
    expect(fetchCount('api.openai.com')).toBe(0);
  });
});
