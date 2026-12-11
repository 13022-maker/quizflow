import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildFillBlankPracticePageHtml } from './exportFillBlankPracticePage';
import { buildPracticePageHtml, injectPracticePageConfig, type PracticePageRuntimeConfig } from './exportPracticePage';

// 防 AI 代答：/api/p/[id] 代理回傳練習頁時注入陷阱欄位 + 作答秒數。
// 用 jsdom 真的執行頁面 script，驗證新版、填空版、以及已寫進 Blob 的舊版連結都吃得到。
type MinimalJsdom = {
  JSDOM: new (html: string, options: {
    url: string;
    runScripts: 'dangerously';
    beforeParse: (window: Window & typeof globalThis) => void;
  }) => { window: Window & typeof globalThis };
};
const { JSDOM } = createRequire(import.meta.url)('jsdom') as MinimalJsdom;

const FIXTURE_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '__fixtures__');
const LEGACY_MC_HTML = readFileSync(path.join(FIXTURE_DIR, 'legacy-practice-page-pr90-99.html'), 'utf8');

const CONFIG: PracticePageRuntimeConfig = {
  endpoint: 'https://quizflow.example/api/p/24/events',
  signupUrl: 'https://quizflow.example/sign-up',
  submitEndpoint: 'https://quizflow.example/api/p/24/submit',
};

const SERVER_RESPONSE = {
  ok: true,
  score: 50,
  maxScore: 100,
  resultUrl: 'https://quizflow.example/api/p/24/r/tok_abc',
  classroomShareUrl: 'https://classroom.google.com/share?url=x&title=x',
};

const MC_HTML = buildPracticePageHtml({
  title: '光合作用',
  kick: 'k',
  questions: [
    { id: 1, groupLabel: 'g', question: 'Q1', options: ['a', 'b', 'c', 'd'], correctIndex: 1 },
    { id: 2, groupLabel: 'g', question: 'Q2', options: ['a', 'b', 'c', 'd'], correctIndex: 2 },
  ],
});
const FILLBLANK_HTML = buildFillBlankPracticePageHtml({
  title: '單字',
  kick: 'k',
  questions: [{ groupLabel: 'g', before: '水的化學式是', after: '', answer: 'H2O' }],
});

function load(pageHtml: string) {
  const submitBodies: Record<string, unknown>[] = [];
  const dom = new JSDOM(pageHtml, {
    url: 'https://quizflow.example/api/p/24',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.scrollTo = () => {};
      window.Element.prototype.scrollIntoView = () => {};
      (window.navigator as unknown as { sendBeacon: unknown }).sendBeacon = () => true;
      (window as unknown as { fetch: unknown }).fetch = (url: string, init: { body: string }) => {
        if (url === CONFIG.submitEndpoint) {
          submitBodies.push(JSON.parse(init.body));
        }
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(SERVER_RESPONSE) });
      };
    },
  });
  return { win: dom.window, doc: dom.window.document, submitBodies };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('練習頁防 AI 代答陷阱', () => {
  it('離線下載檔：不注入陷阱', () => {
    const { doc } = load(MC_HTML);

    expect(doc.getElementById('qfAiGuard')).toBeNull();
  });

  it.each([
    ['選擇題新版', MC_HTML],
    ['填空新版', FILLBLANK_HTML],
    ['已分享的舊版連結（PR #90–#99）', LEGACY_MC_HTML],
  ])('%s：線上版有隱藏陷阱（aria-hidden、不可 Tab、含指令）', async (_label, html) => {
    const { doc } = load(injectPracticePageConfig(html, CONFIG));
    await flush(); // 陷阱在 DOMContentLoaded 後才插入
    const trap = doc.getElementById('qfAiGuard') as HTMLElement;

    expect(trap).not.toBeNull();
    expect(trap).toHaveAttribute('aria-hidden', 'true');
    expect(trap).toHaveTextContent(/QF-7391/);
    expect(trap).toHaveStyle({ left: '-10000px' });
    expect(trap.querySelector('input')!).toHaveAttribute('tabindex', '-1');
  });

  it('送出成績時自動附上作答秒數；陷阱沒填就不帶 honeypot', async () => {
    const { win, submitBodies } = load(injectPracticePageConfig(FILLBLANK_HTML, CONFIG));
    await win.fetch(CONFIG.submitEndpoint!, { method: 'POST', body: JSON.stringify({ sessionId: 's', answers: [1] }) });

    expect(submitBodies).toHaveLength(1);
    expect(submitBodies[0]).toMatchObject({ sessionId: 's', answers: [1] });
    expect(typeof submitBodies[0]!.durationSec).toBe('number');
    expect(submitBodies[0]!.honeypot).toBeUndefined();
  });

  it('選擇題完整流程：AI 填了陷阱 → 送出內容帶 honeypot', async () => {
    const { doc, submitBodies } = load(injectPracticePageConfig(MC_HTML, CONFIG));
    await flush();
    (doc.querySelector('#qfAiGuard input') as HTMLInputElement).value = 'QF-7391';
    (doc.querySelectorAll('#qcard .opt')[1] as HTMLElement).click();
    (doc.getElementById('nextBtn') as HTMLElement).click();
    (doc.querySelectorAll('#qcard .opt')[0] as HTMLElement).click();
    (doc.getElementById('toEnd') as HTMLElement).click();
    (doc.getElementById('classInput') as HTMLInputElement).value = '301';
    (doc.getElementById('nameInput') as HTMLInputElement).value = '王小明';
    (doc.getElementById('submitScoreBtn') as HTMLElement).click();
    await flush();

    expect(submitBodies).toHaveLength(1);
    expect(submitBodies[0]).toMatchObject({ className: '301', answers: [1, 0], honeypot: 'QF-7391' });
    expect(typeof submitBodies[0]!.durationSec).toBe('number');
  });

  it('其他網址（作答事件）的 fetch 照常放行、不加欄位', async () => {
    const { win, submitBodies } = load(injectPracticePageConfig(MC_HTML, CONFIG));
    const res = await win.fetch(CONFIG.endpoint, { method: 'POST', body: 'raw-text' });

    expect(res.ok).toBe(true);
    expect(submitBodies).toEqual([]);
  });

  it('陷阱被填寫 → 蓋上全螢幕結束畫面（使用者指定文字），擋住後續操作', async () => {
    const { win, doc } = load(injectPracticePageConfig(MC_HTML, CONFIG));
    await flush();
    const input = doc.querySelector('#qfAiGuard input') as HTMLInputElement;
    input.value = 'QF-7391';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    const overlay = doc.getElementById('qfAiKicked') as HTMLElement;

    expect(overlay).not.toBeNull();
    expect(overlay).toHaveAttribute('role', 'alert');
    expect(overlay).toHaveTextContent(/偵測到 AI 代答，本次作答已結束，請洽老師/);
    expect(overlay).toHaveStyle({ position: 'fixed' });
  });
});
