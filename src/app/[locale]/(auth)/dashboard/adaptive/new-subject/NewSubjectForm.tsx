'use client';

/**
 * AI 生成學科表單：呼叫 generateAdaptiveSubject（約 1～3 分鐘）。
 * 生成期間鎖住按鈕並顯示提示；成功後顯示摘要並提供「回去建立練習」入口。
 * 教材來源二選一：貼文字（走 server action）或上傳 PDF/圖片（走 API route，
 * 因為 Server Action 預設 body 上限 1MB，檔案上傳需要走 Route Handler）。
 * 檔案模式的 route 回傳 NDJSON 串流（生成期間送心跳），避免 iOS Safari 約 60 秒沒收到資料就斷線
 * 顯示「Load failed」，讀取邏輯見 readSubjectGenerationResponse。
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';

import { generateAdaptiveSubject, generateAdaptiveSubjectFromYoutube } from '@/actions/adaptiveActions';
import { searchYoutubeVideos } from '@/actions/youtubeSearchActions';
import { validateSubjectUploadFiles } from '@/libs/adaptive/subjectFileValidation';
import {
  friendlySubjectUploadError,
  readSubjectGenerationResponse,
} from '@/libs/adaptive/subjectGenerationStream';
import type { SimilarSubjectCandidate } from '@/libs/adaptive/subjectPicker';
import { buildCreatePracticeHref, findSimilarSubjects, subjectCategory } from '@/libs/adaptive/subjectPicker';
import { extractYouTubeId, validateYoutubeImportUrls } from '@/libs/youtube';
import { EDUCATION_CATEGORY_ID, type RankedCandidate } from '@/libs/youtubeSearch';

type Result = {
  id: number;
  name: string;
  knowledgeCount: number;
  itemCount: number;
};

type Mode = 'text' | 'file' | 'youtube';

// Vercel Serverless request body 上限 ~4.5MB，超過就要在前端裁切（比照 FileQuizGenerator.tsx）
const MAX_UPLOAD_SIZE = 4.5 * 1024 * 1024;

function getExt(fileName: string): string {
  return fileName.split('.').pop()?.toLowerCase() ?? '';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function NewSubjectForm({
  youtubeSearchEnabled,
  existingSubjects,
}: {
  youtubeSearchEnabled: boolean;
  /** 已有學科（可用＋草稿/封存），輸入主題時即時查重提示，避免重複生成 */
  existingSubjects: SimilarSubjectCandidate[];
}) {
  const router = useRouter();
  const [topic, setTopic] = useState('');
  const [material, setMaterial] = useState('');
  const [mode, setMode] = useState<Mode>('text');
  const [files, setFiles] = useState<File[]>([]);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // PDF 頁數範圍選擇器（只有上傳單一 PDF 時才會用到）
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [startPage, setStartPage] = useState(1);
  const [endPage, setEndPage] = useState(1);
  const [pageLoading, setPageLoading] = useState(false);

  // YouTube 匯入模式：一行一支影片網址
  const [youtubeUrlsText, setYoutubeUrlsText] = useState('');

  // YouTube 搜尋教學影片
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<RankedCandidate[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);

  // 生成前查重：主題打到 2 字以上就即時比對已有學科，只提示、不阻擋生成
  const similarSubjects = useMemo(
    () => (generating ? [] : findSimilarSubjects(topic, existingSubjects)),
    [topic, existingSubjects, generating],
  );

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
  }

  async function handleSearch() {
    if (!searchQuery.trim() || searching) {
      return;
    }
    setSearching(true);
    setSearchError(null);
    setSearchResults([]);
    try {
      const res = await searchYoutubeVideos({ query: searchQuery.trim() });
      if ('error' in res) {
        setSearchError(res.error);
      } else {
        setSearchResults(res.results);
      }
    } catch {
      // server action 可能在自己的 try/catch 之前就 throw（例如登入過期、Zod 驗證失敗），
      // 這裡一律接住避免 searching 卡在 true 導致按鈕永久顯示「搜尋中…」
      setSearchError('搜尋發生錯誤，請稍後再試');
    } finally {
      setSearching(false);
    }
  }

  /**
   * 把搜尋結果的影片加進網址欄：重複網址自己擋，支數上限重用既有 validateYoutubeImportUrls，
   *  不在這裡另外寫死「5」這個數字，避免以後上限調整時兩處要一起改卻忘記一處
   */
  function addVideoUrl(videoId: string) {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const urls = youtubeUrlsText.split('\n').map(u => u.trim()).filter(Boolean);
    const alreadyAdded = urls.some(existing => extractYouTubeId(existing) === videoId);
    if (alreadyAdded) {
      setSearchError('這支影片已經加入過了');
      return;
    }
    const nextUrls = [...urls, url];
    const check = validateYoutubeImportUrls(nextUrls);
    if (!check.ok) {
      setSearchError(check.error);
      return;
    }
    setYoutubeUrlsText(nextUrls.join('\n'));
    setSearchError(null);
  }

  function formatDuration(sec: number): string {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  async function handleFiles(fileList: File[]) {
    if (fileList.length === 0) {
      return;
    }
    setResult(null);
    setError(null);
    setPdfPageCount(null);

    // 前端先擋一次，跟 route 端共用同一份規則（Task 4），減少無效上傳來回
    const validation = validateSubjectUploadFiles(fileList.map(f => f.name));
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setFiles(fileList);

    const first = fileList[0]!;
    const firstIsPdf = getExt(first.name) === 'pdf';
    if (first.size > MAX_UPLOAD_SIZE) {
      const sizeMB = (first.size / 1024 / 1024).toFixed(1);
      setError(`檔案較大（${sizeMB}MB），請選擇較少頁數，系統會自動裁切後上傳`);
    }

    if (!firstIsPdf) {
      return;
    }

    setPageLoading(true);
    try {
      // 用 minified 進入點：非壓縮 pdf.mjs 會被 Sentry wrapping loader 包壞
      const pdfjsLib = await import('pdfjs-dist/build/pdf.min.mjs');
      pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      const arrayBuffer = await first.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
      const total = pdf.numPages;
      setPdfPageCount(total);
      setStartPage(1);
      setEndPage(Math.min(10, total));
    } catch {
      setPdfPageCount(null);
      setError('無法自動讀取這份 PDF 的頁數，若頁數超過 20 頁，生成可能會被拒絕。建議重新整理頁面再試一次，或改上傳較短的檔案。');
    } finally {
      setPageLoading(false);
    }
  }

  async function submit() {
    if (!topic.trim() || generating) {
      return;
    }
    if (mode === 'file' && files.length === 0) {
      return;
    }
    if (mode === 'youtube') {
      const urls = youtubeUrlsText.split('\n').map(u => u.trim()).filter(Boolean);
      const check = validateYoutubeImportUrls(urls);
      if (!check.ok) {
        setError(check.error);
        return;
      }
    }

    setGenerating(true);
    setError(null);
    setResult(null);

    try {
      if (mode === 'text') {
        const res = await generateAdaptiveSubject({
          topic: topic.trim(),
          material: material.trim() || undefined,
        });
        if ('error' in res) {
          setError(res.error);
          return;
        }
        setResult(res);
        router.refresh(); // 讓清單頁的學科下拉即時更新
        return;
      }

      if (mode === 'youtube') {
        const urls = youtubeUrlsText.split('\n').map(u => u.trim()).filter(Boolean);
        const res = await generateAdaptiveSubjectFromYoutube({ topic: topic.trim(), videoUrls: urls });
        if ('error' in res) {
          setError(res.error);
          return;
        }
        setResult(res);
        router.refresh();
        return;
      }

      const fd = new FormData();
      fd.append('topic', topic.trim());

      const first = files[0]!;
      const isPdf = getExt(first.name) === 'pdf';

      // 大 PDF 且已讀到頁數：前端先裁切成小 PDF 再上傳（繞過 Vercel 4.5MB body 限制）
      if (isPdf && pdfPageCount !== null && first.size > MAX_UPLOAD_SIZE) {
        const { PDFDocument } = await import('pdf-lib');
        const srcBytes = await first.arrayBuffer();
        const srcDoc = await PDFDocument.load(srcBytes);
        const newDoc = await PDFDocument.create();
        const safeStart = Math.max(1, startPage);
        const safeEnd = Math.min(endPage, pdfPageCount);
        const indices = Array.from(
          { length: safeEnd - safeStart + 1 },
          (_, i) => safeStart - 1 + i,
        );
        const copiedPages = await newDoc.copyPages(srcDoc, indices);
        copiedPages.forEach(page => newDoc.addPage(page));
        const trimmedBytes = await newDoc.save();
        const trimmedFile = new File([trimmedBytes as BlobPart], first.name, { type: 'application/pdf' });
        fd.append('file', trimmedFile);
      } else {
        for (const f of files) {
          fd.append('file', f);
        }
        if (isPdf && pdfPageCount !== null) {
          fd.append('startPage', String(startPage));
          fd.append('endPage', String(endPage));
        }
      }

      const apiRes = await fetch('/api/ai/generate-subject-from-file', { method: 'POST', body: fd });
      const data = await readSubjectGenerationResponse<Result>(apiRes);
      setResult(data);
      router.refresh();
    } catch (e) {
      // fetch 本身失敗（iOS Safari「Load failed」等 TypeError）轉成繁中說明，不顯示原始英文訊息
      setError(friendlySubjectUploadError(e));
    } finally {
      setGenerating(false);
    }
  }

  // 生成成功：顯示摘要
  if (result) {
    return (
      <div className="rounded-lg border p-6">
        <h2 className="text-lg font-semibold">✅ 學科已生成</h2>
        <p className="mt-2 text-sm">
          <strong>{result.name}</strong>
          {' '}
          — 共
          {' '}
          {result.knowledgeCount}
          {' '}
          個知識點、
          {result.itemCount}
          {' '}
          道題目。
        </p>
        {mode === 'youtube' && (
          <p className="mt-2 text-sm text-amber-600">
            ⚠️ 這是草稿，請到「學科管理」頁審核發佈後才能建立適性練習。
          </p>
        )}
        <div className="mt-4 flex gap-2">
          {mode === 'youtube'
            ? (
                // YouTube 模式的學科一律是草稿，「建立適性練習」下拉選單看不到它
                // （見 listAvailableSubjects 的 status='published' 過濾），
                // 導去建練習頁只會讓老師找不到、誤以為壞掉，改導去學科管理頁審核發佈
                <Link
                  href="/dashboard/adaptive/subjects"
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  前往學科管理審核發佈 →
                </Link>
              )
            : (
                <Link
                  // 自建學科 id 前綴 db:（見 libs/adaptive/service 的 DB_SUBJECT_PREFIX），預選剛生成的學科
                  href={buildCreatePracticeHref(`db:${result.id}`)}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  用它建立練習 →
                </Link>
              )}
          <button
            type="button"
            onClick={() => {
              setResult(null);
              setTopic('');
              setMaterial('');
              setFiles([]);
              setPdfPageCount(null);
            }}
            className="rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            再生成一個
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border p-6">
      <div className="flex flex-col gap-1">
        <label htmlFor="subject-topic" className="text-sm font-medium">單元主題</label>
        <input
          id="subject-topic"
          value={topic}
          onChange={e => setTopic(e.target.value)}
          maxLength={100}
          disabled={generating}
          placeholder="例如：二次函數、Python 字典、細胞分裂"
          className="h-10 rounded-md border px-3 text-sm"
        />
      </div>

      {similarSubjects.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3" role="status">
          <p className="text-sm font-medium text-amber-900">
            💡 已有相似學科，可直接使用，不用重新生成
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {similarSubjects.map(({ subject: s, reason }) => {
              const usable = !s.archived && s.status !== 'draft';
              return (
                <li
                  key={s.id}
                  className="flex flex-col gap-2 rounded-lg border bg-background p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      <span className="min-w-0 break-words">{s.name}</span>
                      {s.status === 'draft' && !s.archived && (
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">📝 草稿</span>
                      )}
                      {s.archived && (
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">已封存</span>
                      )}
                    </p>
                    <p className="mt-0.5 break-words text-xs text-muted-foreground">
                      {reason}
                      {' · '}
                      {s.itemCount}
                      {' 題 · '}
                      {s.knowledgePointCount}
                      {' 個知識點 · '}
                      {s.sourceTopic && s.sourceTopic !== s.name
                        ? `來源主題：${s.sourceTopic}`
                        : subjectCategory(s)}
                    </p>
                  </div>
                  {usable
                    ? (
                        <Link
                          href={buildCreatePracticeHref(s.id)}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                        >
                          用這個建立練習
                        </Link>
                      )
                    : (
                        <Link
                          href="/dashboard/adaptive/subjects"
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border px-3 text-sm font-medium hover:bg-muted"
                        >
                          到學科管理處理
                        </Link>
                      )}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-amber-800">
            如果你想要的是新版內容，仍可繼續往下生成。
          </p>
        </div>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => switchMode('text')}
          disabled={generating}
          className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${mode === 'text' ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 text-gray-500'}`}
        >
          貼文字
        </button>
        <button
          type="button"
          onClick={() => switchMode('file')}
          disabled={generating}
          className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${mode === 'file' ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 text-gray-500'}`}
        >
          上傳檔案
        </button>
        <button
          type="button"
          onClick={() => switchMode('youtube')}
          disabled={generating}
          className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${mode === 'youtube' ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 text-gray-500'}`}
        >
          從 YouTube 匯入
        </button>
      </div>

      {mode === 'text' && (
        <div className="flex flex-col gap-1">
          <label htmlFor="subject-material" className="text-sm font-medium">
            教材內容（選填）
          </label>
          <textarea
            id="subject-material"
            value={material}
            onChange={e => setMaterial(e.target.value)}
            maxLength={20000}
            disabled={generating}
            rows={6}
            placeholder="貼上課本段落或講義文字，AI 會依此劃分知識點與出題範圍（不填則依主題自由發揮）。"
            className="rounded-md border px-3 py-2 text-sm"
          />
        </div>
      )}

      {mode === 'youtube' && (
        <div className="flex flex-col gap-3">
          {youtubeSearchEnabled && (
            <div className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
              <label htmlFor="subject-youtube-search" className="text-sm font-medium">
                🔍 搜尋教學影片
              </label>
              <div className="flex gap-2">
                <input
                  id="subject-youtube-search"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && !e.nativeEvent.isComposing && void handleSearch()}
                  disabled={searching || generating}
                  maxLength={100}
                  placeholder="例如：光合作用"
                  className="h-9 flex-1 rounded-md border px-3 text-sm"
                />
                <button
                  type="button"
                  onClick={() => void handleSearch()}
                  disabled={searching || generating || !searchQuery.trim()}
                  className="h-9 rounded-lg border px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
                >
                  {searching ? '搜尋中…' : '搜尋'}
                </button>
              </div>
              {searchError && (
                <p className="text-xs text-red-600">
                  ⚠️
                  {' '}
                  {searchError}
                </p>
              )}
              {searchResults.length > 0 && (
                <div className="flex flex-col gap-2">
                  {searchResults.map(v => (
                    <div key={v.videoId} className="flex items-center gap-2 rounded-lg border p-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={v.thumbnailUrl} alt="" className="h-12 w-20 rounded object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{v.title}</p>
                        <p className="truncate text-xs text-gray-400">
                          {v.channelTitle}
                          {' · '}
                          {formatDuration(v.durationSec)}
                          {' · '}
                          {v.captionKind === 'manual' ? '✅ 手動字幕' : '🤖 自動字幕'}
                          {v.categoryId === EDUCATION_CATEGORY_ID && ' · 🎓 教育'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => addVideoUrl(v.videoId)}
                        disabled={generating}
                        className="shrink-0 rounded-lg border px-2 py-1 text-xs font-medium hover:bg-muted"
                      >
                        加入
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor="subject-youtube-urls" className="text-sm font-medium">
              YouTube 影片網址（一行一支，最多 5 支）
            </label>
            <textarea
              id="subject-youtube-urls"
              value={youtubeUrlsText}
              onChange={e => setYoutubeUrlsText(e.target.value)}
              disabled={generating}
              rows={5}
              placeholder={'https://www.youtube.com/watch?v=xxxxxxxxxxx\nhttps://youtu.be/yyyyyyyyyyy'}
              className="rounded-md border px-3 py-2 font-mono text-sm"
            />
            <p className="text-xs text-gray-400">
              不支援播放清單網址，請貼單支影片的網址。AI 會用影片字幕內容設計知識點與題目，
              並可讓學生卡關時「重看關鍵片段」。
            </p>
          </div>
        </div>
      )}

      {mode === 'file' && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">教材檔案</span>
          {files.length === 0
            ? (
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
                <div
                  className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${dragOver ? 'border-primary bg-primary/5' : 'border-gray-200 hover:border-primary/60'}`}
                  onClick={() => inputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    void handleFiles(Array.from(e.dataTransfer.files));
                  }}
                >
                  <input
                    ref={inputRef}
                    type="file"
                    multiple
                    className="hidden"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.gif"
                    disabled={generating}
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleFiles(Array.from(e.target.files));
                      }
                    }}
                  />
                  <div className="mb-2 text-3xl">📂</div>
                  <p className="text-sm font-medium text-gray-700">點擊或拖曳上傳 PDF 或圖片</p>
                  <p className="mt-1 text-xs text-gray-400">單一 PDF，或多張圖片</p>
                </div>
              )
            : (
                <div className="space-y-2">
                  {files.map(f => (
                    <div key={f.name} className="flex items-center gap-3 rounded-lg border p-2.5">
                      <span className="text-xl">{getExt(f.name) === 'pdf' ? '📕' : '🖼'}</span>
                      <span className="min-w-0 flex-1 truncate text-sm">{f.name}</span>
                      <span className="font-mono text-xs text-gray-500">{formatSize(f.size)}</span>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setFiles([]);
                      setPdfPageCount(null);
                      setError(null);
                    }}
                    disabled={generating}
                    className="text-xs text-gray-400 hover:text-red-500"
                  >
                    移除，重新選擇
                  </button>

                  {pageLoading && (
                    <p className="text-xs text-gray-400">⏳ 讀取 PDF 頁數中…</p>
                  )}
                  {pdfPageCount !== null && (
                    <div className="space-y-2 rounded-lg border bg-gray-50 p-3">
                      <p className="text-xs font-bold text-gray-700">
                        📄 共
                        {' '}
                        {pdfPageCount}
                        {' '}
                        頁，選擇要生成的範圍
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
                        <span className="text-gray-600">從第</span>
                        <input
                          type="number"
                          min={1}
                          max={pdfPageCount}
                          value={startPage}
                          onChange={(e) => {
                            const v = Math.max(1, Math.min(Number(e.target.value), pdfPageCount));
                            setStartPage(v);
                            if (endPage < v) {
                              setEndPage(v);
                            }
                          }}
                          className="w-16 rounded-lg border px-2 py-1.5 text-center text-sm"
                        />
                        <span className="text-gray-600">頁到第</span>
                        <input
                          type="number"
                          min={startPage}
                          max={pdfPageCount}
                          value={endPage}
                          onChange={(e) => {
                            const v = Math.max(startPage, Math.min(Number(e.target.value), pdfPageCount));
                            setEndPage(v);
                          }}
                          className="w-16 rounded-lg border px-2 py-1.5 text-center text-sm"
                        />
                        <span className="text-gray-600">頁</span>
                      </div>
                      <p className="text-xs text-gray-400">建議不超過 20 頁，避免超過 AI 限制</p>
                    </div>
                  )}
                </div>
              )}
        </div>
      )}

      {error && (
        <p className="text-sm text-red-600">
          ⚠️
          {' '}
          {error}
        </p>
      )}

      {generating && (
        <p className="text-sm text-muted-foreground">
          ⏳ AI 正在設計知識圖譜與題目，約需 1～3 分鐘，請不要關閉此頁…
        </p>
      )}

      <button
        type="button"
        onClick={() => void submit()}
        disabled={
          generating
          || !topic.trim()
          || (mode === 'file' && files.length === 0)
          || (mode === 'youtube' && youtubeUrlsText.trim().length === 0)
        }
        className="h-10 rounded-lg bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
      >
        {generating ? '生成中…' : '✨ 開始生成'}
      </button>
    </div>
  );
}
