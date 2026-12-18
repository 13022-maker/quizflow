'use client';

import { AlertCircle, Download, Loader, Zap } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useState, useTransition } from 'react';

import { type BloomQuestion, createQuizWithBloomQuestions } from '@/actions/bloomActions';
import { BloomMixEditor, bloomMixTotal } from '@/components/quiz/BloomMixEditor';
import { type BloomMix, DEFAULT_BLOOM_MIX } from '@/lib/ai/bloomTagging';
import { DAILY_QUIZ_LIMIT_PRICING_PATH } from '@/libs/quizQuota';

// ---------- 常數 ----------

// 認知層級描述的是思考歷程，不是難易度；難度另外用 1–5 表示
// framework 對應 generate-questions 的 FRAMEWORK_PROMPTS key
const BLOOM_LEVELS = [
  { level: '記憶', framework: 'bloom-remember', label: '記憶 (Remember)', description: '回憶事實和基本概念', keywords: ['定義', '列舉', '復述'] },
  { level: '理解', framework: 'bloom-understand', label: '理解 (Understand)', description: '解釋概念的意義', keywords: ['解釋', '分類', '舉例'] },
  { level: '應用', framework: 'bloom-apply', label: '應用 (Apply)', description: '在新情境中使用知識', keywords: ['應用', '計算', '執行'] },
  { level: '分析', framework: 'bloom-analyze', label: '分析 (Analyze)', description: '分解並比較成分', keywords: ['比較', '對比', '區分'] },
  { level: '評鑑', framework: 'bloom-evaluate', label: '評鑑 (Evaluate)', description: '依判準判斷和決定', keywords: ['評鑑', '批判', '判斷'] },
  { level: '創造', framework: 'bloom-create', label: '創造 (Create)', description: '組合成新想法', keywords: ['設計', '發明', '建構'] },
] as const;

const BLOOM_LABELS: Record<string, string> = Object.fromEntries(BLOOM_LEVELS.map(l => [l.level, l.label]));

const SYSTEM_PROMPT_DISPLAY = `根據 Bloom's Taxonomy（布魯姆分類法）設計題目，確保題目符合認知層級要求。
使用台灣教育術語，支援選擇題與簡答題。

選擇題：四個選項，標明正確選項字母。
簡答題：提供參考答案與評分要點。
每題附解析與學習目標。`;

const QUESTION_TYPE_CARDS = [
  { value: 'multiple_choice', icon: '🔘', label: '選擇題', desc: '四選一' },
  { value: 'short_answer', icon: '✏️', label: '簡答題', desc: '短文作答' },
  { value: 'mixed', icon: '✨', label: '混合', desc: '選擇＋簡答各半' },
];

const DIFFICULTY_BTNS = [
  { value: 'easy', label: '簡單' },
  { value: 'medium', label: '中等' },
  { value: 'hard', label: '困難' },
];

// 認知層級：MIX = 依配比（預設對齊雙向細目表）；空字串 = 不指定，由 AI 依內容出題並逐題判定層級
const BLOOM_FOCUS_MIX = '__mix__';
const BLOOM_FOCUS_BTNS = [
  { value: BLOOM_FOCUS_MIX, label: '依配比' },
  { value: '', label: '自動判定' },
  ...BLOOM_LEVELS.map(l => ({ value: l.framework, label: l.level })),
];

// ---------- 工具函式 ----------

// questionType → generate-questions API 的 types 陣列
function toApiTypes(questionType: string): string[] {
  if (questionType === 'multiple_choice') {
    return ['mc'];
  }
  if (questionType === 'short_answer') {
    return ['short'];
  }
  // mixed → 選擇＋簡答各半（count 是「每種題型」題數，呼叫端用 perTypeCount 換算）
  // 才能讓評鑑／創造層級拿到最適合的簡答題
  return ['mc', 'short'];
}

// 總題數 → generate-questions 的「每種題型題數」（混合時兩種題型平分，奇數無條件進位）
function perTypeCount(questionType: string, total: number): number {
  return questionType === 'mixed' ? Math.ceil(total / 2) : total;
}

// 去掉 "(A) " 前綴
function stripOptionPrefix(opt: string) {
  return opt.replace(/^\([A-Z]\)\s*/, '');
}

// 答案字母 → 選項索引
function answerToIndex(answer: string) {
  const letter = (answer ?? '').trim().toUpperCase();
  const idx = letter.charCodeAt(0) - 65;
  return Number.isNaN(idx) ? 0 : idx;
}

