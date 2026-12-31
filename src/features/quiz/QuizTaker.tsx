'use client';

import type { InferSelectModel } from 'drizzle-orm';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { SubmitResult } from '@/actions/responseActions';
import { checkAttemptCount, submitQuizResponse } from '@/actions/responseActions';
import { AiHoneypotField, AiKickedNotice } from '@/components/AiHoneypotField';
import { QuestionBody } from '@/components/quiz/QuestionBody';
import { Button } from '@/components/ui/button';
import { gradeClozeAnswers, stripClozeMarkers } from '@/lib/cloze';
import { getMultiBlankCount, joinBlankAnswers, numberBlanks } from '@/lib/fillBlank';
import { mergeAnswerKey, shouldRedactAnswers } from '@/libs/quizRedaction';
import type { questionSchema, quizSchema } from '@/models/Schema';

import { ClozeQuestion } from './ClozeQuestion';
import { FillBlankInputs } from './FillBlankInputs';
import { FlashCard } from './FlashCard';

// 只有當測驗包含 ranking 題時才會載入 survey-react-ui，
// 避免一般測驗的學生作答頁被 ~200KB 的依賴拖累
const RankingQuestion = dynamic(
  () => import('./RankingQuestion').then(m => m.RankingQuestion),
  {
    ssr: false,
    loading: () => <p className="text-sm text-muted-foreground">載入排序題…</p>,
  },
);

type Quiz = InferSelectModel<typeof quizSchema>;
type Question = InferSelectModel<typeof questionSchema>;

// 弱點分析結果型別
type WeakPoint = { concept: string; suggestion: string };

// 錯題重做結果型別
type RetryResult = { correct: number; total: number; stillWrong: Question[] };

// 蘇格拉底式提示：每題獨立的 hint 狀態
type SocraticHintState = {
  round: 1 | 2 | 3 | 4; // 4 代表已完成三輪、下次要顯示解析
  hint: string;
  showExplanation: boolean;
  isLoading: boolean;
};

// 補強題型別
type RemedialQuestion = {
  question: string;
  options: string[];
  answer: string;
  explanation: string;
  targetConcept: string;
};

// ── 家教模式：本機批改（與 server-side 邏輯一致） ───────────────
// 簡答題回傳 null（無法自動判對錯，只能顯示參考答案）
function gradeAnswer(question: Question, answer: string | string[] | undefined): boolean | null {
  if (question.type === 'short_answer') {
    return null;
  }
  if (!question.correctAnswers || answer === undefined) {
    return false;
  }
  if (question.type === 'single_choice' || question.type === 'true_false' || question.type === 'listening') {
    return question.correctAnswers.includes(answer as string);
  }
  if (question.type === 'multiple_choice') {
    const given = Array.isArray(answer) ? [...answer].sort() : [];
    const expected = [...question.correctAnswers].sort();
    return JSON.stringify(given) === JSON.stringify(expected);
  }
  if (question.type === 'ranking') {
    const given = Array.isArray(answer) ? answer : [];
    return JSON.stringify(given) === JSON.stringify(question.correctAnswers);
  }
  if (question.type === 'cloze') {
    if (!question.correctAnswers) {
      return false;
    }
    return gradeClozeAnswers(
      question.correctAnswers,
      Array.isArray(answer) ? answer : undefined,
    ).isCorrect;
  }
  return false;
}

// 將 option id 陣列翻成顯示文字（家教模式呈現正解用）
function answerToText(question: Question, ids: string[] | null | undefined): string {
  if (!ids || ids.length === 0) {
    return '—';
  }
  const tfDefaults = [{ id: 'tf-true', text: '正確' }, { id: 'tf-false', text: '錯誤' }];
  const options = question.type === 'true_false' && (!question.options || question.options.length === 0)
    ? tfDefaults
    : (question.options ?? []);
  const sep = question.type === 'ranking' ? ' → ' : '、';
  // 克漏字別名以 || 存同一筆，顯示時換成 / 不要露出語法
  return ids.map(id => (options.find(o => o.id === id)?.text ?? id).replaceAll('||', ' / ')).join(sep);
}

// ── 個別題目元件 ─────────────────────────────────────────────────

type TutorState = {
  checked: boolean; // 是否已點「確認答案」
  correct: boolean | null; // 對錯（短答題 = null）
  onCheck: () => void;
  onReset: () => void;
};

