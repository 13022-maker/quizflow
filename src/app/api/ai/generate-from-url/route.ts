/**
 * 從 YouTube 影片或 Google Docs 連結自動抓取內容 → AI 出題
 *
 * POST /api/ai/generate-from-url
 * Body: { url, types, count, difficulty }
 *
 * 支援：
 * - YouTube：抓自動字幕（公開影片）
 * - Google Docs：抓純文字（需設為「知道連結的人可檢視」）
 */

import Anthropic from '@anthropic-ai/sdk';
import { auth } from '@clerk/nextjs/server';
import { GoogleGenAI } from '@google/genai';
import { NextResponse } from 'next/server';
import { YoutubeTranscript } from 'youtube-transcript';

import { checkAndIncrementAiUsage } from '@/actions/aiUsageActions';
import { buildAnswerAliasRule } from '@/lib/ai/answerAliasPrompt';
import { buildCodeSnippetRule } from '@/lib/ai/codeSnippetPrompt';
import { buildNoFigureReferenceRule } from '@/lib/ai/figureReferencePrompt';
import { QUIZ_MODEL_OPTIONS } from '@/lib/ai/quizModelOptions';
import { buildSingleAnswerRule } from '@/lib/ai/singleAnswerPrompt';
import { canUseClaude, FREE_AI_UNAVAILABLE_MESSAGE } from '@/lib/ai/textModel';
import { ensureCodeSnippets } from '@/lib/codeBlock';
import { fetchExistingQuestionStems } from '@/lib/quiz/existingQuestionStems';
import { buildExistingQuestionsNote, dedupeGeneratedQuestions } from '@/lib/quiz/questionDedup';

export const runtime = 'nodejs';
export const maxDuration = 60;

const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
const hasAnthropicKey = Boolean(process.env.ANTHROPIC_API_KEY?.trim());

const genAI = hasGeminiKey
  ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! })
  : null;
const anthropic = hasAnthropicKey ? new Anthropic() : null;