// 把 generate-questions 回傳格式轉成 BloomQuestion
// bloomLevel / learningObjective / difficulty 由 generate-questions（withBloom）逐題驗證後回傳
type RawQuestion = {
  type: string;
  question: string;
  options?: string[];
  answer: string;
  explanation: string;
  bloomLevel?: BloomQuestion['bloom_level'];
  learningObjective?: string;
  difficulty?: number | null;
};
function convertToBloom(q: RawQuestion, idx: number): BloomQuestion {
  const cleanOpts = q.options?.map(stripOptionPrefix);
  const isShort = q.type === 'short' || q.type === 'short_answer';
  return {
    id: idx + 1,
    type: isShort ? 'short_answer' : 'multiple_choice',
    bloom_level: q.bloomLevel ?? null,
    difficulty: q.difficulty ?? null,
    content: q.question,
    options: cleanOpts,
    correct_answer: isShort ? q.answer : answerToIndex(q.answer),
    explanation: q.explanation,
    learning_objective: q.learningObjective ?? '',
    estimated_time_minutes: 2,
  };
}

// ---------- 元件 ----------

type BloomOutput = { metadata?: { topic?: string }; questions: BloomQuestion[] };

export function BloomQuizGenerator() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<'generator' | 'bloom' | 'prompt'>('generator');

  const [contentInput, setContentInput] = useState('');
  const [questionType, setQuestionType] = useState('multiple_choice');
  const [difficulty, setDifficulty] = useState('medium');
  const [bloomFocus, setBloomFocus] = useState(BLOOM_FOCUS_MIX);
  const [bloomMix, setBloomMix] = useState<BloomMix>(DEFAULT_BLOOM_MIX);
  const useMix = bloomFocus === BLOOM_FOCUS_MIX;
  const mixInvalid = useMix && bloomMixTotal(bloomMix) !== 100;
  const [numQuestions, setNumQuestions] = useState(10);

  const [output, setOutput] = useState<BloomOutput | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [genError, setGenError] = useState('');
  const [importError, setImportError] = useState('');

  const handleGenerate = useCallback(async () => {
    if (!contentInput.trim()) {
      setGenError('請先輸入教學內容');
      return;
    }
    setGenError('');
    setImportError('');
    setOutput(null);
    setIsGenerating(true);
    try {
      const res = await fetch('/api/ai/generate-questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: contentInput,
          types: toApiTypes(questionType),
          difficulty,
          framework: useMix ? undefined : bloomFocus || undefined,
          bloomMix: useMix ? bloomMix : undefined,
          count: perTypeCount(questionType, numQuestions),
          withBloom: true,
        }),
      });
      const text = await res.text();
      let data: { title?: string; questions?: RawQuestion[]; error?: string };
      try {
        data = JSON.parse(text);
      } catch {
        setGenError(`伺服器回應非 JSON（前 200 字）：${text.slice(0, 200)}`);
        return;
      }
      if (!res.ok || data.error) {
        setGenError(data.error ?? '生成失敗，請重試');
        return;
      }
      if (!data.questions?.length) {
        setGenError('未收到任何題目，請重試');
        return;
      }

      setOutput({
        metadata: { topic: data.title },
        questions: data.questions.map((q, i) => convertToBloom(q, i)),
      });
    } catch (e) {
      setGenError(e instanceof Error ? e.message : '網路錯誤，請重試');
    } finally {
      setIsGenerating(false);
    }
  }, [contentInput, difficulty, bloomFocus, useMix, bloomMix, numQuestions, questionType]);

  const handleDownload = useCallback(() => {
    if (!output) {
      return;
    }
    const blob = new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bloom-questions.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [output]);

  const handleImport = useCallback(() => {
    if (!output?.questions?.length) {
      return;
    }
    setImportError('');
    const topic = output.metadata?.topic ?? contentInput.slice(0, 50);
    const title = `Bloom 出題 — ${topic}`.slice(0, 100);
    startTransition(async () => {
      const result = await createQuizWithBloomQuestions(title, output.questions);
      if ('error' in result) {
        if (result.error === 'QUOTA_EXCEEDED') {
          router.push(DAILY_QUIZ_LIMIT_PRICING_PATH);
          return;
        }
        setImportError(result.error);
        return;
      }
      router.push(`/dashboard/quizzes/${result.quizId}/edit`);
    });
  }, [output, contentInput, router]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 p-6">
      <div className="mx-auto max-w-3xl">

        {/* Tabs */}
        <div className="mb-6 flex gap-1 rounded-xl bg-white p-1 shadow-sm">
          {([
            { key: 'generator', label: '🎯 題目生成器' },
            { key: 'bloom', label: '📚 Bloom 分類參考' },
            { key: 'prompt', label: '💡 系統 Prompt' },
          ] as const).map(tab => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex-1 rounded-lg py-2.5 text-sm font-semibold transition ${
                activeTab === tab.key ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab: 題目生成器 */}
        {activeTab === 'generator' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <p className="mb-2 text-sm font-semibold text-gray-700">📝 教學內容（貼上 PDF 文字、YouTube 摘要或課程筆記）</p>
              <textarea
                value={contentInput}
                onChange={e => setContentInput(e.target.value)}
                placeholder="例如：介紹光合作用的過程，包括光反應和暗反應..."
                className="h-36 w-full resize-none rounded-xl border border-gray-200 p-3 text-sm placeholder:text-gray-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            {/* 題型選擇 */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <p className="mb-3 text-sm font-semibold text-gray-700">選擇題型</p>
              <div className="grid grid-cols-3 gap-3">
                {QUESTION_TYPE_CARDS.map(card => (
                  <button
                    key={card.value}
                    type="button"
                    onClick={() => setQuestionType(card.value)}
                    className={`flex flex-col items-start gap-0.5 rounded-xl border-2 p-4 text-left transition ${
                      questionType === card.value ? 'border-amber-400 bg-amber-50' : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="mb-1 flex w-full items-center justify-between">
                      <span className="text-xl">{card.icon}</span>
                      <span className={`size-4 rounded-full border-2 ${questionType === card.value ? 'border-amber-500 bg-amber-500' : 'border-gray-300'}`} />
                    </div>
                    <span className="text-sm font-bold text-gray-900">{card.label}</span>
                    <span className="text-xs text-gray-400">{card.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 題數 + 難度 */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <div className="mb-4">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-sm font-semibold text-gray-700">出幾題</p>
                  <span className="rounded-lg bg-amber-100 px-3 py-1 text-sm font-bold text-amber-700">{numQuestions}</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="20"
                  value={numQuestions}
                  onChange={e => setNumQuestions(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer appearance-none rounded-full bg-gray-200 accent-amber-500"
                />
                <div className="mt-1 flex justify-between text-xs text-gray-400">
                  <span>1</span>
                  <span>20</span>
                </div>
              </div>
              <div className="mb-4">
                <p className="mb-2 text-sm font-semibold text-gray-700">認知層級</p>
                <div className="flex flex-wrap gap-2">
                  {BLOOM_FOCUS_BTNS.map(btn => (
                    <button
                      key={btn.value || 'auto'}
                      type="button"
                      onClick={() => setBloomFocus(btn.value)}
                      className={`rounded-xl px-3 py-2 text-sm font-bold transition ${
                        bloomFocus === btn.value ? 'bg-indigo-600 text-white' : 'border border-gray-200 bg-white text-gray-600 hover:border-gray-400'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
                {useMix && (
                  <div className="mt-3">
                    <BloomMixEditor value={bloomMix} onChange={setBloomMix} />
                  </div>
                )}
                <p className="mt-1.5 text-xs text-gray-400">每題的層級由 AI 依實際考的思考歷程判定，與難度無關</p>
              </div>
              <div>
                <p className="mb-2 text-sm font-semibold text-gray-700">難度等級</p>
                <div className="flex gap-2">
                  {DIFFICULTY_BTNS.map(btn => (
                    <button
                      key={btn.value}
                      type="button"
                      onClick={() => setDifficulty(btn.value)}
                      className={`flex-1 rounded-xl py-2.5 text-sm font-bold transition ${
                        difficulty === btn.value ? 'bg-gray-900 text-white' : 'border border-gray-200 bg-white text-gray-600 hover:border-gray-400'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {genError && (
              <div className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-600">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <span className="break-all">{genError}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={isGenerating || !contentInput.trim() || mixInvalid}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gray-900 py-4 text-base font-bold text-white transition hover:bg-gray-800 disabled:opacity-40"
            >
              {isGenerating
                ? (
                    <>
                      <Loader className="size-5 animate-spin" />
                      {' '}
                      生成中...
                    </>
                  )
                : (
                    <>
                      <Zap className="size-5" />
                      {' '}
                      🤖 開始 AI 命題
                    </>
                  )}
            </button>
          </div>
        )}

        {/* Tab: Bloom 分類參考 */}
        {activeTab === 'bloom' && (
          <div className="rounded-2xl bg-white p-6 shadow-sm">
            <h2 className="mb-5 text-xl font-bold text-gray-900">Bloom's Taxonomy — 認知層級分類</h2>
            <div className="space-y-4">
              {BLOOM_LEVELS.map(level => (
                <div key={level.level} className="rounded-xl border-l-4 border-indigo-500 bg-gray-50 py-3 pl-4">
                  <h3 className="mb-1 font-bold text-gray-900">{level.label}</h3>
                  <p className="mb-2 text-sm text-gray-600">{level.description}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {level.keywords.map(kw => <span key={kw} className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs text-indigo-700">{kw}</span>)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab: 系統 Prompt */}
        {activeTab === 'prompt' && (
          <div className="rounded-2xl bg-white p-6 shadow-sm">
            <h2 className="mb-4 text-xl font-bold text-gray-900">系統 Prompt</h2>
            <pre className="max-h-96 overflow-auto rounded-xl bg-gray-900 p-5 text-sm text-gray-100">{SYSTEM_PROMPT_DISPLAY}</pre>
          </div>
        )}

        {/* 生成結果 */}
        {output?.questions?.length
          ? (
              <div className="mt-6 rounded-2xl bg-white p-6 shadow-sm">
                <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-xl font-bold text-gray-900">
                    📊 生成結果（共
                    {output.questions.length}
                    {' '}
                    題）
                  </h2>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleDownload}
                      className="flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50"
                    >
                      <Download className="size-4" />
                      {' '}
                      下載 JSON
                    </button>
                    <button
                      type="button"
                      onClick={handleImport}
                      disabled={isPending}
                      className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {isPending ? <Loader className="size-4 animate-spin" /> : <Zap className="size-4" />}
                      {isPending ? '建立中...' : '建立 QuizFlow 測驗'}
                    </button>
                  </div>
                </div>

                {importError && (
                  <div className="mb-4 flex items-center gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-600">
                    <AlertCircle className="size-4 shrink-0" />
                    {importError}
                  </div>
                )}

                <div className="space-y-4">
                  {output.questions.map((q, idx) => (
                    <div key={q.id ?? idx} className="rounded-xl border border-gray-100 p-5">
                      <div className="mb-3 flex items-start justify-between gap-2">
                        <span className="font-bold text-gray-900">
                          題目
                          {idx + 1}
                        </span>
                        <div className="flex gap-1.5">
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${q.bloom_level ? 'bg-indigo-100 text-indigo-700' : 'bg-gray-100 text-gray-500'}`}>
                            {q.bloom_level ? BLOOM_LABELS[q.bloom_level] : '層級未判定'}
                          </span>
                          {q.difficulty !== null && (
                            <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-semibold text-orange-700">
                              難度
                              {' '}
                              {q.difficulty}
                              /5
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="mb-3 text-sm font-medium text-gray-900">{q.content}</p>
                      {q.learning_objective && (
                        <p className="mb-3 text-xs text-gray-500">
                          🎯 學習目標：
                          {q.learning_objective}
                        </p>
                      )}
                      {q.options && q.options.length > 0 && (
                        <div className="mb-3 space-y-2">
                          {q.options.map((opt, oIdx) => (
                            <div
                              key={oIdx}
                              className={`rounded-lg border p-2.5 text-sm ${
                                oIdx === q.correct_answer ? 'border-green-300 bg-green-50 text-green-800' : 'border-gray-100 bg-gray-50 text-gray-700'
                              }`}
                            >
                              <span className="mr-2 font-semibold">
                                {String.fromCharCode(65 + oIdx)}
                                .
                              </span>
                              {opt}
                              {oIdx === q.correct_answer && <span className="ml-2">✓</span>}
                            </div>
                          ))}
                        </div>
                      )}
                      {q.type === 'short_answer' && (
                        <div className="mb-3 rounded-lg border border-green-200 bg-green-50 p-2.5 text-sm text-green-800">
                          <strong>參考答案：</strong>
                          {String(q.correct_answer)}
                        </div>
                      )}
                      <div className="rounded-lg border-l-4 border-amber-400 bg-amber-50 p-3 text-sm text-amber-800">
                        <strong>解釋：</strong>
                        {q.explanation}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          : null}
      </div>
    </div>
  );
}