function QuestionItem({
  question,
  index,
  answer,
  onChange,
  tutor,
  onClozeHintUsed,
}: {
  question: Question;
  index: number;
  answer: string | string[] | undefined;
  onChange: (value: string | string[]) => void;
  tutor?: TutorState;
  onClozeHintUsed?: (hintedIndices: number[]) => void;
}) {
  // 是非題若 DB 中沒有 options，自動補上預設選項
  const TRUE_FALSE_DEFAULTS = [
    { id: 'tf-true', text: '正確' },
    { id: 'tf-false', text: '錯誤' },
  ];
  const options = question.type === 'true_false' && (!question.options || question.options.length === 0)
    ? TRUE_FALSE_DEFAULTS
    : (question.options ?? []);

  const handleSingleChange = (optionId: string) => onChange(optionId);

  // 填空題（short_answer 且題幹有 2 個以上 ___）：每格一個輸入框，0 = 維持原本單一 textarea
  const multiBlankCount = getMultiBlankCount(question);

  const handleMultiChange = (optionId: string, checked: boolean) => {
    const current = Array.isArray(answer) ? answer : [];
    onChange(checked ? [...current, optionId] : current.filter(id => id !== optionId));
  };

  return (
    <div className="rounded-2xl border border-white/80 bg-white/90 p-4 shadow-sm backdrop-blur-sm sm:p-6">
      <div className="mb-3 flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-base font-bold text-white shadow-sm">
          {index + 1}
        </span>
        {question.type !== 'cloze' && (
          <QuestionBody
            text={multiBlankCount > 0 ? numberBlanks(question.body) : question.body}
            className="min-w-0 flex-1 text-[20px] font-semibold leading-[1.45] sm:text-2xl sm:leading-relaxed"
          />
        )}
      </div>

      {/* 題目圖片 */}
      {question.imageUrl && (
        <div className="mb-4 flex items-center justify-center overflow-hidden rounded-lg border border-[#e0e0e0] bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={question.imageUrl}
            alt="題目圖片"
            className="max-h-[400px] w-full object-contain"
            onError={(e) => {
              const el = e.target as HTMLImageElement;
              el.style.display = 'none';
              el.parentElement!.innerHTML = '<p class="py-6 text-sm text-muted-foreground">圖片無法載入</p>';
            }}
          />
        </div>
      )}

      {/* 題目圖解 SVG —— 這裡放的是 server 端 renderDiagramSvg 產生、
          已過 escapeSvgText + assertSvgSafe 的字串,禁止改成顯示使用者原始輸入 */}
      {question.diagramSvg && (
        <div
          className="mb-4 flex items-center justify-center overflow-hidden rounded-lg border border-[#e0e0e0] bg-white p-3"
          dangerouslySetInnerHTML={{ __html: question.diagramSvg }}
        />
      )}

      {/* 聽力題音檔播放器 */}
      {question.audioUrl && (
        <div className="mb-4 rounded-lg border bg-muted/30 p-3">
          <p className="mb-2 text-sm font-medium text-muted-foreground">🎧 請先聽完音檔再作答</p>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio controls className="w-full" src={question.audioUrl}>
            你的瀏覽器不支援音訊播放
          </audio>
        </div>
      )}

      {/* 單選題 / 是非題 / 聽力題（聽力題選項邏輯等同單選） */}
      {(question.type === 'single_choice' || question.type === 'true_false' || question.type === 'listening') && (
        <div className="space-y-2">
          {options.map(opt => (
            <label
              key={opt.id}
              className={`flex min-h-[56px] cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-2.5 transition-all ${
                answer === opt.id
                  ? 'border-emerald-400 bg-emerald-50/80 shadow-sm'
                  : 'border-gray-100 bg-gray-50/50 hover:border-gray-200 hover:bg-gray-50'
              }`}
            >
              <input
                type="radio"
                name={`q-${question.id}`}
                value={opt.id}
                checked={answer === opt.id}
                onChange={() => handleSingleChange(opt.id)}
                className="sr-only"
              />
              <span className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 transition-all ${
                answer === opt.id
                  ? 'border-emerald-500 bg-emerald-500'
                  : 'border-gray-300'
              }`}
              >
                {answer === opt.id && (
                  <svg className="size-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                  </svg>
                )}
              </span>
              <span className="min-w-0 break-words text-[19px] leading-snug text-gray-800">
                {opt.text}
              </span>
            </label>
          ))}
        </div>
      )}

      {/* 多選題 */}
      {question.type === 'multiple_choice' && (
        <div className="space-y-2">
          <p className="mb-2 text-base text-gray-500">可選多個答案</p>
          {options.map((opt) => {
            const checked = Array.isArray(answer) && answer.includes(opt.id);
            return (
              <label
                key={opt.id}
                className={`flex min-h-[56px] cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-2.5 transition-all ${
                  checked
                    ? 'border-emerald-400 bg-emerald-50/80 shadow-sm'
                    : 'border-gray-100 bg-gray-50/50 hover:border-gray-200 hover:bg-gray-50'
                }`}
              >
                <input
                  type="checkbox"
                  value={opt.id}
                  checked={checked}
                  onChange={e => handleMultiChange(opt.id, e.target.checked)}
                  className="sr-only"
                />
                <span className={`flex size-6 shrink-0 items-center justify-center rounded border-2 transition-all ${
                  checked ? 'border-emerald-500 bg-emerald-500' : 'border-gray-300'
                }`}
                >
                  {checked && (
                    <svg className="size-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                  )}
                </span>
                <span className="min-w-0 break-words text-[19px] leading-snug text-gray-800">{opt.text}</span>
              </label>
            );
          })}
        </div>
      )}

      {/* 多格填空題：每個空格一個輸入框，編號對應題幹的 ___(1)___ */}
      {multiBlankCount > 0 && (
        <FillBlankInputs
          count={multiBlankCount}
          value={Array.isArray(answer) ? answer : undefined}
          onChange={v => onChange(v)}
        />
      )}

      {/* 簡答題 / 單一空格填空題 */}
      {question.type === 'short_answer' && multiBlankCount === 0 && (
        <textarea
          value={typeof answer === 'string' ? answer : ''}
          onChange={e => onChange(e.target.value)}
          rows={3}
          placeholder="請輸入你的答案..."
          className="min-h-[120px] w-full rounded-xl border-2 border-gray-100 bg-gray-50/50 px-4 py-3.5 text-xl leading-relaxed text-gray-800 placeholder:text-gray-400 focus:border-emerald-400 focus:bg-white focus:outline-none"
        />
      )}

      {/* 排序題 */}
      {question.type === 'ranking' && (
        <div className="pl-2">
          <p className="mb-2 text-base text-muted-foreground">請拖曳選項排出正確順序</p>
          <RankingQuestion
            questionId={question.id}
            options={options}
            value={Array.isArray(answer) ? answer : undefined}
            onChange={v => onChange(v)}
          />
        </div>
      )}

      {/* 克漏字題 */}
      {question.type === 'cloze' && (
        <ClozeQuestion
          body={question.body}
          value={Array.isArray(answer) ? answer : undefined}
          onChange={v => onChange(v)}
          correctAnswers={question.correctAnswers}
          onHintUsed={onClozeHintUsed}
        />
      )}

      {/* 家教模式：確認按鈕 + 即時批改 feedback */}
      {tutor && (
        <div className="mt-4 border-t pt-4">
          {!tutor.checked
            ? (
                <button
                  type="button"
                  onClick={tutor.onCheck}
                  disabled={answer === undefined || (Array.isArray(answer) && answer.length === 0)}
                  className="min-h-[52px] rounded-xl bg-primary px-6 text-lg font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  確認答案
                </button>
              )
            : (
                <div className="space-y-2">
                  {/* 短答題：只顯示參考答案，不判對錯 */}
                  {question.type === 'short_answer'
                    ? (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-base">
                          <p className="font-medium text-amber-800">📝 短答題不自動批改</p>
                          {question.correctAnswers && question.correctAnswers.length > 0 && (
                            <p className="mt-1 text-amber-700">
                              <span className="font-medium">參考答案：</span>
                              {question.correctAnswers.join(' / ')}
                            </p>
                          )}
                        </div>
                      )
                    : tutor.correct
                      ? (
                          <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-base font-medium text-green-700">
                            ✓ 答對了！
                          </div>
                        )
                      : (
                          <div className="space-y-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-base">
                            <p className="font-medium text-red-700">✗ 答錯了</p>
                            <p className="text-foreground/80">
                              <span className="text-muted-foreground">正解：</span>
                              {answerToText(question, question.correctAnswers)}
                            </p>
                          </div>
                        )}
                  <button
                    type="button"
                    onClick={tutor.onReset}
                    className="min-h-[44px] text-base text-muted-foreground hover:text-foreground hover:underline"
                  >
                    再試一次
                  </button>
                </div>
              )}
        </div>
      )}
    </div>
  );
}

// ── 錯題單字卡發音按鈕 ──────────────────────────────────────────
function VocabSpeaker({ text }: { text: string }) {
  const [loading, setLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const handleSpeak = async () => {
    if (loading || !text) {
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: 'zh-tw-female', speed: 'normal' }),
      });
      if (res.ok) {
        const { url } = await res.json();
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.play();
      }
    } catch { /* */ }
    setLoading(false);
  };

  return (
    <button
      type="button"
      onClick={handleSpeak}
      className="flex items-center justify-center rounded-full bg-amber-100 p-2.5 text-amber-600 transition-colors hover:bg-amber-200"
      title="發音"
    >
      {loading
        ? (
            <svg className="size-5 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          )
        : <svg className="size-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19.114 5.636a9 9 0 010 12.728M16.463 8.288a5.25 5.25 0 010 7.424M6.75 8.25l4.72-4.72a.75.75 0 011.28.53v15.88a.75.75 0 01-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 012.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75z" /></svg>}
    </button>
  );
}

// ── 成績畫面（含 AI 弱點分析 + 錯題重做按鈕） ──────────────────

function ResultScreen({
  quizId,
  quizTitle,
  result,
  questions,
  answers,
  showAnswers,
  retryableWrongCount,
  onRetry,
}: {
  quizId: number;
  quizTitle: string;
  result: SubmitResult;
  questions: Question[];
  answers: Record<number, string | string[]>;
  showAnswers: boolean;
  retryableWrongCount: number;
  onRetry: () => void;
}) {
  const percentage = result.totalPoints > 0
    ? Math.round((result.score / result.totalPoints) * 100)
    : 0;

  const hasShortAnswer = questions.some(q => q.type === 'short_answer');

  // 錯題單字卡
  const [vocabLoading, setVocabLoading] = useState(false);
  const [vocabCards, setVocabCards] = useState<Array<{ front: string; back: string; phonetic: string; example: string }> | null>(null);
  const [vocabFlipIndex, setVocabFlipIndex] = useState(0);
  const [vocabFlipped, setVocabFlipped] = useState(false);
  const [vocabSaving, setVocabSaving] = useState(false);
  const [vocabSavedCode, setVocabSavedCode] = useState<string | null>(null);

  const wrongQuestions = result.details
    .filter(d => d.isCorrect === false)
    .map(d => questions.find(q => q.id === d.questionId))
    .filter((q): q is Question => !!q && q.type !== 'cloze');

  const handleBuildVocab = async () => {
    if (wrongQuestions.length === 0) {
      return;
    }
    setVocabLoading(true);
    try {
      const wordsText = wrongQuestions
        .map(q => q.body)
        .join('\n');
      const res = await fetch('/api/ai/generate-flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ words: `從以下錯題中提取關鍵詞彙，每個關鍵概念生成一張卡片：\n${wordsText}` }),
      });
      if (res.ok) {
        const { cards } = await res.json();
        setVocabCards(cards);
        setVocabFlipIndex(0);
        setVocabFlipped(false);
      }
    } catch { /* 靜默 */ }
    setVocabLoading(false);
  };

  const handleSaveVocab = async () => {
    if (!vocabCards || vocabCards.length === 0) {
      return;
    }
    setVocabSaving(true);
    try {
      const res = await fetch('/api/vocab/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quizId,
          title: `${quizTitle} - 錯題複習`,
          cards: vocabCards,
        }),
      });
      if (res.ok) {
        const { accessCode } = await res.json();
        setVocabSavedCode(accessCode);
      }
    } catch { /* */ }
    setVocabSaving(false);
  };

  // ── AI 弱點分析狀態 ───────────────────────────────────────────
  const [weakPoints, setWeakPoints] = useState<WeakPoint[] | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');

  // ── 下載學習報告 ──────────────────────────────────────────────
  const handleDownloadReport = () => {
    const tfDefaults = [{ id: 'tf-true', text: '正確' }, { id: 'tf-false', text: '錯誤' }];

    const questionsHtml = questions.map((q, i) => {
      const detail = result.details.find(d => d.questionId === q.id);
      const opts = q.type === 'true_false' && (!q.options || q.options.length === 0) ? tfDefaults : (q.options ?? []);
      const studentAns = answers[q.id];
      const sep = q.type === 'ranking' ? ' → ' : '、';
      const studentText = Array.isArray(studentAns)
        ? studentAns.map(id => opts.find(o => o.id === id)?.text ?? id).join(sep)
        : opts.find(o => o.id === String(studentAns))?.text ?? studentAns ?? '未作答';
      const correctText = showAnswers && q.correctAnswers
        ? q.correctAnswers.map(id => (opts.find(o => o.id === id)?.text ?? id).replaceAll('||', ' / ')).join(sep)
        : '';
      const icon = detail?.isCorrect ? '✅' : detail?.isCorrect === false ? '❌' : '⏳';
      // eslint-disable-next-line ts/no-use-before-define
      const hint = hints[q.id] ?? '';
      const safeBody = q.type === 'cloze' ? stripClozeMarkers(q.body) : q.body;

      return `<div style="margin-bottom:16px;padding:12px;border:1px solid ${detail?.isCorrect === false ? '#fca5a5' : '#d1d5db'};border-radius:8px;${detail?.isCorrect === false ? 'background:#fef2f2' : ''}">
        <p style="font-weight:600;margin:0">${icon} Q${i + 1}. ${safeBody}</p>
        <p style="margin:4px 0 0;color:#666">你的答案：${studentText}</p>
        ${correctText && detail?.isCorrect === false ? `<p style="margin:4px 0 0;color:#15803d">正確答案：${correctText}</p>` : ''}
        ${hint ? `<div style="margin-top:8px;padding:8px;background:#fef3c7;border-radius:6px;font-size:13px"><b>💡 AI 助教：</b>${hint}</div>` : ''}
      </div>`;
    }).join('');

    const weakHtml = weakPoints && weakPoints.length > 0
      ? `<h2 style="margin-top:24px">需要加強的概念</h2>${weakPoints.map(wp => `<div style="margin-bottom:8px;padding:10px;background:#f0fdf4;border-radius:6px"><b>${wp.concept}</b><br/><span style="color:#666">${wp.suggestion}</span></div>`).join('')}`
      : '';

    const vocabHtml = vocabCards && vocabCards.length > 0
      ? `<h2 style="margin-top:24px">錯題單字卡</h2><table style="width:100%;border-collapse:collapse;font-size:14px">${vocabCards.map(c => `<tr><td style="border:1px solid #ddd;padding:8px;font-weight:600">${c.front}</td><td style="border:1px solid #ddd;padding:8px">${c.back}</td><td style="border:1px solid #ddd;padding:8px;color:#888;font-size:12px">${c.example || ''}</td></tr>`).join('')}</table>`
      : '';

    const dateStr = new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' });

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${quizTitle} - 學習報告</title>
      <style>body{font-family:-apple-system,sans-serif;max-width:700px;margin:0 auto;padding:20px;color:#333}h1{text-align:center;color:#1e40af;font-size:22px}h2{color:#374151;border-bottom:2px solid #e5e7eb;padding-bottom:6px}.score{text-align:center;font-size:48px;font-weight:700;color:${percentage >= 60 ? '#16a34a' : '#dc2626'}}.meta{text-align:center;color:#888;font-size:14px;margin-bottom:8px}.subtitle{text-align:center;color:#555;font-size:16px;margin-bottom:24px;font-weight:600}@media print{body{padding:10px}}</style></head><body>
      <h1>📝 學習報告</h1>
      <p class="subtitle">${quizTitle}</p>
      <p class="meta">${dateStr}</p>
      <div style="text-align:center;margin-bottom:24px">
        <p class="score">${result.score} / ${result.totalPoints}</p>
        <p style="font-size:20px;color:#888">${percentage}%</p>
      </div>
      <h2>逐題對照</h2>
      ${questionsHtml}
      ${weakHtml}
      ${vocabHtml}
      <p style="text-align:center;margin-top:32px;color:#aaa;font-size:12px">由 QuizFlow 生成</p>
      </body></html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (w) {
      w.onload = () => {
        setTimeout(() => {
          w.print();
        }, 500);
      };
    }
  };

  // ── AI 助教提示（每題 ≤57 字解題提示） ──────────────────────
  // 獨立於 showAnswers：即使老師設定不顯示解答，仍顯示概念提示（57 字不洩答）
  const [hints, setHints] = useState<Record<number, string>>({});
  const [hintsLang, setHintsLang] = useState('zh-TW');
  const [hintsLoading, setHintsLoading] = useState(false);

  useEffect(() => {
    setHintsLoading(true);
    fetch(`/api/ai/generate-hints/${quizId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: hintsLang }),
    })
      .then(r => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.hints) {
          setHints(data.hints);
        }
      })
      .catch(() => {})
      .finally(() => setHintsLoading(false));
  }, [quizId, hintsLang]);

  // 有顯示解答且有答錯時，自動呼叫 AI 分析
  useEffect(() => {
    if (!showAnswers) {
      return;
    }

    const wrongQuestions = result.details
      .filter(d => d.isCorrect === false)
      .map((d) => {
        const q = questions.find(qItem => qItem.id === d.questionId);
        if (!q || q.type === 'short_answer' || q.type === 'cloze') {
          return null;
        }

        const tfDefs = [{ id: 'tf-true', text: '正確' }, { id: 'tf-false', text: '錯誤' }];
        const options = q.type === 'true_false' && (!q.options || q.options.length === 0)
          ? tfDefs
          : (q.options ?? []);
        const studentAns = answers[d.questionId];
        // 排序題用 → 串接，其他題型用 、 串接
        const sep = q.type === 'ranking' ? ' → ' : '、';
        const studentText = Array.isArray(studentAns)
          ? studentAns.map(id => options.find(o => o.id === id)?.text ?? id).join(sep)
          : options.find(o => o.id === studentAns)?.text ?? studentAns ?? '（未作答）';

        const correctText = (q.correctAnswers ?? [])
          .map(id => options.find(o => o.id === id)?.text ?? id)
          .join(sep);

        return { question: q.body, correctAnswer: correctText, studentAnswer: String(studentText) };
      })
      .filter(Boolean) as { question: string; correctAnswer: string; studentAnswer: string }[];

    if (wrongQuestions.length === 0) {
      return;
    }

    setAnalysisLoading(true);
    fetch('/api/ai/analyze-weak-points', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wrongQuestions }),
    })
      .then(res => res.json())
      .then((data) => {
        if (data.weakPoints) {
          setWeakPoints(data.weakPoints);
        } else {
          setAnalysisError('分析失敗，請稍後再試');
        }
      })
      .catch(() => setAnalysisError('分析失敗，請稍後再試'))
      .finally(() => setAnalysisLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-6">
      {/* 總分 */}
      <div className="rounded-xl border bg-card p-6 text-center shadow-sm sm:p-8">
        <p className="text-base font-medium text-muted-foreground">作答完成</p>
        <p className="mt-3 text-7xl font-bold tabular-nums tracking-tight">
          {result.score}
          <span className="text-3xl text-muted-foreground">
            /
            {result.totalPoints}
          </span>
        </p>
        <p className="mt-2 text-2xl font-semibold text-muted-foreground">
          {percentage}
          %
        </p>
        {hasShortAnswer && (
          <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-700">
            簡答題需老師批改，最終成績可能有所調整。
          </p>
        )}

        {/* 錯題重做 + 單字卡按鈕 */}
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          {retryableWrongCount > 0 && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[52px] rounded-xl border border-primary px-5 text-base font-medium text-primary hover:bg-primary/10"
            >
              重做錯題（
              {retryableWrongCount}
              {' '}
              題）
            </button>
          )}
          {wrongQuestions.length > 0 && !vocabCards && (
            <button
              type="button"
              onClick={handleBuildVocab}
              disabled={vocabLoading}
              className="min-h-[52px] rounded-xl bg-amber-500 px-5 text-base font-medium text-white hover:bg-amber-600 disabled:opacity-50"
            >
              {vocabLoading ? '生成中…' : '🔤 建立錯題單字卡'}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleDownloadReport()}
            className="min-h-[52px] rounded-xl bg-blue-600 px-5 text-base font-medium text-white hover:bg-blue-700"
          >
            📄 下載學習報告
          </button>
        </div>
      </div>

      {/* 錯題單字卡翻牌練習 */}
      {vocabCards && vocabCards.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-semibold text-amber-800">錯題單字卡</h3>
            <span className="text-xs text-amber-600">
              {vocabFlipIndex + 1}
              {' '}
              /
              {' '}
              {vocabCards.length}
            </span>
          </div>
          <div
            className="cursor-pointer"
            style={{ perspective: '800px' }}
            onClick={() => setVocabFlipped(prev => !prev)}
            role="button"
            tabIndex={0}
            onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && setVocabFlipped(prev => !prev)}
          >
            <div
              className="relative transition-transform duration-500"
              style={{ transformStyle: 'preserve-3d', transform: vocabFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
            >
              <div className="rounded-xl border bg-white p-6 text-center shadow-sm" style={{ backfaceVisibility: 'hidden' }}>
                <p className="text-xl font-bold">{vocabCards[vocabFlipIndex]?.front}</p>
                {vocabCards[vocabFlipIndex]?.phonetic && (
                  <p className="mt-1 text-sm text-gray-400">{vocabCards[vocabFlipIndex]?.phonetic}</p>
                )}
                <p className="mt-2 text-xs text-gray-300">點擊翻牌</p>
              </div>
              <div
                className="absolute inset-0 rounded-xl border bg-white p-6 text-center shadow-sm"
                style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}
              >
                <p className="text-lg font-bold text-green-700">{vocabCards[vocabFlipIndex]?.back}</p>
                {vocabCards[vocabFlipIndex]?.example && (
                  <p className="mt-2 text-sm italic text-gray-500">{vocabCards[vocabFlipIndex]?.example}</p>
                )}
              </div>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={vocabFlipIndex === 0}
              onClick={() => {
                setVocabFlipIndex(prev => prev - 1);
                setVocabFlipped(false);
              }}
              className="rounded px-3 py-1 text-sm text-amber-700 hover:bg-amber-100 disabled:opacity-30"
            >
              ← 上一張
            </button>
            <VocabSpeaker text={vocabCards[vocabFlipIndex]?.front ?? ''} />
            <button
              type="button"
              disabled={vocabFlipIndex === vocabCards.length - 1}
              onClick={() => {
                setVocabFlipIndex(prev => prev + 1);
                setVocabFlipped(false);
              }}
              className="rounded px-3 py-1 text-sm text-amber-700 hover:bg-amber-100 disabled:opacity-30"
            >
              下一張 →
            </button>
          </div>
          {/* 儲存到單字卡集 */}
          {vocabSavedCode
            ? (
                <div className="mt-3 rounded-lg bg-green-50 px-4 py-3 text-center">
                  <p className="text-sm font-medium text-green-700">已儲存！隨時可回來複習</p>
                  <a
                    href={`/vocab/${vocabSavedCode}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-block text-sm text-green-600 underline"
                  >
                    開啟單字卡練習 →
                  </a>
                </div>
              )
            : (
                <button
                  type="button"
                  onClick={handleSaveVocab}
                  disabled={vocabSaving}
                  className="mt-3 w-full rounded-lg border border-amber-300 bg-amber-50 py-2.5 text-sm font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                >
                  {vocabSaving ? '儲存中…' : '💾 儲存到單字卡集'}
                </button>
              )}
        </div>
      )}

      {/* AI 弱點分析區塊（有答錯且有解答時顯示） */}
      {showAnswers && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-6">
          <h3 className="mb-4 font-semibold tracking-tight text-foreground">需要加強的概念</h3>
          {analysisLoading && (
            <p className="text-sm text-muted-foreground">AI 正在分析你的學習弱點…</p>
          )}
          {analysisError && (
            <p className="text-sm text-destructive">{analysisError}</p>
          )}
          {weakPoints !== null && weakPoints.length === 0 && (
            <p className="text-sm text-primary">太棒了！本次沒有答錯的題目。</p>
          )}
          {weakPoints && weakPoints.length > 0 && (
            <ul className="space-y-3">
              {weakPoints.map(wp => (
                <li key={wp.concept} className="rounded-lg bg-card px-4 py-3 text-sm shadow-sm">
                  <p className="font-medium text-foreground">{wp.concept}</p>
                  <p className="mt-0.5 text-muted-foreground">{wp.suggestion}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* AI 補強練習 */}
      {showAnswers && weakPoints && weakPoints.length > 0 && (
        <RemedialPractice weakPoints={weakPoints} responseId={result.responseId} />
      )}

      {/* AI 助教語系選擇 */}
      <div className="flex items-center justify-between rounded-xl border bg-card p-4">
        <div className="flex items-center gap-2">
          <span className="text-lg" aria-hidden>💡</span>
          <span className="text-sm font-medium">AI 助教解析語言</span>
          {hintsLoading && <span className="text-xs text-muted-foreground">載入中…</span>}
        </div>
        <select
          value={hintsLang}
          onChange={e => setHintsLang(e.target.value)}
          className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
        >
          <option value="zh-TW">繁體中文</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
          <option value="ko">한국어</option>
          <option value="vi">Tiếng Việt</option>
          <option value="id">Bahasa Indonesia</option>
        </select>
      </div>

      {/* 逐題對照 + AI 助教提示
          正確答案跟老師 showAnswers 設定走；AI 助教提示獨立於 showAnswers 永遠顯示 */}
      <div className="space-y-3">
        {questions.map((question, index) => {
          const detail = result.details.find(d => d.questionId === question.id);
          const studentAnswer = answers[question.id];
          const tfDefaults = [{ id: 'tf-true', text: '正確' }, { id: 'tf-false', text: '錯誤' }];
          const options = question.type === 'true_false' && (!question.options || question.options.length === 0)
            ? tfDefaults
            : (question.options ?? []);
          const isShort = question.type === 'short_answer';

          // 只有 showAnswers 時才用對錯色，否則中性邊框
          const borderColor = !showAnswers
            ? ''
            : isShort
              ? ''
              : detail?.isCorrect
                ? 'border-green-300 bg-green-50/50'
                : 'border-red-300 bg-red-50/50';

          return (
            <div key={question.id} className={`rounded-xl border p-5 ${borderColor}`}>
              <div className="flex items-start justify-between gap-2">
                <QuestionBody
                  className="min-w-0 flex-1 text-lg font-medium leading-relaxed"
                  prefix={`Q${index + 1}. `}
                  text={question.type === 'cloze'
                    ? stripClozeMarkers(question.body)
                    : getMultiBlankCount(question) > 0 ? numberBlanks(question.body) : question.body}
                />
                <span className="shrink-0 text-xs text-muted-foreground">
                  {detail?.points}
                  {' '}
                  分
                </span>
              </div>

              {/* 學生的答案 + 正解（皆受 showAnswers 控制） */}
              {showAnswers && (
                <>
                  <div className="mt-2 text-base">
                    <span className="text-muted-foreground">你的答案：</span>
                    {isShort && Array.isArray(studentAnswer)
                      ? (joinBlankAnswers(studentAnswer) || <span className="italic text-muted-foreground">未作答</span>)
                      : Array.isArray(studentAnswer)
                        ? studentAnswer
                          .map(id => options.find(o => o.id === id)?.text ?? id)
                          .join(question.type === 'ranking' ? ' → ' : '、')
                        : typeof studentAnswer === 'string'
                          ? (options.find(o => o.id === studentAnswer)?.text ?? studentAnswer) || (
                              <span className="italic text-muted-foreground">未作答</span>
                            )
                          : <span className="italic text-muted-foreground">未作答</span>}
                  </div>

                  {!isShort && detail?.isCorrect === false && question.correctAnswers && (
                    <div className="mt-1 text-base text-green-700">
                      <span className="text-muted-foreground">正確答案：</span>
                      {question.correctAnswers
                        .map(id => options.find(o => o.id === id)?.text ?? id)
                        .join(question.type === 'ranking' ? ' → ' : '、')}
                    </div>
                  )}

                  {/* 克漏字題可能是部分分（答對比例），跟其他二元題型不同，明確標出實得分數 */}
                  {question.type === 'cloze' && detail && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      得分：
                      {detail.awardedPoints}
                      {' / '}
                      {detail.points}
                      {' '}
                      分
                    </p>
                  )}

                  {/* 簡答題：AI 已批改 → 顯示判定、得分與評語；未批改 → 待老師批改 */}
                  {isShort && (
                    detail?.aiReason
                      ? (
                          <div className={`mt-2 rounded-md border px-3 py-2 ${
                            detail.isCorrect === true
                              ? 'border-green-200 bg-green-50'
                              : detail.isCorrect === false
                                ? 'border-red-200 bg-red-50'
                                : 'border-gray-200 bg-gray-50'
                          }`}
                          >
                            <p className="text-xs font-semibold">
                              <span className={
                                detail.isCorrect === true
                                  ? 'text-green-700'
                                  : detail.isCorrect === false
                                    ? 'text-red-700'
                                    : 'text-gray-600'
                              }
                              >
                                {detail.isCorrect === true ? '✓ AI 判定正確' : detail.isCorrect === false ? '✗ AI 判定錯誤' : '⋯ 待老師批改'}
                              </span>
                              <span className="ml-2 text-muted-foreground">
                                {detail.awardedPoints}
                                {' / '}
                                {detail.points}
                                {' '}
                                分
                              </span>
                            </p>
                            <p className="mt-1 text-sm text-foreground">{detail.aiReason}</p>
                          </div>
                        )
                      : (
                          <p className="mt-1 text-xs text-muted-foreground">待老師批改</p>
                        )
                  )}
                </>
              )}

              {/* AI 助教提示（獨立於 showAnswers，永遠顯示解題概念） */}
              {hints[question.id] && (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2">
                  <p className="text-xs font-semibold text-amber-800">💡 AI 助教</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-amber-900">
                    {hints[question.id]}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 錯題重做畫面 ──────────────────────────────────────────────────

function RetryScreen({
  wrongQuestions,
  originalWrongCount,
  onBack,
}: {
  wrongQuestions: Question[];
  originalWrongCount: number;
  onBack: () => void;
}) {
  const [retryAnswers, setRetryAnswers] = useState<Record<number, string | string[]>>({});
  const [retryResult, setRetryResult] = useState<RetryResult | null>(null);
  const [error, setError] = useState('');
  const [currentIndex, setCurrentIndex] = useState(0);
  // 蘇格拉底提示：每題獨立的狀態（key = questionId）
  const [hintStates, setHintStates] = useState<Record<number, SocraticHintState>>({});

  const getHintState = (qid: number): SocraticHintState =>
    hintStates[qid] ?? { round: 1, hint: '', showExplanation: false, isLoading: false };

  // 呼叫蘇格拉底 API 取得下一輪提示；達上限時切到 showExplanation
  const fetchSocraticHint = async (q: Question) => {
    const cur = getHintState(q.id);
    if (cur.isLoading || cur.showExplanation) {
      return;
    }
    setHintStates(prev => ({ ...prev, [q.id]: { ...cur, isLoading: true } }));
    try {
      // 把學生答的 option id 翻成可讀文字，AI 才看得懂
      const studentAnswerText = answerToText(
        q,
        Array.isArray(retryAnswers[q.id])
          ? (retryAnswers[q.id] as string[])
          : retryAnswers[q.id]
            ? [retryAnswers[q.id] as string]
            : [],
      );
      const correctAnswerText = answerToText(q, q.correctAnswers ?? []);

      const res = await fetch('/api/hint/socratic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q.body,
          correctAnswer: correctAnswerText,
          studentAnswer: studentAnswerText,
          roundNumber: cur.round,
        }),
      });
      const data = await res.json();

      if (data.showExplanation) {
        setHintStates(prev => ({
          ...prev,
          [q.id]: { ...cur, showExplanation: true, isLoading: false },
        }));
      } else if (typeof data.hint === 'string' && data.hint.length > 0) {
        setHintStates(prev => ({
          ...prev,
          [q.id]: {
            ...cur,
            hint: data.hint,
            // 不夾上限：下次送 roundNumber=cur.round+1，>3 由 API 回 showExplanation
            round: (cur.round + 1) as 1 | 2 | 3 | 4,
            isLoading: false,
          },
        }));
      } else {
        setHintStates(prev => ({ ...prev, [q.id]: { ...cur, isLoading: false } }));
      }
    } catch (err) {
      console.error('[fetchSocraticHint] 失敗：', err);
      setHintStates(prev => ({ ...prev, [q.id]: { ...cur, isLoading: false } }));
    }
  };

  // 本機判題（與 server-side 一致）
  const isAnswerCorrect = (q: Question, ans: string | string[] | undefined): boolean => {
    if (!q.correctAnswers || !ans) {
      return false;
    }
    if (q.type === 'single_choice' || q.type === 'true_false') {
      return q.correctAnswers.includes(ans as string);
    }
    if (q.type === 'multiple_choice') {
      const given = Array.isArray(ans) ? [...ans].sort() : [];
      const expected = [...q.correctAnswers].sort();
      return JSON.stringify(given) === JSON.stringify(expected);
    }
    if (q.type === 'ranking') {
      const given = Array.isArray(ans) ? ans : [];
      return JSON.stringify(given) === JSON.stringify(q.correctAnswers);
    }
    return false;
  };

  const handleRetrySubmit = () => {
    // 檢查是否全部作答
    const unanswered = wrongQuestions.filter(q => !retryAnswers[q.id]);
    if (unanswered.length > 0) {
      setError(`還有 ${unanswered.length} 題未作答`);
      return;
    }
    setError('');

    // 本機批改（不送 server，不計入正式統計）
    let correct = 0;
    const stillWrong: Question[] = [];
    wrongQuestions.forEach((q) => {
      if (isAnswerCorrect(q, retryAnswers[q.id])) {
        correct++;
      } else {
        stillWrong.push(q);
      }
    });

    setRetryResult({ correct, total: wrongQuestions.length, stillWrong });
  };

  // 顯示重做結果
  if (retryResult) {
    const improved = retryResult.correct;
    return (
      <div className="space-y-6">
        <div className="rounded-xl border bg-card p-8 text-center shadow-sm">
          <p className="text-sm font-medium text-muted-foreground">錯題重做完成！</p>
          <div className="mt-4 flex items-center justify-center gap-4">
            <div className="text-center">
              <p className="text-xs text-muted-foreground">上次</p>
              <p className="text-3xl font-bold text-red-500">0</p>
              <p className="text-xs text-muted-foreground">
                /
                {originalWrongCount}
              </p>
            </div>
            <span className="text-2xl text-muted-foreground">→</span>
            <div className="text-center">
              <p className="text-xs text-muted-foreground">這次</p>
              <p className={`text-3xl font-bold ${improved === retryResult.total ? 'text-green-600' : 'text-amber-600'}`}>
                {improved}
              </p>
              <p className="text-xs text-muted-foreground">
                /
                {retryResult.total}
              </p>
            </div>
          </div>
          {improved === retryResult.total && (
            <p className="mt-4 text-sm font-medium text-green-700">全部答對！進步顯著！</p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">此次重做成績不計入正式統計</p>
        </div>

        {/* 仍答錯的題目：蘇格拉底式 AI 教練提示 */}
        {retryResult.stillWrong.length > 0 && (
          <div className="space-y-4">
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-sm font-medium text-blue-900">AI 教練幫你想想</p>
              <p className="mt-0.5 text-xs text-blue-700">
                還有
                {' '}
                {retryResult.stillWrong.length}
                {' '}
                題沒答對，AI 教練會用反問引導你，最多三輪後顯示解析
              </p>
            </div>

            {retryResult.stillWrong.map((q) => {
              const state = getHintState(q.id);
              const studentAnswerText = answerToText(
                q,
                Array.isArray(retryAnswers[q.id])
                  ? (retryAnswers[q.id] as string[])
                  : retryAnswers[q.id]
                    ? [retryAnswers[q.id] as string]
                    : [],
              );
              const correctAnswerText = answerToText(q, q.correctAnswers ?? []);
              const buttonLabel = state.hint
                ? state.round > 3 ? '看解析' : `再要一個提示（${state.round - 1}/3 已給）`
                : '請 AI 教練給提示';
              return (
                <div key={q.id} className="rounded-xl border bg-white p-5 shadow-sm">
                  <QuestionBody text={q.body} className="text-sm font-medium text-gray-900" />
                  <div className="mt-2 space-y-1 text-xs">
                    <p className="text-red-600">
                      你的答案：
                      {studentAnswerText}
                    </p>
                    <p className="text-green-700">
                      正確答案：
                      {correctAnswerText}
                    </p>
                  </div>

                  {/* 提示載入中 */}
                  {state.isLoading && (
                    <p className="mt-3 text-sm text-muted-foreground">AI 教練思考中...</p>
                  )}

                  {/* 蘇格拉底提示（尚未顯示解析時） */}
                  {state.hint && !state.showExplanation && (
                    <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
                      <span className="font-medium">AI 教練：</span>
                      {' '}
                      {state.hint}
                    </div>
                  )}

                  {/* 三輪後顯示解析（用 aiHint 當解析來源） */}
                  {state.showExplanation && (
                    <div className="mt-3 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                      <span className="font-medium">解析：</span>
                      {' '}
                      {q.aiHint ?? `正確答案是「${correctAnswerText}」，建議回去重新檢視題目關鍵字。`}
                    </div>
                  )}

                  {/* 行動按鈕 */}
                  {!state.showExplanation && (
                    <button
                      type="button"
                      onClick={() => fetchSocraticHint(q)}
                      disabled={state.isLoading}
                      className="mt-3 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                    >
                      {buttonLabel}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={onBack}
          className="w-full rounded-lg border px-4 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          返回成績頁
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 提示 */}
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5">
        <p className="text-sm font-medium text-amber-800">錯題重做模式</p>
        <p className="mt-0.5 text-xs text-amber-700">
          共
          {' '}
          {wrongQuestions.length}
          {' '}
          題 · 此次成績不計入正式統計
        </p>
      </div>

      {/* 題目 */}
      {wrongQuestions.map((question, index) => (
        <div key={question.id} id={`retry-${question.id}`}>
          <QuestionItem
            question={question}
            index={index}
            answer={retryAnswers[question.id]}
            onChange={(value) => {
              setRetryAnswers(prev => ({ ...prev, [question.id]: value }));
              setCurrentIndex(index);
            }}
          />
        </div>
      ))}

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          {error}
        </div>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex-1 rounded-lg border px-4 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          返回
        </button>
        <Button onClick={handleRetrySubmit} className="flex-1">
          送出重做
        </Button>
      </div>

      {/* 浮動導覽按鈕（右側中間） */}
      <div className="fixed right-3 top-1/2 z-50 flex -translate-y-1/2 flex-col gap-3">
        <button
          type="button"
          disabled={currentIndex <= 0}
          onClick={() => {
            const prev = currentIndex - 1;
            if (prev >= 0) {
              setCurrentIndex(prev);
              document.getElementById(`retry-${wrongQuestions[prev]!.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }}
          className="flex size-11 items-center justify-center rounded-full bg-white shadow-xl ring-1 ring-gray-200 transition-all hover:bg-gray-50 disabled:opacity-30"
        >
          <svg className="size-5 text-gray-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
          </svg>
        </button>

        <div className="rounded-full bg-emerald-500 px-1.5 py-1 text-center text-[10px] font-bold text-white shadow-lg">
          {currentIndex + 1}
          /
          {wrongQuestions.length}
        </div>

        <button
          type="button"
          disabled={currentIndex >= wrongQuestions.length - 1}
          onClick={() => {
            const next = currentIndex + 1;
            if (next < wrongQuestions.length) {
              setCurrentIndex(next);
              document.getElementById(`retry-${wrongQuestions[next]!.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }}
          className="flex size-11 items-center justify-center rounded-full bg-emerald-500 shadow-xl transition-all hover:bg-emerald-600 disabled:opacity-30"
        >
          <svg className="size-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// ── Fisher-Yates shuffle ──────────────────────────────────────────
function shuffle<T>(arr: T[]): T[] {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

// ── 主元件 ────────────────────────────────────────────────────────

export function QuizTaker({ quiz, questions }: { quiz: Quiz; questions: Question[] }) {
  // 初始用原始順序，避免 SSR/CSR 隨機結果不一致造成 hydration 錯誤；
  // 真正的隨機排序在 useEffect 掛載後才跑（只發生在 client 端）
  const [displayQuestions, setDisplayQuestions] = useState<Question[]>(questions);

  useEffect(() => {
    const ordered = quiz.shuffleQuestions ? shuffle(questions) : questions;
    const processed = ordered.map((q) => {
      // 排序題：永遠強制打亂選項，否則學生「不拖也對」
      if (q.type === 'ranking' && q.options) {
        return { ...q, options: shuffle(q.options) };
      }
      if (quiz.shuffleOptions && q.options) {
        return { ...q, options: shuffle(q.options) };
      }
      return q;
    });
    setDisplayQuestions(processed);
    // 只在掛載時跑一次（quiz/questions 視為初始固定資料）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [answers, setAnswers] = useState<Record<number, string | string[]>>({});
  // 克漏字題各題用過提示的空格 index（questionId → 已用提示的 blank index 陣列）
  const [clozeHints, setClozeHints] = useState<Record<number, number[]>>({});
  const [flagged, setFlagged] = useState<Set<number>>(new Set());
  const [studentName, setStudentName] = useState('');
  const [studentEmail, setStudentEmail] = useState('');

  // 一畫面一題（精簡版面）：目前題號、題號格展開、交卷未答確認
  const [currentIndex, setCurrentIndex] = useState(0);

  // 本地暫存（防手機重新整理遺失答案）+ 單次作答冪等權杖
  const storageKey = `quizflow:quiz:${quiz.accessCode || quiz.id}`;
  const attemptTokenRef = useRef<string>('');
  const storageHydratedRef = useRef(false);

  useEffect(() => {
    const genToken = () => {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return crypto.randomUUID();
        }
      } catch { /* fallback below */ }
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    };
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as {
          answers?: Record<number, string | string[]>;
          clozeHints?: Record<number, number[]>;
          studentName?: string;
          studentEmail?: string;
          currentIndex?: number;
          attemptToken?: string;
        };
        if (saved && typeof saved === 'object') {
          if (saved.answers && typeof saved.answers === 'object') {
            setAnswers(saved.answers);
          }
          if (saved.clozeHints && typeof saved.clozeHints === 'object') {
            setClozeHints(saved.clozeHints);
          }
          if (typeof saved.studentName === 'string') {
            setStudentName(saved.studentName);
          }
          if (typeof saved.studentEmail === 'string') {
            setStudentEmail(saved.studentEmail);
          }
          if (typeof saved.currentIndex === 'number' && Number.isInteger(saved.currentIndex)) {
            const clamped = Math.max(0, Math.min(saved.currentIndex, Math.max(0, questions.length - 1)));
            setCurrentIndex(clamped);
          }
          if (typeof saved.attemptToken === 'string' && saved.attemptToken.length > 0) {
            attemptTokenRef.current = saved.attemptToken;
          }
        }
      }
    } catch { /* 無痕模式或儲存異常時靜默略過 */ }
    if (!attemptTokenRef.current) {
      attemptTokenRef.current = genToken();
    }
    storageHydratedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  const [showNavGrid, setShowNavGrid] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const questionTopRef = useRef<HTMLDivElement | null>(null);
  const confirmSubmitRef = useRef<HTMLDivElement | null>(null);

  const handleClozeHintUsed = (questionId: number, hintedIndices: number[]) => {
    // 聯集而非覆寫：ClozeQuestion 的 hintedBlanks 是元件內 state，
    // 進出複習模式（FlashCard 會整個 unmount 題目清單）會重置歸零，
    // 如果直接覆寫，先前已經用過的提示紀錄會被沖掉，等於白用提示卻拿了全分
    setClozeHints(prev => ({
      ...prev,
      [questionId]: Array.from(new Set([...(prev[questionId] ?? []), ...hintedIndices])),
    }));
  };

  const toggleFlag = (qId: number) => {
    setFlagged((prev) => {
      const next = new Set(prev);
      if (next.has(qId)) {
        next.delete(qId);
      } else {
        next.add(qId);
      }
      return next;
    });
  };

  const answeredCount = displayQuestions.filter((q) => {
    if (q.type === 'short_answer') {
      return true;
    }
    const ans = answers[q.id];
    if (q.type === 'ranking') {
      return Array.isArray(ans) && ans.length === (q.options?.length ?? 0);
    }
    return !!ans;
  }).length;

  const progressPercent = Math.round((answeredCount / displayQuestions.length) * 100);

  // 未答判定（與送出驗證一致）：short_answer 不算未答（選填、人工批改），
  // ranking 必須拖完所有選項才算作答完成
  const unansweredQuestions = displayQuestions.filter((q) => {
    if (q.type === 'short_answer') {
      return false;
    }
    const ans = answers[q.id];
    if (q.type === 'ranking') {
      const expectedLen = q.options?.length ?? 0;
      return !Array.isArray(ans) || ans.length !== expectedLen;
    }
    return !ans;
  });

  // 切題：更新題號、收合題號格與交卷確認，並捲回題目頂部
  const goToQuestion = (index: number) => {
    setCurrentIndex(Math.min(Math.max(index, 0), displayQuestions.length - 1));
    setShowNavGrid(false);
    setConfirmSubmit(false);
    requestAnimationFrame(() => {
      questionTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  // 考試防作弊：離開頁面次數與警告等級
  // 防禦性預設：quiz.preventLeave 可能在舊資料中不存在
  const preventLeave = quiz.preventLeave ?? false;
  const [leaveCount, setLeaveCount] = useState(0);
  // 警告等級：null（無）/ 'warning'（1-2 次黃色）/ 'danger'（3+ 次紅色）
  const [leaveWarning, setLeaveWarning] = useState<'warning' | 'danger' | null>(null);
  // 用 ref 讀取最新 leaveCount，避免 visibilitychange handler 拿到過期閉包
  const leaveCountRef = useRef(0);

  // 防 AI 代答（見 src/libs/aiSuspicion.ts）：開頁時間 + 隱藏陷阱欄位
  const startedAtRef = useRef(Date.now());
  const [honeypot, setHoneypot] = useState('');
  // 用 ref 讀最新值：陷阱觸發時同一個事件裡就要交卷，state 還來不及更新
  const honeypotRef = useRef('');
  // 陷阱被填寫 → 自動交卷並結束作答
  const [aiKicked, setAiKicked] = useState(false);

  // 快閃卡複習模式
  const [flashCardMode, setFlashCardMode] = useState(false);

  // 家教模式（即時批改、不送 server、不計成績）
  const [tutorMode, setTutorMode] = useState(false);
  const [tutorChecks, setTutorChecks] = useState<Record<number, boolean>>({});

  const [result, setResult] = useState<SubmitResult | null>(null);

  useEffect(() => {
    if (!storageHydratedRef.current || result) {
      return;
    }
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        answers,
        clozeHints,
        studentName,
        studentEmail,
        currentIndex,
        attemptToken: attemptTokenRef.current,
      }));
    } catch { /* 靜默略過 */ }
  }, [storageKey, answers, clozeHints, studentName, studentEmail, currentIndex, result]);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 錯題重做狀態
  const [retryMode, setRetryMode] = useState(false);

  // 可重做的錯題（非簡答題且答錯）
  const retryQuestions = useMemo(() => {
    if (!result) {
      return [];
    }
    return displayQuestions.filter(
      q =>
        q.type !== 'short_answer'
        && q.type !== 'cloze'
        // 錯題重做在 client 端批改，需要正解；老師不顯示解答時拿不到正解，也就不提供重做
        && !!q.correctAnswers
        && result.details.some(d => d.questionId === q.id && d.isCorrect === false),
    );
  }, [result, displayQuestions]);

  // 倒數計時器
  const [timeLeft, setTimeLeft] = useState<number | null>(quiz.timeLimitSeconds ?? null);
  const autoSubmittedRef = useRef(false);

  // ── 考試防作弊：離開頁面偵測 ─────────────────────────────────
  // 只在 preventLeave = true 且尚未送出作答時啟動
  useEffect(() => {
    if (!preventLeave || result) {
      return;
    }

    // beforeunload：攔截關閉分頁 / 重新整理 / 關閉瀏覽器
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '考試進行中，確定要離開？';
      return '考試進行中，確定要離開？';
    };

    // visibilitychange：偵測切換分頁 / 視窗失焦
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        return;
      }
      const next = leaveCountRef.current + 1;
      leaveCountRef.current = next;
      setLeaveCount(next);
      setLeaveWarning(next >= 3 ? 'danger' : 'warning');
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [preventLeave, result]);

  const handleAnswer = (questionId: number, value: string | string[]) => {
    setAnswers(prev => ({ ...prev, [questionId]: value }));
  };

  const handleSubmit = async (skipValidation = false, forceByAiGuard = false) => {
    if (!skipValidation && !forceByAiGuard) {
      if (unansweredQuestions.length > 0) {
        setError(`還有 ${unansweredQuestions.length} 題未作答`);
        return;
      }
    }
    // email 選填，但有填就先在前端擋格式（送出鈕不在 form 裡，瀏覽器原生驗證不會觸發）
    const trimmedEmail = studentEmail.trim();
    const emailInvalid = !!trimmedEmail && !/^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(trimmedEmail);
    if (emailInvalid && !forceByAiGuard) {
      setError('Email 格式不正確，請修正或留空');
      return;
    }
    setError('');
    setIsSubmitting(true);

    try {
      if (quiz.allowedAttempts && trimmedEmail) {
        const attemptCount = await checkAttemptCount(quiz.id, trimmedEmail);
        if (attemptCount >= quiz.allowedAttempts) {
          setError('您已達到作答上限，無法再次提交。');
          setIsSubmitting(false);
          return;
        }
      }

      const stringKeyAnswers: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(answers)) {
        // 多格填空題作答時是 string[]（每格一筆），送出前合併成「(1) 甲；(2) 乙」單一字串，
        // 後端簡答 AI 批改、answer 欄位、老師成績頁都沿用原本 short_answer 的字串格式
        const q = displayQuestions.find(item => String(item.id) === String(key));
        stringKeyAnswers[String(key)] = q?.type === 'short_answer' && Array.isArray(value)
          ? joinBlankAnswers(value)
          : value;
      }
      // 克漏字題提示使用紀錄：用合成 key（questionId__hints）夾帶，
      // 不動 answer 本身的格式，伺服器端 responseActions.ts 會讀這個 key
      for (const [questionId, hintedIndices] of Object.entries(clozeHints)) {
        if (hintedIndices.length > 0) {
          stringKeyAnswers[`${questionId}__hints`] = hintedIndices.map(String);
        }
      }

      const res = await submitQuizResponse({
        quizId: quiz.id,
        studentName: studentName.trim() || undefined,
        // AI 陷阱強制交卷時 email 格式錯就不帶，確保一定送得出去
        studentEmail: (emailInvalid ? undefined : trimmedEmail) || undefined,
        answers: stringKeyAnswers,
        leaveCount: preventLeave ? leaveCountRef.current : undefined,
        durationSec: Math.round((Date.now() - startedAtRef.current) / 1000),
        honeypot: honeypotRef.current || undefined,
        attemptToken: attemptTokenRef.current || undefined,
      });
      // Server Action 改回傳結構化錯誤（不 throw），訊息才不會被 production 遮罩
      if ('error' in res) {
        setError(res.error);
        return;
      }
      // 交卷成功：清除本地暫存
      try {
        window.localStorage.removeItem(storageKey);
      } catch { /* 靜默略過 */ }
      // 交卷後才拿到正解（作答頁可能已在 server 端遮蔽答案），合併回題目給成績／錯題重做畫面使用
      if (res.answerKey) {
        setDisplayQuestions(prev => mergeAnswerKey(prev, res.answerKey!));
      }
      setResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`提交失敗：${msg || '未知錯誤'}，請再試一次`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // 交卷確認卡出現時自動捲入畫面，避免被底部 sticky 導覽列遮住
  // （卡片本身有 scroll-mb 預留導覽列高度，捲到底時按鈕完整可見）
  useEffect(() => {
    if (!confirmSubmit) {
      return;
    }
    const id = requestAnimationFrame(() => {
      confirmSubmitRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    });
    return () => cancelAnimationFrame(id);
  }, [confirmSubmit]);

  // 交卷入口：有未答先跳確認（回去作答／仍要交卷），全部答完直接送出
  const requestSubmit = () => {
    if (unansweredQuestions.length > 0) {
      setShowNavGrid(false);
      setConfirmSubmit(true);
      return;
    }
    void handleSubmit();
  };

  // 倒數計時器
  useEffect(() => {
    if (timeLeft === null || result) {
      return;
    }
    if (timeLeft <= 0) {
      if (!autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
        handleSubmit(true);
      }
      return;
    }
    const id = setTimeout(() => setTimeLeft(t => (t !== null ? t - 1 : null)), 1000);
    return () => clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft, result]);

  // 快閃卡複習模式（考試模式下完全禁用，僅顯示提示頁）
  if (flashCardMode) {
    if (preventLeave) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center">
          <div className="rounded-2xl border border-amber-300 bg-amber-50 px-8 py-10 text-center shadow-sm">
            <div className="text-4xl">📝</div>
            <h2 className="mt-4 text-xl font-bold text-amber-900">目前正式測驗</h2>
            <p className="mt-2 text-sm text-amber-800">考試模式下無法使用複習模式</p>
            <button
              type="button"
              onClick={() => setFlashCardMode(false)}
              className="mt-6 inline-flex items-center rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
            >
              返回作答
            </button>
          </div>
        </div>
      );
    }
    return (
      <FlashCard
        questions={displayQuestions}
        onExit={() => setFlashCardMode(false)}
      />
    );
  }

  // 錯題重做模式
  if (result && retryMode) {
    return (
      <RetryScreen
        wrongQuestions={retryQuestions}
        originalWrongCount={retryQuestions.length}
        onBack={() => setRetryMode(false)}
      />
    );
  }

  // 成績畫面
  // AI 陷阱觸發：已自動交卷（帶 honeypot，成績頁會標記），畫面直接結束
  if (aiKicked) {
    return <AiKickedNotice />;
  }

  if (result) {
    return (
      <ResultScreen
        quizId={quiz.id}
        quizTitle={quiz.title}
        result={result}
        questions={displayQuestions}
        answers={answers}
        showAnswers={quiz.showAnswers}
        retryableWrongCount={retryQuestions.length}
        onRetry={() => setRetryMode(true)}
      />
    );
  }

  // 作答畫面
  const safeIndex = Math.min(currentIndex, displayQuestions.length - 1);
  const currentQuestion = displayQuestions[safeIndex];

  return (
    <div className="space-y-4">
      {/* 考試防作弊：離開頁面警告 banner */}
      {leaveWarning === 'warning' && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-800">
          ⚠️ 偵測到你離開考試頁面，請專心作答
          {leaveCount > 1 && (
            <span className="ml-2 text-xs text-amber-700">
              （已離開
              {' '}
              {leaveCount}
              {' '}
              次）
            </span>
          )}
        </div>
      )}
      {leaveWarning === 'danger' && (
        <div className="rounded-xl border border-red-400 bg-red-50 px-5 py-3.5 text-sm font-medium text-red-800">
          🚨 多次離開頁面已被記錄，老師將會看到此記錄
          <span className="ml-2 text-xs text-red-700">
            （已離開
            {' '}
            {leaveCount}
            {' '}
            次）
          </span>
        </div>
      )}

      {/* 測驗標題 */}
      <div className="rounded-2xl border border-white/80 bg-white/90 p-4 shadow-sm backdrop-blur-sm sm:p-5">
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{quiz.title}</h1>
        {quiz.description && (
          <p className="mt-1.5 text-base text-muted-foreground">{quiz.description}</p>
        )}
        <p className="mt-2 text-base text-muted-foreground">
          共
          {' '}
          {displayQuestions.length}
          {' '}
          題
          ·
          {' '}
          {displayQuestions.reduce((sum, q) => sum + q.points, 0)}
          {' '}
          分
          {quiz.allowedAttempts && (
            <>
              {' '}
              ·
              {' '}
              每人限作答
              {' '}
              {quiz.allowedAttempts}
              {' '}
              次
            </>
          )}
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {/* 複習模式會直接顯示正解：答案被遮蔽（考試模式或老師不顯示解答）時不提供 */}
          {!shouldRedactAnswers(quiz) && (
            <button
              type="button"
              onClick={() => setFlashCardMode(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              🃏 複習模式
            </button>
          )}
          {/*
            家教模式按鈕暫時隱藏（保留 tutor logic 在下方，之後想啟用直接還原此區塊即可）
            <button
              type="button"
              onClick={() => {
                setTutorMode(true);
                setTutorChecks({});
                setError('');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/10"
            >
              🎓 家教模式
            </button>
          */}
        </div>
      </div>

      {/* 家教模式 banner（即時批改、不計成績） */}
      {tutorMode && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-primary">🎓 家教模式</p>
              <p className="mt-1 text-xs text-muted-foreground">
                每題作答後點「確認答案」即時看對錯與正解 · 此模式不計入成績
                {' · '}
                已完成
                {' '}
                {Object.values(tutorChecks).filter(Boolean).length}
                {' '}
                /
                {' '}
                {displayQuestions.length}
                {' '}
                題
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setTutorMode(false);
                setTutorChecks({});
              }}
              className="shrink-0 rounded-lg border px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              結束家教模式
            </button>
          </div>
        </div>
      )}

      {/* 防 AI 代答陷阱（家教模式不送 server，不需要） */}
      {!tutorMode && (
        <AiHoneypotField
          value={honeypot}
          onChange={(v) => {
            honeypotRef.current = v;
            setHoneypot(v);
          }}
          onTriggered={() => {
            setAiKicked(true);
            void handleSubmit(true, true);
          }}
        />
      )}

      {!tutorMode && (
        <div className="rounded-xl border bg-card p-4 sm:p-5">
          <p className="mb-2.5 text-base font-medium">作答者資料（選填）</p>
          {/* 固定顯示標籤（不只靠 placeholder）：打字後 placeholder 消失，學生常把姓名填進 Email 欄 */}
          <div className="flex gap-3 max-sm:flex-col">
            <label className="flex-1">
              <span className="mb-1.5 block text-sm text-muted-foreground">姓名</span>
              <input
                value={studentName}
                onChange={e => setStudentName(e.target.value)}
                placeholder="例：王小明"
                className="h-14 w-full rounded-xl border border-input bg-background px-4 text-lg"
              />
            </label>
            <label className="flex-1">
              <span className="mb-1.5 block text-sm text-muted-foreground">Email</span>
              <input
                type="email"
                value={studentEmail}
                onChange={e => setStudentEmail(e.target.value)}
                placeholder="例：student@example.com"
                className="h-14 w-full rounded-xl border border-input bg-background px-4 text-lg"
              />
            </label>
          </div>
        </div>
      )}

      {/* ── 精簡進度列（sticky）：第 X 題/共 Y 題 + 計時器 + 題號格開關 ── */}
      <div ref={questionTopRef} className="h-0 scroll-mt-2" />
      <div className="sticky top-0 z-10 -mx-4 border-b bg-white/95 px-4 py-2.5 shadow-sm backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-lg font-bold tabular-nums text-gray-800">
            第
            {' '}
            {safeIndex + 1}
            {' '}
            題
            <span className="font-medium text-gray-400">
              {' '}
              / 共
              {' '}
              {displayQuestions.length}
              {' '}
              題
            </span>
          </span>
          {timeLeft !== null && (
            <span className={`shrink-0 rounded-lg px-2.5 py-1 font-mono text-base font-bold tabular-nums ${
              timeLeft <= 60 ? 'animate-pulse bg-red-100 text-red-600' : 'text-gray-500'
            }`}
            >
              {String(Math.floor(timeLeft / 60)).padStart(2, '0')}
              :
              {String(timeLeft % 60).padStart(2, '0')}
            </span>
          )}
          <span className="flex-1" />
          {/* 題號格不常駐顯示，長試卷需要跳題/找未答時展開 */}
          <button
            type="button"
            onClick={() => setShowNavGrid(prev => !prev)}
            aria-expanded={showNavGrid}
            className="min-h-[44px] shrink-0 rounded-xl border border-gray-200 bg-white px-4 text-base font-bold text-gray-700 hover:bg-gray-50"
          >
            題號
            {' '}
            {showNavGrid ? '▲' : '▼'}
          </button>
        </div>
        <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-gray-100">
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-emerald-500 transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {showNavGrid && (
          <div className="mt-3">
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
              {displayQuestions.map((q, idx) => {
                const isAnswered = q.type === 'short_answer' || !!answers[q.id];
                const isFlagged = flagged.has(q.id);
                const isCurrent = idx === safeIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => goToQuestion(idx)}
                    aria-label={`第 ${idx + 1} 題${isAnswered ? '，已作答' : '，未作答'}${isFlagged ? '，已標記複查' : ''}`}
                    className={`relative flex h-11 items-center justify-center rounded-lg text-base font-bold transition-all ${
                      isFlagged
                        ? 'bg-amber-400 text-white'
                        : isAnswered
                          ? 'bg-emerald-500 text-white'
                          : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                    } ${isCurrent ? 'ring-2 ring-emerald-600 ring-offset-2' : ''}`}
                  >
                    {idx + 1}
                    {isFlagged && (
                      <span className="absolute -right-0.5 -top-0.5 text-[9px]">🚩</span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-sm text-gray-400">綠色已答 · 灰色未答 · 黃色標記複查</p>
            {/* 提前交卷入口（不必走到最後一題） */}
            {!tutorMode && (
              <button
                type="button"
                onClick={requestSubmit}
                disabled={isSubmitting}
                className="mt-3 min-h-[52px] w-full rounded-xl bg-emerald-500 text-lg font-bold text-white shadow-sm transition-colors hover:bg-emerald-600 disabled:opacity-50"
              >
                {isSubmitting ? '提交中…' : '交卷'}
              </button>
            )}
          </div>
        )}

        {/* 錯誤訊息 */}
        {error && (
          <div className="mt-2.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
            {error}
          </div>
        )}
      </div>

      {/* 目前題目（一畫面一題） */}
      {currentQuestion && (
        // pb 預留底部 sticky 導覽列高度（約 88px + 間距）：捲到底時
        // 最後一個選項與標記列完整露出在導覽列上方，不被蓋住
        <div key={currentQuestion.id} id={`q-${currentQuestion.id}`} className="pb-[104px]">
          <QuestionItem
            question={currentQuestion}
            index={safeIndex}
            answer={answers[currentQuestion.id]}
            onChange={value => handleAnswer(currentQuestion.id, value)}
            onClozeHintUsed={indices => handleClozeHintUsed(currentQuestion.id, indices)}
            tutor={
              tutorMode
                ? {
                    checked: !!tutorChecks[currentQuestion.id],
                    correct: tutorChecks[currentQuestion.id]
                      ? gradeAnswer(currentQuestion, answers[currentQuestion.id])
                      : null,
                    onCheck: () => setTutorChecks(prev => ({ ...prev, [currentQuestion.id]: true })),
                    onReset: () => setTutorChecks((prev) => {
                      const next = { ...prev };
                      delete next[currentQuestion.id];
                      return next;
                    }),
                  }
                : undefined
            }
          />
          <button
            type="button"
            onClick={() => toggleFlag(currentQuestion.id)}
            className={`mt-2 flex min-h-[44px] items-center gap-1 rounded-lg px-3 text-sm transition-colors ${
              flagged.has(currentQuestion.id)
                ? 'bg-amber-100 text-amber-700'
                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
            }`}
          >
            {flagged.has(currentQuestion.id) ? '🚩 已標記複查' : '🏳️ 標記稍後複查'}
          </button>
        </div>
      )}

      {/* 交卷前未答確認 */}
      {confirmSubmit && unansweredQuestions.length > 0 && (
        <div ref={confirmSubmitRef} className="scroll-mb-[120px] rounded-2xl border-2 border-amber-300 bg-amber-50 p-5">
          <p className="text-lg font-bold text-amber-900">
            還有
            {' '}
            {unansweredQuestions.length}
            {' '}
            題未作答，確定交卷嗎？
          </p>
          <div className="mt-4 flex gap-3">
            <button
              type="button"
              onClick={() => {
                const first = displayQuestions.findIndex(q => q.id === unansweredQuestions[0]!.id);
                goToQuestion(first >= 0 ? first : 0);
              }}
              className="min-h-[56px] flex-1 rounded-xl border-2 border-amber-300 bg-white text-lg font-bold text-amber-800 transition-colors hover:bg-amber-100"
            >
              回去作答
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setConfirmSubmit(false);
                void handleSubmit(true);
              }}
              className="min-h-[56px] flex-1 rounded-xl bg-amber-500 text-lg font-bold text-white transition-colors hover:bg-amber-600 disabled:opacity-50"
            >
              {isSubmitting ? '提交中…' : '仍要交卷'}
            </button>
          </div>
        </div>
      )}

      {/* 底部導覽：上一題 / 下一題（最後一題顯示交卷） */}
      <nav className="sticky bottom-3 z-10 flex gap-3 rounded-2xl border bg-white/95 p-2 shadow-lg backdrop-blur-sm">
        <button
          type="button"
          disabled={safeIndex === 0}
          onClick={() => goToQuestion(safeIndex - 1)}
          className="min-h-[60px] flex-[0_0_28%] rounded-xl border-2 border-gray-200 bg-white text-xl font-bold text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-35"
        >
          上一題
        </button>
        {safeIndex < displayQuestions.length - 1
          ? (
              <button
                type="button"
                onClick={() => goToQuestion(safeIndex + 1)}
                className="min-h-[60px] flex-1 rounded-xl bg-emerald-500 text-[22px] font-bold text-white shadow-sm transition-colors hover:bg-emerald-600"
              >
                下一題
              </button>
            )
          : tutorMode
            ? (
                <button
                  type="button"
                  disabled
                  className="min-h-[60px] flex-1 rounded-xl bg-gray-200 text-[22px] font-bold text-gray-400"
                >
                  最後一題
                </button>
              )
            : (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={requestSubmit}
                  className="min-h-[60px] flex-1 rounded-xl bg-emerald-500 text-[22px] font-bold text-white shadow-sm transition-colors hover:bg-emerald-600 disabled:opacity-50"
                >
                  {isSubmitting ? '提交中…' : '交卷'}
                </button>
              )}
      </nav>

    </div>
  );
}

// ── AI 補強練習元件 ──────────────────────────────────────────
function RemedialPractice({ weakPoints, responseId }: { weakPoints: WeakPoint[]; responseId: number }) {
  const [questions, setQuestions] = useState<RemedialQuestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [submitted, setSubmitted] = useState(false);

  const handleGenerate = async () => {
    setLoading(true);
    setError('');
    setQuestions([]);
    setAnswers({});
    setSubmitted(false);
    try {
      const res = await fetch('/api/ai/generate-remedial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weakPoints, responseId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error);
      }
      setQuestions(data.questions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '補強題生成失敗');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = () => setSubmitted(true);

  const correctCount = questions.filter((q, i) => {
    const studentAns = answers[i];
    if (!studentAns) {
      return false;
    }
    return studentAns === q.answer;
  }).length;

  if (questions.length === 0) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center">
        <p className="mb-2 text-base font-semibold text-amber-900">🎯 AI 補強練習</p>
        <p className="mb-4 text-sm text-amber-700">根據你的弱點，AI 會出幾題簡單的練習幫你打好基礎</p>
        <button
          type="button"
          onClick={handleGenerate}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-600 disabled:opacity-50"
        >
          {loading
            ? (
                <>
                  <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  生成補強題中…
                </>
              )
            : '開始補強練習'}
        </button>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-xl border border-amber-200 bg-amber-50/50 p-6">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold text-amber-900">🎯 AI 補強練習</h3>
        {submitted && (
          <span className={`rounded-full px-3 py-1 text-sm font-bold ${
            correctCount === questions.length ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
          }`}
          >
            {correctCount}
            /
            {questions.length}
            {' '}
            題正確
          </span>
        )}
      </div>

      {questions.map((q, qi) => {
        const studentAns = answers[qi];
        const isCorrect = submitted && studentAns === q.answer;
        const isWrong = submitted && !!studentAns && studentAns !== q.answer;

        return (
          <div
            key={qi}
            className={`rounded-lg border bg-card p-5 ${
              isCorrect ? 'border-green-300' : isWrong ? 'border-red-300' : ''
            }`}
          >
            <p className="mb-1 text-xs text-amber-600">{q.targetConcept}</p>
            <QuestionBody text={q.question} className="mb-3 text-base font-semibold leading-relaxed" />

            <div className="space-y-2">
              {q.options.map((opt) => {
                const letter = opt.match(/^\(([A-D])\)/)?.[1] ?? '';
                const selected = studentAns === letter;
                const correct = submitted && letter === q.answer;
                const wrong = submitted && selected && letter !== q.answer;

                return (
                  <label
                    key={opt}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 text-base transition-colors ${
                      correct ? 'border-green-400 bg-green-50' : wrong ? 'border-red-400 bg-red-50' : selected ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/50'
                    } ${submitted ? 'pointer-events-none' : ''}`}
                  >
                    <input
                      type="radio"
                      name={`remedial-${qi}`}
                      checked={selected}
                      onChange={() => setAnswers(prev => ({ ...prev, [qi]: letter }))}
                      disabled={submitted}
                      className="size-5 accent-primary"
                    />
                    <span>{opt}</span>
                    {correct && <span className="ml-auto text-green-600">✓</span>}
                    {wrong && <span className="ml-auto text-red-500">✗</span>}
                  </label>
                );
              })}
            </div>

            {submitted && (
              <div className="mt-3 rounded-lg bg-blue-50 px-4 py-3 text-sm leading-relaxed text-blue-800">
                <strong>解析：</strong>
                {q.explanation}
              </div>
            )}
          </div>
        );
      })}

      {!submitted
        ? (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={Object.keys(answers).length < questions.length}
              className="w-full rounded-lg bg-amber-500 py-3 text-sm font-bold text-white transition-colors hover:bg-amber-600 disabled:opacity-50"
            >
              {Object.keys(answers).length < questions.length
                ? `還有 ${questions.length - Object.keys(answers).length} 題未作答`
                : '送出補強練習'}
            </button>
          )
        : (
            <div className="text-center">
              <p className="mb-3 text-sm text-muted-foreground">
                {correctCount === questions.length
                  ? '全部答對！你已經掌握這些概念了 🎉'
                  : '繼續加油！可以再練習一次'}
              </p>
              <button
                type="button"
                onClick={handleGenerate}
                className="rounded-lg border border-amber-300 px-5 py-2 text-sm font-medium text-amber-700 hover:bg-amber-100"
              >
                再練一組新題
              </button>
            </div>
          )}
    </div>
  );
}