// YouTube video ID 擷取（支援多種 URL 格式）
function extractYouTubeId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([\w-]{11})/,
    /youtube\.com\/shorts\/([\w-]{11})/,
  ];
  for (const p of patterns) {
    const match = url.match(p);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

// Google Docs ID 擷取
function extractGoogleDocId(url: string): string | null {
  const match = url.match(/docs\.google\.com\/document\/d\/([\w-]+)/);
  return match?.[1] ?? null;
}

// 判斷 URL 類型
type UrlType = 'youtube' | 'googledoc' | 'unknown';
function detectUrlType(url: string): UrlType {
  if (extractYouTubeId(url)) {
    return 'youtube';
  }
  if (extractGoogleDocId(url)) {
    return 'googledoc';
  }
  return 'unknown';
}

// 將 youtube-transcript 錯誤分類成老師看得懂的繁中訊息
function classifyYouTubeError(err: unknown): string {
  const msg = err instanceof Error ? err.message.toLowerCase() : '';

  // 字幕被上傳者關閉
  if (msg.includes('disabled')) {
    return '此影片的字幕已被上傳者關閉，無法擷取內容。請嘗試其他影片，或改用「上傳講義」模式。';
  }
  // 影片不存在 / 私人 / 已刪除
  if (msg.includes('unavailable') || msg.includes('not found') || msg.includes('404')) {
    return '此影片不存在或為私人影片，無法讀取。請確認連結正確且影片為公開。';
  }
  // 沒有任何字幕（自動字幕未產生）
  if (msg.includes('no transcript') || msg.includes('could not') || msg.includes('transcript')) {
    return '此影片沒有可用的字幕（可能尚未自動產生）。請嘗試其他影片，或改用「上傳講義」模式。';
  }
  // 網路逾時 / 伺服器錯誤
  if (msg.includes('timeout') || msg.includes('econnrefused') || msg.includes('fetch') || msg.includes('network')) {
    return '系統暫時無法讀取 YouTube，請稍後再試。';
  }
  // 未知錯誤
  return 'YouTube 字幕擷取失敗，請確認連結正確後重試。';
}

// 抓 YouTube 字幕文字
async function fetchYouTubeTranscript(videoId: string): Promise<string> {
  // 優先抓繁中 → 簡中 → 自動偵測
  let transcriptItems;
  try {
    transcriptItems = await YoutubeTranscript.fetchTranscript(videoId, { lang: 'zh-TW' })
      .catch(() => YoutubeTranscript.fetchTranscript(videoId, { lang: 'zh' }))
      .catch(() => YoutubeTranscript.fetchTranscript(videoId));
  } catch (err) {
    throw new Error(classifyYouTubeError(err));
  }

  if (!transcriptItems || transcriptItems.length === 0) {
    throw new Error('此影片沒有可用的字幕（可能尚未自動產生）。請嘗試其他影片，或改用「上傳講義」模式。');
  }

  return transcriptItems.map(item => item.text).join(' ');
}

// 抓 Google Docs 純文字（僅限公開文件）
async function fetchGoogleDocText(docId: string): Promise<string> {
  const exportUrl = `https://docs.google.com/document/d/${docId}/export?format=txt`;
  const res = await fetch(exportUrl, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error('無法讀取此 Google 文件，請確認已設為「知道連結的人可檢視」');
  }
  const text = await res.text();
  if (!text || text.trim().length < 10) {
    throw new Error('文件內容太少，無法出題');
  }
  return text;
}

// 難度只描述「多少學生答得出來」，不綁 Bloom 認知層級
const DIFF_LABELS: Record<string, string> = {
  easy: '簡單（預期約八成學生能答對）',
  medium: '中等（預期約一半學生能答對）',
  hard: '困難（預期約兩成學生能答對）',
};

const TYPE_LABELS: Record<string, string> = {
  mc: '選擇題（4選1，標明正確選項字母）',
  tf: '是非題（答案為「○」或「✕」）',
  fill: '填空題（用 ___ 標空格；單一空格 answer 給別名陣列，如 ["就緒佇列", "ready queue"]；同一題有多個空格時，answer 依空格順序用「、」分隔，例如「葉綠體、氧氣」）',
  short: '簡答題（附參考答案）',
  rank: '排序題（提供 3-5 個項目，answer 為依正確順序排列的項目陣列）',
  cloze: '克漏字題（80-150 字短文，挑 3-5 個關鍵詞彙用 [[詞彙]] 標記挖空，可帶英文別名 [[詞彙||English]]，question 欄位放整段含標記的文章，不需要 answer 欄位）',
};

// 過載自動重試
async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number; code?: number }).status
        ?? (err as { code?: number }).code;
      const retryable = status === 429 || status === 529 || (typeof status === 'number' && status >= 500);
      if (!retryable || i === maxRetries - 1) {
        throw err;
      }
      await new Promise(r => setTimeout(r, (i + 1) * 1500));
    }
  }
  throw new Error('AI API 目前過載，請稍後再試');
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: '未登入' }, { status: 401 });
  }

  const quota = await checkAndIncrementAiUsage(userId);
  if (!quota.allowed) {
    return NextResponse.json(
      { error: quota.reason, upgradeRequired: true, remaining: 0 },
      { status: 403 },
    );
  }

  const body = await request.json();
  const url: string = body.url?.trim();
  const types: string[] = body.types ?? ['mc'];
  const count: number = body.count ?? 5;
  const difficulty: string = body.difficulty ?? 'medium';
  const model: string = body.model ?? 'gemini';

  if (!url) {
    return NextResponse.json({ error: '請提供連結' }, { status: 400 });
  }

  const urlType = detectUrlType(url);
  if (urlType === 'unknown') {
    return NextResponse.json(
      { error: '目前僅支援 YouTube 影片連結和 Google 文件連結' },
      { status: 400 },
    );
  }

  // 抓取內容
  let sourceText: string;
  let sourceLabel: string;
  try {
    if (urlType === 'youtube') {
      const videoId = extractYouTubeId(url)!;
      sourceText = await fetchYouTubeTranscript(videoId);
      sourceLabel = 'YouTube 影片字幕';
    } else {
      const docId = extractGoogleDocId(url)!;
      sourceText = await fetchGoogleDocText(docId);
      sourceLabel = 'Google 文件';
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '內容抓取失敗';
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  // 截取前 15000 字避免超過 token 限制
  const trimmedText = sourceText.slice(0, 15000);

  const diffLabel = DIFF_LABELS[difficulty] || '中等';
  // 避重脈絡：前端帶 quizId 時查該測驗現有題幹（驗所有權、fail-open）
  const existingStems = await fetchExistingQuestionStems(body.quizId, userId);
  const typesPrompt = types.map(t => `- ${TYPE_LABELS[t]}，共 ${count} 題`).join('\n');

  const prompt = `你是台灣高中的出題專家。以下是從${sourceLabel}擷取的內容，請根據此內容出題。

來源內容：
${trimmedText}

難度：${diffLabel}
出題類型：
${typesPrompt}

規則：
1. 所有題目必須根據上面內容出題，不可自行捏造
2. 只回傳合法 JSON，不要 markdown 或任何說明文字
3. 數學與科學符號只能使用 Unicode（如 π √ ² ³ ½ ≤ ≥ × ÷ ± ∞ ≠ ≈ ∑ ∫），禁止使用 LaTeX 語法
4. 分數寫作 1/2、2/3；次方寫作 x²、x³；根號寫作 √2
5. 若上面內容本身是選擇題格式（含①②③④或 A/B/C/D 等選項標號），出「填空題」時請將題幹與正確選項的文字內容重組成一句完整敘述句，把關鍵詞彙或答案內容挖空（用 ___ 標示），answer 填正確選項的實際文字內容；不要照抄原本的①②③④符號，也不要整段原封不動照搬選擇題格式
6. JSON 格式：
{
  "title": "根據內容自動命名的試卷標題",
  "questions": [
    { "type": "mc", "question": "題目", "options": ["(A)..","(B)..","(C)..","(D).."], "answer": "A", "explanation": "說明" },
    { "type": "tf", "question": "敘述句題目", "answer": "○", "explanation": "說明" },
    { "type": "fill", "question": "含 ___ 的題目", "answer": ["中文答案", "English alias"], "explanation": "" },
    { "type": "short", "question": "簡答題目", "answer": "參考答案", "explanation": "" },
    { "type": "rank", "question": "請依時間先後排列下列事件", "options": ["事件A","事件B","事件C","事件D"], "answer": ["事件A","事件B","事件C","事件D"], "explanation": "說明" },
    { "type": "cloze", "question": "光合作用是植物利用[[葉綠素||chlorophyll]]吸收[[陽光||sunlight]]，將二氧化碳和水轉化成養分與氧氣的過程。", "explanation": "說明" }
  ]
}
每種題型各出 ${count} 題，只出勾選的題型，所有文字使用繁體中文。
單選題（mc）的正確答案（A/B/C/D）位置務必平均分散在四個字母之間，不要讓多題答案集中在同一個字母（尤其避免全部落在 A 或 C）。${buildCodeSnippetRule()}${buildSingleAnswerRule()}${buildAnswerAliasRule(types)}${buildExistingQuestionsNote(existingStems)}${buildNoFigureReferenceRule()}`;

  // 成本閘門：只有 Pro 才能用到 Claude（首選或備援都算）
  const allowClaude = await canUseClaude();

  // 選定模型：Gemini 未設 key 時自動 fallback 到 Claude
  let effectiveModel = model;
  // 免費用戶選 Claude → 靜默轉 Gemini（比照 generate-from-file）
  if (effectiveModel === 'claude' && !allowClaude) {
    console.warn('[generate-from-url] 非付費用戶選 Claude，靜默轉 Gemini');
    effectiveModel = 'gemini';
  }
  if (effectiveModel !== 'claude' && !hasGeminiKey) {
    if (!allowClaude) {
      return NextResponse.json({ error: FREE_AI_UNAVAILABLE_MESSAGE }, { status: 503 });
    }
    if (!hasAnthropicKey) {
      return NextResponse.json(
        { error: 'AI 命題服務尚未啟用：伺服器缺少 GEMINI_API_KEY 與 ANTHROPIC_API_KEY，請聯繫管理員。' },
        { status: 503 },
      );
    }
    console.warn('[generate-from-url] GEMINI_API_KEY 未設定，自動改用 Claude');
    effectiveModel = 'claude';
  }
  if (effectiveModel === 'claude' && !hasAnthropicKey) {
    return NextResponse.json(
      { error: '伺服器尚未設定 ANTHROPIC_API_KEY，無法使用 Claude 命題。請改選 Gemini 或聯繫管理員。' },
      { status: 503 },
    );
  }

  try {
    let raw: string;

    if (effectiveModel === 'claude') {
      const message = await callWithRetry(() =>
        anthropic!.messages.create({
          model: QUIZ_MODEL_OPTIONS.claude.id,
          max_tokens: 4096,
          messages: [{ role: 'user', content: prompt }],
        }));
      raw = (message.content[0] as { type: string; text: string }).text ?? '';
    } else {
      const response = await callWithRetry(() =>
        genAI!.models.generateContent({
          model: QUIZ_MODEL_OPTIONS.gemini.id,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          // 關掉 thinking 讓 100% token 給 JSON;上限提到 16384 防長題截斷
          config: {
            maxOutputTokens: 16384,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 },
          },
        }));
      raw = response.text ?? '';
      // finishReason 非 STOP = 輸出被截斷,改走 Claude 重出（前提:有 ANTHROPIC_API_KEY）
      const finishReason = response.candidates?.[0]?.finishReason;
      if (finishReason && finishReason !== 'STOP') {
        console.warn(`[generate-from-url] Gemini finishReason=${finishReason}（${raw.length} 字），改走 Claude 重出`);
        if (hasAnthropicKey && allowClaude) {
          const message = await callWithRetry(() =>
            anthropic!.messages.create({
              model: QUIZ_MODEL_OPTIONS.claude.id,
              max_tokens: 4096,
              messages: [{ role: 'user', content: prompt }],
            }));
          raw = (message.content[0] as { type: string; text: string }).text ?? '';
        }
        // 沒 Claude key 或非 Pro：把已截斷的 raw 留給 JSON.parse 失敗後回前端錯誤
      }
    }

    const match = raw.match(/\{[\s\S]*\}/);
    const jsonText = match ? match[0] : raw;

    let result;
    try {
      result = JSON.parse(jsonText);
    } catch {
      console.error(`[generate-from-url] ${model} 回傳非 JSON：`, raw.slice(0, 500));
      return NextResponse.json({ error: 'AI 回傳格式錯誤，請重試' }, { status: 500 });
    }

    // 後處理：確保聽力題 type 正確
    const hasListening = types.includes('listening');
    if (hasListening && result.questions) {
      const requestedTypes = new Set(types);
      for (const q of result.questions) {
        if (q.listeningText && q.type !== 'listening') {
          q.type = 'listening';
        }
        if (requestedTypes.has('listening') && q.type === 'mc' && !requestedTypes.has('mc')) {
          q.type = 'listening';
        }
      }
    }

    // 程式題:AI 把程式碼放在獨立欄位就併回題目;仍缺程式碼的題目記 log(前端會另外警告老師)
    const codeCheck = ensureCodeSnippets(result.questions);
    if (codeCheck.repaired || codeCheck.missing.length) {
      console.warn(`[generate-from-url] ${effectiveModel} 程式碼修補 ${codeCheck.repaired} 題,仍缺程式碼題目 index=${JSON.stringify(codeCheck.missing)}`);
    }

    // 生成後去重：同批內與現有題目的近似重複移除，數量以 additive 欄位回報
    if (Array.isArray(result.questions)) {
      const deduped = dedupeGeneratedQuestions(result.questions, existingStems);
      result.questions = deduped.questions;
      result.duplicatesRemoved = deduped.removed.length;
    }

    return NextResponse.json(result);
  } catch (err) {
    const status = (err as { status?: number; code?: number }).status
      ?? (err as { code?: number }).code;
    const msg = err instanceof Error ? err.message : '未知錯誤';

    const permissionDenied
      = status === 403
      || msg.includes('PERMISSION_DENIED')
      || msg.includes('unregistered callers')
      || msg.includes('API key not valid');
    if (permissionDenied) {
      return NextResponse.json(
        { error: 'AI 金鑰驗證失敗：伺服器的 GEMINI_API_KEY 無效或未授權此 API，請聯繫管理員檢查設定。' },
        { status: 503 },
      );
    }

    console.error(`[generate-from-url] ${effectiveModel} 呼叫失敗：`, err);
    return NextResponse.json({ error: `AI 命題失敗：${msg}` }, { status: 500 });
  }
}
