'use client';

/**
 * 適性學習 — 學生作答介面（免登入）
 * 入口：輸入姓名＋學號（localStorage 記住，重整免重填；同學號自動續學）
 * 作答循環：GET next-step（ndjson 串流）→ 依 type 切換畫面 → 回報結果 → 再取 next-step
 *   - item      → 選項題（伺服器判對錯 → 標色＋解析 → 下一題）
 *   - lesson    → 補強課文（串流邊生成邊渲染）＋劃線提問＋「我讀完了」
 *   - stuck     → 卡關畫面（系統已停止派題並通知老師，老師解除後可繼續）
 *   - completed → 完課畫面
 * 側欄顯示各知識點精熟度，每次狀態變更後刷新。
 */
import { marked } from 'marked';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AiHoneypotField, AiKickedNotice } from '@/components/AiHoneypotField';
import type { KnowledgeDiagnosis } from '@/libs/adaptive/engine';
import { leaveWarningLevel, pendingLeaveDelta, shouldTrackLeave } from '@/libs/adaptive/leaveCount';
import type { HintResult, NextStep } from '@/libs/adaptive/tutor';

/** 簡易 HTML escape：image renderer 的 fallback 文字可能含 AI 生成的特殊字元 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * AI 出題／生課文時偶爾會幻覺出不存在的圖片連結（Markdown ![alt](url)語法，
 * 但其實沒有真實圖片素材），瀏覽器載入失敗只會顯示破圖示 + alt 文字，體驗很差
 * （例如「Symbol 21」破圖）。全域覆寫 image renderer，改顯示文字說明，不產生 <img>。
 */
marked.use({
  renderer: {
    image(href, title, text) {
      const label = text || title || href;
      return `<span class="text-muted-foreground">🖼️ ${escapeHtml(label)}</span>`;
    },
  },
});

/** 劃線問答的一則對話（前端顯示用） */
type QaExchange = {
  highlightedText: string;
  question: string;
  answer: string;
};

type Identity = {
  studentKey: string;
  displayName: string;
};

/**
 * Markdown 容器共用樣式（QuizFlow 沒裝 typography plugin，用 arbitrary variants 排版）
 * 程式碼區塊（```c ... ```）會被 marked 解析成 <pre><code>，靠這組樣式依語法分段顯示，
 * 而不是把整段 code fence 當純文字擠成一行。
 */
const MARKDOWN_BODY_CLASS
  = '[&_p]:mb-2 last:[&_p]:mb-0 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 '
  + '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:whitespace-pre [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 '
  + '[&_code]:font-mono [&_code]:text-[0.85em] '
  + '[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground';

/** 課文（lesson）Markdown 容器樣式：在共用樣式外加標題／表格排版 */
const LESSON_BODY_CLASS
  = `text-sm leading-6 ${MARKDOWN_BODY_CLASS} `
  + '[&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-bold '
  + '[&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold '
  + '[&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:px-2 [&_th]:py-1';

/** 題目 prompt Markdown 容器樣式（可能含程式碼區塊，需按 Markdown 語法分段渲染） */
const PROMPT_BODY_CLASS = `text-base leading-6 ${MARKDOWN_BODY_CLASS}`;

/** 判題解析 explanation Markdown 容器樣式（同樣可能含程式碼片段） */
const EXPLANATION_BODY_CLASS = `mt-2 text-sm leading-6 ${MARKDOWN_BODY_CLASS}`;

declare global {
  // eslint-disable-next-line ts/consistent-type-definitions -- 補強全域 Window 型別必須用 interface merging，type 無法達成
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId: string;
          playerVars?: { start?: number; end?: number; autoplay?: number };
          events?: { onReady?: () => void; onError?: () => void };
        }
      ) => unknown;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

/** 影片內嵌播放器狀態：loading→ready 正常，loading→failed 代表逾時或 YT.Player 回報錯誤（例如校網封鎖 youtube.com） */
type VideoLoadStatus = 'loading' | 'ready' | 'failed';
const VIDEO_LOAD_TIMEOUT_MS = 10000;

let youtubeApiPromise: Promise<void> | null = null;

/** 動態載入 YouTube IFrame Player API，全站只載一次（多個補強課文畫面共用同一個 promise） */
function loadYoutubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.resolve();
  }
  if (window.YT?.Player) {
    return Promise.resolve();
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }
  youtubeApiPromise = new Promise((resolve) => {
    window.onYouTubeIframeAPIReady = () => resolve();
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(script);
  });
  return youtubeApiPromise;
}

export function AdaptiveLearnClient({
  code,
  title,
  subjectName,
  preventLeave = false,
}: {
  code: string;
  title: string;
  subjectName: string;
  /** 驗證模式：開啟時偵測切換分頁／離開頁面，次數隨作答送出累計給老師看 */
  preventLeave?: boolean;
}) {
  const t = useTranslations('AdaptiveVerification');
  const storageKey = `adaptive-id-${code}`; // 每個練習記住各自的身分

  // 身分：null = 尚未加入（顯示入口表單）
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [keyInput, setKeyInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [storageChecked, setStorageChecked] = useState(false);

  const [step, setStep] = useState<NextStep | null>(null);
  const [showVideo, setShowVideo] = useState(false); // 補強課文「重看關鍵片段」播放器展開狀態
  const [videoStatus, setVideoStatus] = useState<VideoLoadStatus>('loading');
  const videoContainerRef = useRef<HTMLDivElement>(null);

  // 展開播放器時動態載入 YouTube IFrame Player API 並初始化，seek 到知識點對應片段。
  // 10 秒逾時或 YT.Player 回報 onError（例如校網封鎖 youtube.com）都會轉成 failed，
  // 畫面改顯示「直接到 YouTube 觀看」的降級連結，而不是讓使用者一直對著空白轉圈。
  useEffect(() => {
    if (!showVideo || step?.type !== 'lesson' || !step.lesson.videoRef || !videoContainerRef.current) {
      return;
    }
    setVideoStatus('loading');
    const { videoId, startSec, endSec } = step.lesson.videoRef;
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      if (!cancelled) {
        setVideoStatus('failed');
      }
    }, VIDEO_LOAD_TIMEOUT_MS);
    void loadYoutubeIframeApi().then(() => {
      if (cancelled || !videoContainerRef.current || !window.YT) {
        return;
      }
      // eslint-disable-next-line no-new -- YT.Player 建構後透過內部事件自行掛載播放器，不需要保留參照
      new window.YT.Player(videoContainerRef.current, {
        videoId,
        playerVars: { start: Math.floor(startSec), end: Math.ceil(endSec), autoplay: 1 },
        events: {
          onReady: () => {
            if (!cancelled) {
              window.clearTimeout(timeoutId);
              setVideoStatus('ready');
            }
          },
          onError: () => {
            if (!cancelled) {
              window.clearTimeout(timeoutId);
              setVideoStatus('failed');
            }
          },
        },
      });
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [showVideo, step]);

  const [diagnosis, setDiagnosis] = useState<KnowledgeDiagnosis[]>([]);
  const [loading, setLoading] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState(''); // 課文串流生成中的即時內容
  const [error, setError] = useState<string | null>(null);

  // 作答狀態：提示次數與題目顯示時間（計算 responseTimeSec）
  const [hintsUsed, setHintsUsed] = useState(0);
  const [hint, setHint] = useState<HintResult | null>(null); // 目前這題已看到的提示（伺服器回傳）
  const [hintLoading, setHintLoading] = useState(false);
  const itemShownAt = useRef<number>(Date.now());
  // 防 AI 代答陷阱欄位（見 src/libs/aiSuspicion.ts）；整個作答過程共用一個
  const [honeypot, setHoneypot] = useState('');
  // 陷阱被填寫 → 通知 server 標記並結束作答（之後 /answers 也會拒收）
  const [aiKicked, setAiKicked] = useState(false);

  // 判題回饋：伺服器回傳的對錯與正解（null = 本題尚未作答）
  const [feedback, setFeedback] = useState<{
    selectedIndex: number;
    isCorrect: boolean;
    answerIndex: number;
    explanation?: string;
  } | null>(null);
  const [grading, setGrading] = useState(false); // 判題請求進行中（鎖住選項避免連點）

  // 驗證模式：本次開啟頁面後累計的離開次數，與已回報給伺服器的次數。
  // 送出答案／完成課文時只夾帶差額（delta），伺服器累加，續學不重複計。
  const [leaveCount, setLeaveCount] = useState(0);
  const leaveCountRef = useRef(0);
  const reportedLeaveCountRef = useRef(0);

  // 驗證模式離開偵測：加入後、完課前、未被防 AI 代答結束作答時才啟動（學習模式完全不偵測）
  const trackLeave = shouldTrackLeave({
    preventLeave,
    joined: identity !== null,
    completed: step?.type === 'completed' || aiKicked,
  });
  useEffect(() => {
    if (!trackLeave) {
      return;
    }
    // beforeunload：攔截關閉分頁／重新整理（瀏覽器顯示原生確認框）
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    // visibilitychange：切換分頁、切到其他 App、鎖定螢幕都算離開一次
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        return;
      }
      leaveCountRef.current += 1;
      setLeaveCount(leaveCountRef.current);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [trackLeave]);

  // 劃線問答狀態
  const [exchanges, setExchanges] = useState<QaExchange[]>([]);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);

  // 讀取上次的身分（重整免重填；仍會重新走註冊 API 續學）
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Identity;
        setNameInput(parsed.displayName);
        setKeyInput(parsed.studentKey);
      }
    } catch {
      // localStorage 不可用（隱私模式等）時照常顯示空白表單
    }
    setStorageChecked(true);
  }, [storageKey]);

  /** 刷新側欄診斷 */
  const refreshDiagnosis = useCallback(async (studentKey: string) => {
    const res = await fetch(
      `/api/adaptive/${code}/diagnosis?student=${encodeURIComponent(studentKey)}`,
    );
    if (res.ok) {
      const data = (await res.json()) as { diagnosis: KnowledgeDiagnosis[] };
      setDiagnosis(data.diagnosis);
    }
  }, [code]);

  /**
   * 取得下一步學習活動（ndjson 串流）：
   * 卡關生成課文時 delta 事件逐段送達、邊收邊渲染；派題／完課直接收到 step。
   */
  const fetchNextStep = useCallback(async (studentKey: string) => {
    setLoading('正在準備下一步…');
    setStreamingText('');
    setError(null);
    try {
      const res = await fetch(
        `/api/adaptive/${code}/next-step?student=${encodeURIComponent(studentKey)}`,
      );
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      // 逐行解析 ndjson：緩衝不完整的行，收滿一行才 JSON.parse
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulated = '';

      const handleLine = (line: string) => {
        if (!line.trim()) {
          return;
        }
        const msg = JSON.parse(line) as
          | { type: 'delta'; text: string }
          | { type: 'step'; step: NextStep }
          | { type: 'error'; error: string };
        if (msg.type === 'delta') {
          accumulated += msg.text;
          setStreamingText(accumulated);
          setLoading(null); // 開始串流後改顯示即時課文，不再顯示 loading
        } else if (msg.type === 'step') {
          setStep(msg.step);
          // 重置每題／每篇課文的狀態
          setHintsUsed(0);
          setHint(null);
          setFeedback(null);
          itemShownAt.current = Date.now();
          if (msg.step.type === 'lesson') {
            setExchanges([]);
            setSelectedText(null);
            setQuestion('');
            setShowVideo(false); // 新的一篇課文，收合上一篇可能展開的播放器
          }
        } else {
          throw new Error(msg.error);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? ''; // 最後一段可能是不完整的行，留到下一輪
        for (const line of lines) {
          handleLine(line);
        }
      }
      if (buffer.trim()) {
        handleLine(buffer); // 收尾：處理最後一行
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStreamingText(''); // 串流結束，改由完整的 step 呈現課文
      setLoading(null);
    }
  }, [code]);

  /** 加入練習：註冊（冪等，舊生續學）→ 存身分 → 開始作答 */
  async function join() {
    const displayName = nameInput.trim();
    const studentKey = keyInput.trim();
    if (!displayName || !studentKey || joining) {
      return;
    }
    setJoining(true);
    setError(null);
    try {
      const res = await fetch(`/api/adaptive/${code}/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ studentKey, displayName }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const id: Identity = { studentKey, displayName };
      try {
        localStorage.setItem(storageKey, JSON.stringify(id));
      } catch {
        // 存不進去就算了，只影響重整後要重填
      }
      setIdentity(id);
      await Promise.all([refreshDiagnosis(studentKey), fetchNextStep(studentKey)]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setJoining(false);
    }
  }

  /** 作答：送出所選選項 → 伺服器判對錯 → 顯示回饋（按「下一題」才前進） */
  async function submitAnswer(selectedIndex: number) {
    if (!identity || step?.type !== 'item' || grading || feedback) {
      return;
    }
    const responseTimeSec = Math.max(1, Math.round((Date.now() - itemShownAt.current) / 1000));
    // 驗證模式：夾帶自上次送出後新增的離開次數；先記下本次送出的量，
    // 成功後才標記已回報，請求期間又離開的次數留到下次送出
    const leaveCountDelta = preventLeave
      ? pendingLeaveDelta(leaveCountRef.current, reportedLeaveCountRef.current)
      : 0;
    setGrading(true);
    setError(null);
    try {
      const res = await fetch(`/api/adaptive/${code}/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          studentKey: identity.studentKey,
          itemId: step.dispatch.item.id,
          selectedIndex,
          hintsUsed,
          responseTimeSec,
          leaveCountDelta,
          ...(honeypot ? { honeypot } : {}),
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string; code?: string };
        // 陷阱已觸發過（例如重新整理頁面後）→ 直接顯示結束畫面
        if (data.code === 'AI_SUSPECTED') {
          setAiKicked(true);
          return;
        }
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      reportedLeaveCountRef.current += leaveCountDelta;
      const data = (await res.json()) as {
        isCorrect: boolean;
        answerIndex: number;
        explanation?: string;
      };
      setFeedback({
        selectedIndex,
        isCorrect: data.isCorrect,
        answerIndex: data.answerIndex,
        explanation: data.explanation,
      });
      void refreshDiagnosis(identity.studentKey); // 精熟度即時反映在側欄
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGrading(false);
    }
  }

  /** 看提示：往下開一層（第 1 層觀念提示，之後每層刪去一個錯誤選項） */
  async function requestHint() {
    if (!identity || step?.type !== 'item' || hintLoading || feedback) {
      return;
    }
    setHintLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/adaptive/${code}/hint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ studentKey: identity.studentKey, itemId: step.dispatch.item.id }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as HintResult;
      setHint(data);
      setHintsUsed(data.level);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setHintLoading(false);
    }
  }

  /** 下一題：清除回饋並取下一步（可能派新題，也可能觸發補強課文） */
  async function nextItem() {
    if (!identity) {
      return;
    }
    setFeedback(null);
    await fetchNextStep(identity.studentKey);
  }

  /** 課文區放開滑鼠：抓取選取文字作為劃線段落 */
  function handleLessonMouseUp() {
    const text = window.getSelection()?.toString().trim();
    if (text) {
      setSelectedText(text);
    }
  }

  /** 送出劃線提問（即時回答，可在同篇課文內追問） */
  async function askAnnotation() {
    if (!identity || !selectedText || !question.trim() || asking) {
      return;
    }
    setAsking(true);
    setError(null);
    try {
      const res = await fetch(`/api/adaptive/${code}/annotations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          studentKey: identity.studentKey,
          highlightedText: selectedText,
          question: question.trim(),
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { answer: string };
      setExchanges(prev => [
        ...prev,
        { highlightedText: selectedText, question: question.trim(), answer: data.answer },
      ]);
      setQuestion('');
      setSelectedText(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }

  /** 我讀完了：套用學習轉移 → 恢復派題 */
  async function completeLesson() {
    if (!identity) {
      return;
    }
    // 驗證模式：課文期間離開的次數也隨完成課文一起回報
    const leaveCountDelta = preventLeave
      ? pendingLeaveDelta(leaveCountRef.current, reportedLeaveCountRef.current)
      : 0;
    setLoading('正在記錄你的學習成果…');
    try {
      const res = await fetch(`/api/adaptive/${code}/lesson-complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ studentKey: identity.studentKey, leaveCountDelta }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      reportedLeaveCountRef.current += leaveCountDelta;
      await Promise.all([
        refreshDiagnosis(identity.studentKey),
        fetchNextStep(identity.studentKey),
      ]);
    } catch (e) {
      setError((e as Error).message);
      setLoading(null);
    }
  }

  // ---------- 入口表單（尚未加入） ----------
  if (!identity) {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <h1 className="text-xl font-bold">
          🎯
          {' '}
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {subjectName}
          {' '}
          · 適性練習：系統會依你的程度出題，卡關時 AI 導師會為你補課。
        </p>
        {preventLeave && (
          <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {t('student_notice')}
          </p>
        )}
        <div className="mt-6 flex flex-col gap-3 rounded-lg border p-5">
          <div className="flex flex-col gap-1">
            <label htmlFor="adaptive-name" className="text-sm font-medium">姓名</label>
            <input
              id="adaptive-name"
              value={nameInput}
              onChange={e => setNameInput(e.target.value)}
              maxLength={30}
              placeholder="王小明"
              className="h-10 rounded-md border px-3 text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="adaptive-key" className="text-sm font-medium">學號／座號</label>
            <input
              id="adaptive-key"
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && void join()}
              maxLength={30}
              placeholder="例如：10130"
              className="h-10 rounded-md border px-3 text-sm"
            />
            <p className="text-xs text-muted-foreground">下次輸入相同學號會從上次進度繼續。</p>
          </div>
          {error && (
            <p className="text-sm text-red-600">
              ⚠️
              {' '}
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={() => void join()}
            disabled={!storageChecked || joining || !nameInput.trim() || !keyInput.trim()}
            className="h-10 rounded-lg bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {joining ? '正在載入你的學習進度…' : '開始學習 →'}
          </button>
        </div>
      </div>
    );
  }

  // ---------- 防 AI 代答：陷阱觸發後結束作答 ----------
  if (aiKicked) {
    return <AiKickedNotice />;
  }

  // ---------- 作答主畫面 ----------
  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">
          🎒
          {' '}
          {identity.displayName}
          {' '}
          的學習頁
        </h1>
        <span className="rounded bg-muted px-2 py-0.5 text-xs">{subjectName}</span>
        <span className="text-sm text-muted-foreground">{title}</span>
        {preventLeave && (
          <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
            {t('badge_on')}
          </span>
        )}
      </div>

      {/* 驗證模式離開警告（1–2 次黃色、3 次以上紅色，與一般測驗一致） */}
      {leaveWarningLevel(leaveCount) === 'warning' && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-800">
          {t('student_warning', { count: leaveCount })}
        </div>
      )}
      {leaveWarningLevel(leaveCount) === 'danger' && (
        <div className="mb-4 rounded-xl border border-red-400 bg-red-50 px-5 py-3.5 text-sm font-medium text-red-800">
          {t('student_danger', { count: leaveCount })}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-[1fr_260px]">
        <main className="min-w-0">
          {error && (
            <div className="mb-4 rounded-lg border border-red-300 p-4 text-sm">
              ⚠️
              {' '}
              {error}
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => void fetchNextStep(identity.studentKey)}
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
                >
                  重試
                </button>
              </div>
            </div>
          )}

          {loading && (
            <div className="rounded-lg border p-6 text-sm text-muted-foreground">
              ⏳
              {' '}
              {loading}
            </div>
          )}

          {/* 課文串流生成中：導師邊寫、學生邊看 */}
          {streamingText && (
            <div className="rounded-lg border p-5">
              <span className="rounded bg-muted px-2 py-0.5 text-xs">✍️ 導師正在為你撰寫補強課文…</span>
              <div
                className={`mt-3 ${LESSON_BODY_CLASS}`}
                // 內容來自自家 API（Claude 生成的 Markdown），非使用者輸入
                dangerouslySetInnerHTML={{ __html: String(marked.parse(streamingText)) }}
              />
            </div>
          )}

          {/* 作答畫面 */}
          {!loading && !streamingText && step?.type === 'item' && (
            <div className="rounded-lg border p-5">
              <AiHoneypotField
                value={honeypot}
                onChange={setHoneypot}
                onTriggered={(value) => {
                  setAiKicked(true);
                  if (identity) {
                    void fetch(`/api/adaptive/${code}/ai-flag`, {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ studentKey: identity.studentKey, honeypot: value }),
                    }).catch(() => {});
                  }
                }}
              />
              <div className="flex flex-wrap gap-1.5">
                <span className="rounded bg-muted px-2 py-0.5 text-xs">
                  題目
                  {' '}
                  {step.dispatch.item.id}
                </span>
                <span className="rounded bg-muted px-2 py-0.5 text-xs">
                  難度
                  {' '}
                  {step.dispatch.item.difficulty.toFixed(1)}
                </span>
                {step.dispatch.isRemediation && (
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">🔁 補強</span>
                )}
                {step.dispatch.item.variantOf && (
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">✨ 變化題</span>
                )}
              </div>
              <div
                className={`my-3.5 ${PROMPT_BODY_CLASS}`}
                // 內容來自自家 API（AI 生成的 Markdown 題目，含程式碼區塊），非使用者輸入
                dangerouslySetInnerHTML={{ __html: String(marked.parse(step.dispatch.item.prompt)) }}
              />
              <p className="text-xs text-muted-foreground">
                派題診斷：
                {step.dispatch.reason}
              </p>

              {/* 選項（單選）：點選即送出，伺服器判對錯後鎖定並標色 */}
              <div className="my-3.5 flex flex-col gap-2">
                {step.dispatch.item.options.map((opt, i) => {
                  const eliminated = !feedback && (hint?.eliminatedIndices.includes(i) ?? false);
                  let cls = 'w-full rounded-lg border px-4 py-2.5 text-left text-sm leading-relaxed';
                  if (eliminated) {
                    cls += ' cursor-not-allowed text-muted-foreground line-through opacity-50';
                  } else if (feedback) {
                    if (i === feedback.answerIndex) {
                      cls += ' border-green-500 bg-green-50';
                    } else if (i === feedback.selectedIndex) {
                      cls += ' border-red-500 bg-red-50';
                    }
                  } else {
                    cls += ' hover:border-primary';
                  }
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={cls}
                      disabled={grading || feedback !== null || eliminated}
                      title={eliminated ? '提示已刪去這個選項' : undefined}
                      onClick={() => void submitAnswer(i)}
                    >
                      <span className="mr-2.5 font-bold text-primary">
                        {String.fromCharCode(65 + i)}
                      </span>
                      {opt}
                    </button>
                  );
                })}
              </div>

              {/* 提示內容：第 1 層觀念提示，第 2 層起刪去錯誤選項（上方選項會劃掉） */}
              {!feedback && hint && (
                <div className="mb-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm leading-6">
                  <strong>
                    💡 提示
                    {' '}
                    {hint.level}
                    /
                    {hint.maxLevel}
                  </strong>
                  <p className="mt-1">{hint.text}</p>
                  {hint.eliminatedIndices.length > 0 && (
                    <p className="mt-1 text-xs text-amber-900">
                      已刪去錯誤選項：
                      {hint.eliminatedIndices.map(i => String.fromCharCode(65 + i)).sort().join('、')}
                    </p>
                  )}
                </div>
              )}

              {/* 作答前才能看提示（用了會降低本題的精熟度收益） */}
              {!feedback && (
                <button
                  type="button"
                  onClick={() => void requestHint()}
                  disabled={grading || hintLoading || (hint !== null && hint.level >= hint.maxLevel)}
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
                >
                  {hintLoading
                    ? '💡 準備提示中…'
                    : hint === null
                      ? '💡 看提示'
                      : hint.level >= hint.maxLevel
                        ? '💡 提示已全部打開'
                        : hint.level === 1
                          ? '💡 再給一點提示（刪去一個錯誤選項）'
                          : '💡 再刪去一個錯誤選項'}
                </button>
              )}
              {!feedback && hintsUsed > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  （使用提示會降低本題的精熟度收益）
                </p>
              )}
              {!feedback && step.dispatch.isReview && (
                <p className="mt-2 text-xs text-muted-foreground">
                  🔁 複習題：這題你看過答案，答對不會提高精熟度。
                </p>
              )}

              {/* 判題回饋：對錯、正解、解析，按下一題才前進 */}
              {feedback && (
                <div
                  className={`mt-3.5 rounded-lg border p-4 ${
                    feedback.isCorrect ? 'border-green-500 bg-green-50' : 'border-red-500 bg-red-50'
                  }`}
                >
                  <strong className="text-sm">
                    {feedback.isCorrect
                      ? '✅ 答對了！'
                      : `❌ 答錯了，正確答案是 ${String.fromCharCode(65 + feedback.answerIndex)}`}
                  </strong>
                  {feedback.explanation && (
                    <div
                      className={EXPLANATION_BODY_CLASS}
                      // 內容來自自家 API（AI 生成的 Markdown 解析，可能含程式碼片段），非使用者輸入
                      dangerouslySetInnerHTML={{ __html: String(marked.parse(feedback.explanation)) }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => void nextItem()}
                    className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    下一題 →
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 課文閱讀畫面 */}
          {!loading && !streamingText && step?.type === 'lesson' && (
            <div className="rounded-lg border p-5">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="rounded bg-muted px-2 py-0.5 text-xs">📖 補強課文</span>
                <span className="text-xs text-muted-foreground">
                  看不懂的地方，用滑鼠選取文字即可劃線提問
                </span>
                {step.lesson.videoRef && (
                  <button
                    type="button"
                    onClick={() => setShowVideo(v => !v)}
                    className="rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-600 hover:bg-red-100"
                  >
                    {showVideo ? '收合影片' : '▶️ 重看關鍵片段'}
                  </button>
                )}
              </div>

              {showVideo && step.lesson.videoRef && (
                <div className="relative mb-3 aspect-video w-full max-w-lg bg-muted">
                  <div ref={videoContainerRef} className="size-full" />
                  {videoStatus === 'loading' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted text-sm text-muted-foreground">
                      <span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/40 border-t-muted-foreground" />
                      影片載入中…
                    </div>
                  )}
                  {videoStatus === 'failed' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted px-4 text-center text-sm">
                      <span>⚠️ 無法載入影片（可能是網路限制）</span>
                      <a
                        href={`https://www.youtube.com/watch?v=${step.lesson.videoRef.videoId}&t=${Math.floor(step.lesson.videoRef.startSec)}s`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-primary underline hover:no-underline"
                      >
                        直接到 YouTube 觀看 →
                      </a>
                    </div>
                  )}
                </div>
              )}
              {/* onMouseUp 用來抓「劃線選取」的文字，是文字選取而非點擊互動，
                  沒有對應的鍵盤操作可替代，故停用靜態元素互動規則 */}
              {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
              <div
                className={LESSON_BODY_CLASS}
                onMouseUp={handleLessonMouseUp}
                // 課文內容由 Claude/Gemini 生成，但 YouTube 匯入學科的知識點/題目命名
                // 可能間接受第三方影片字幕內容影響；目前信任邊界維持不變（沒有加額外 sanitize），
                // 如需強化見追蹤事項。
                dangerouslySetInnerHTML={{ __html: String(marked.parse(step.lesson.content)) }}
              />

              <div className="mt-4 text-sm">
                <strong>【思考題】</strong>
                <ul className="mt-1 list-disc pl-5">
                  {step.lesson.thoughtQuestions.map(q => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </div>

              {/* 已完成的問答對話 */}
              {exchanges.map(ex => (
                <div
                  key={`${ex.highlightedText}-${ex.question}`}
                  className="mt-3 rounded-lg bg-muted/60 p-3 text-sm"
                >
                  <div>
                    ✏️
                    {' '}
                    <span className="rounded bg-yellow-100 px-1">
                      「
                      {ex.highlightedText}
                      」
                    </span>
                    {' '}
                    {ex.question}
                  </div>
                  <div className="mt-1.5">
                    💬
                    {' '}
                    {ex.answer}
                  </div>
                </div>
              ))}

              {/* 劃線提問輸入框 */}
              {selectedText && (
                <div className="mt-3 rounded-lg border p-3 text-sm">
                  <div>
                    ✏️ 你劃線了：
                    <span className="rounded bg-yellow-100 px-1">
                      「
                      {selectedText}
                      」
                    </span>
                  </div>
                  <input
                    value={question}
                    onChange={e => setQuestion(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && void askAnnotation()}
                    placeholder="想問什麼？導師會即時回答（可連續追問）"
                    disabled={asking}
                    className="mt-2 h-9 w-full rounded-md border px-3 text-sm"
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => void askAnnotation()}
                      disabled={asking || !question.trim()}
                      className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                      {asking ? '導師思考中…' : '送出提問'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedText(null)}
                      disabled={asking}
                      className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => void completeLesson()}
                className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                ✅ 我讀完了
              </button>
            </div>
          )}

          {/* 卡關畫面：系統已停止派題並通知老師；老師解除後按「重新檢查」繼續 */}
          {!loading && !streamingText && step?.type === 'stuck' && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-6 text-center">
              <h2 className="text-lg font-bold">🙋 先停一下，老師會來幫你</h2>
              <p className="mt-2 text-sm leading-6">
                {step.reason === 'no_progress'
                  ? `你在「${step.knowledgeName}」已經練了很多題，還沒有穩定答對。系統已經通知老師，請舉手或等老師過來一起看看卡在哪裡。`
                  : `「${step.knowledgeName}」的題目你都做過了，但還沒有達到精熟。系統已經通知老師，請舉手或等老師過來協助。`}
              </p>
              <button
                type="button"
                onClick={() => identity && void fetchNextStep(identity.studentKey)}
                className="mt-4 rounded-lg border bg-background px-4 py-2 text-sm font-medium hover:bg-muted"
              >
                老師協助完了，重新檢查
              </button>
            </div>
          )}

          {/* 完課畫面 */}
          {!loading && !streamingText && step?.type === 'completed' && (
            <div className="rounded-lg border p-8 text-center">
              <h2 className="text-lg font-bold">🎓 恭喜！所有知識點皆已精熟</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                課程完成——老師可以在班級儀表板看到你的完整學習軌跡。
              </p>
            </div>
          )}
        </main>

        {/* 側欄：知識點精熟度 */}
        <aside className="h-fit rounded-lg border p-4">
          <strong className="text-sm">學習進度</strong>
          {diagnosis.map(d => (
            <DiagnosisRow key={d.knowledgeId} d={d} />
          ))}
        </aside>
      </div>
    </div>
  );
}

const STATUS_META = {
  mastered: { label: '✅ 已精熟', bar: 'bg-green-500' },
  learning: { label: '📖 學習中', bar: 'bg-blue-500' },
  locked: { label: '🔒 鎖定中', bar: 'bg-gray-400' },
} as const;

/** 側欄單一知識點：狀態＋精熟度進度條＋作答次數 */
function DiagnosisRow({ d }: { d: KnowledgeDiagnosis }) {
  const meta = STATUS_META[d.status];
  return (
    <div className="mt-3 border-t pt-3 text-sm first:border-t-0">
      <div className="flex items-center justify-between">
        <span>{d.name}</span>
        <span className="text-xs">{meta.label}</span>
      </div>
      <div className="my-1.5 h-1.5 overflow-hidden rounded bg-muted">
        <div
          className={`h-full ${meta.bar}`}
          style={{ width: `${Math.round(d.mastery * 100)}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>
          精熟度
          {' '}
          {(d.mastery * 100).toFixed(0)}
          %
        </span>
        <span>
          作答
          {' '}
          {d.attempts}
          {' '}
          次
        </span>
      </div>
    </div>
  );
}
