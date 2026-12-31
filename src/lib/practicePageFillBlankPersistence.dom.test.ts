import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import { buildFillBlankPracticePageHtml } from './exportFillBlankPracticePage';
import { injectPracticePageConfig } from './exportPracticePage';

type MinimalJsdom = {
  JSDOM: new (html: string, options: {
    url: string;
    runScripts: 'dangerously';
    beforeParse: (window: Window & typeof globalThis) => void;
  }) => { window: Window & typeof globalThis };
};
const { JSDOM } = createRequire(import.meta.url)('jsdom') as MinimalJsdom;

const offlineHtml = buildFillBlankPracticePageHtml({
  title: '單字',
  kick: 'k',
  questions: [
    { groupLabel: 'g', before: 'I eat an ', after: '.', answer: 'apple' },
    { groupLabel: 'g', before: '', after: '', segments: ['台灣最高峰是', '，首都是', '。'], answers: ['玉山', '台北'], answer: '玉山／台北' },
  ],
});

function online(shareId: number, includeShareId = true) {
  return injectPracticePageConfig(offlineHtml, {
    ...(includeShareId ? { shareId } : {}),
    endpoint: `https://quizflow.example/api/p/${shareId}/events`,
    signupUrl: 'https://quizflow.example/sign-up',
    submitEndpoint: `https://quizflow.example/api/p/${shareId}/submit`,
  });
}

function createBrowser() {
  const data = new Map<string, string>();
  const calls: Record<string, unknown>[] = [];
  const errors: unknown[] = [];
  const control = { fail: false };
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, String(v));
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };

  function load(html: string, opts: { blocked?: boolean } = {}) {
    const dom = new JSDOM(html, {
      url: 'https://quizflow.example/api/p/24',
      runScripts: 'dangerously',
      beforeParse(window) {
        window.scrollTo = () => {};
        window.addEventListener('error', (e) => {
          errors.push(e.error ?? e.message);
        });
        Object.defineProperty(window, 'localStorage', {
          configurable: true,
          get() {
            if (opts.blocked) {
              throw new Error('storage blocked');
            }
            return storage;
          },
        });
        (window.navigator as unknown as { sendBeacon: unknown }).sendBeacon = () => true;
        (window as unknown as { fetch: unknown }).fetch = (url: string, init?: { body?: string }) => {
          if (String(url).endsWith('/submit')) {
            calls.push(JSON.parse(init?.body ?? '{}'));
            if (control.fail) {
              return Promise.reject(new Error('offline'));
            }
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({
                ok: true,
                score: 48,
                maxScore: 100,
                resultUrl: 'https://quizflow.example/api/p/24/r/tok',
                classroomShareUrl: 'https://classroom.google.com/share?url=x',
              }),
            });
          }
          return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve(null) });
        };
      },
    });
    const doc = dom.window.document;
    return {
      doc,
      el: (id: string) => doc.getElementById(id) as HTMLInputElement,
      type(id: string, value: string) {
        const input = doc.getElementById(id) as HTMLInputElement;
        input.value = value;
        input.dispatchEvent(new dom.window.Event('input'));
      },
      go(i: number) {
        (doc.querySelectorAll('.jbtn')[i] as HTMLElement).click();
      },
      submit() {
        (doc.getElementById('submitBtn') as HTMLElement).click();
        (doc.getElementById('confirmOkBtn') as HTMLElement).click();
      },
      close: () => dom.window.close(),
    };
  }

  return { data, calls, errors, control, load };
}

const KEY = 'qf_fillblank_practice_v1_24';
const flush = () => new Promise(resolve => setTimeout(resolve, 10));

describe('填空練習頁：重新整理保留作答進度', () => {
  it('重新整理後保留答案、核對狀態、看答案次數、目前題號、班級姓名與送出結果', async () => {
    const b = createBrowser();
    const html = online(24);
    const first = b.load(html);
    const sid = JSON.parse(b.data.get(KEY)!).sid;

    expect(sid).toBeTruthy();

    first.type('classInput', '資二戊');
    first.type('nameInput', '王小明');
    first.type('blankInput', 'apple');
    first.el('checkBtn').click();
    first.go(1);
    first.el('hintBtn').click();
    first.type('blankInput', '玉山');
    first.type('blankInput1', '台北');
    first.close();

    const second = b.load(html);

    expect(second.el('classInput').value).toBe('資二戊');
    expect(second.el('nameInput').value).toBe('王小明');
    expect(second.doc.querySelector('.jbtn.cur')?.getAttribute('data-i')).toBe('1');
    expect(second.el('blankInput').value).toBe('玉山');
    expect(second.el('blankInput1').value).toBe('台北');
    expect(second.el('hintBox')).toHaveTextContent(/已看答案 1 次/);
    expect(second.el('checkedNum')).toHaveTextContent('1');

    second.el('checkBtn').click();
    second.go(0);

    expect(second.el('blankInput').value).toBe('apple');
    expect(second.el('blankInput').disabled).toBe(true);

    b.control.fail = true;
    second.submit();
    await flush();

    expect(second.el('confirmErr')).not.toHaveTextContent('');
    expect(JSON.parse(b.data.get(KEY)!).submitted).toBe(false);

    second.close();

    const third = b.load(html);

    expect(third.el('checkedNum')).toHaveTextContent('2');

    b.control.fail = false;
    third.submit();
    await flush();

    expect(b.calls).toHaveLength(2);
    expect(b.calls[0]!.sessionId).toBe(sid);
    expect(b.calls[1]).toMatchObject({
      sessionId: sid,
      className: '資二戊',
      studentName: '王小明',
      answers: [
        { typed: 'apple', hintUses: 0 },
        { typed: '玉山／台北', hintUses: 1 },
      ],
    });

    const saved = JSON.parse(b.data.get(KEY)!);

    expect(saved.submitted).toBe(true);
    expect(saved.submitResult.score).toBe(48);

    third.close();

    const fourth = b.load(html);

    expect(fourth.el('resultOverlay').hidden).toBe(false);
    expect(fourth.el('finalScore')).toHaveTextContent('48');
    expect(fourth.el('submitStatus')).toHaveTextContent(/已送出成績給老師/);
    expect(fourth.doc.querySelector('#submitStatus a[href^="https://classroom.google.com/"]')).not.toBeNull();
    expect(fourth.el('submitBtn').disabled).toBe(true);
    expect(fourth.el('classInput').disabled).toBe(true);
    expect(fourth.el('nameInput').disabled).toBe(true);
    expect(fourth.el('blankInput').disabled).toBe(true);

    fourth.submit();
    await flush();

    expect(b.calls).toHaveLength(2);
    expect(JSON.parse(b.data.get(KEY)!).sid).toBe(sid);
    expect(b.errors).toEqual([]);

    fourth.close();
  });

  it('不同分享頁各自保存進度；沒有 shareId 時從送出網址取得', () => {
    const b = createBrowser();
    const first = b.load(online(24, false));
    first.type('blankInput', 'apple');
    first.close();

    const other = b.load(online(25));

    expect(other.el('blankInput').value).toBe('');
    expect(JSON.parse(b.data.get('qf_fillblank_practice_v1_25')!).sid)
      .not.toBe(JSON.parse(b.data.get(KEY)!).sid);

    other.close();

    const again = b.load(online(24));

    expect(again.el('blankInput').value).toBe('apple');

    again.close();
  });

  it('另一個分頁已送出後，舊分頁不會重複送出或覆蓋已送出紀錄', async () => {
    const b = createBrowser();
    const html = buildFillBlankPracticePageHtml({
      title: '單題',
      kick: 'k',
      questions: [{ groupLabel: 'g', before: '', after: '', answer: 'apple' }],
    });
    const page = injectPracticePageConfig(html, {
      shareId: 24,
      endpoint: 'https://quizflow.example/api/p/24/events',
      signupUrl: 'https://quizflow.example/sign-up',
      submitEndpoint: 'https://quizflow.example/api/p/24/submit',
    });
    const a = b.load(page);
    a.type('classInput', '301');
    a.type('nameInput', '王小明');
    a.type('blankInput', 'apple');
    a.el('checkBtn').click();

    const stale = b.load(page);
    a.submit();
    await flush();

    stale.type('nameInput', '其他名字');
    stale.submit();
    await flush();

    expect(b.calls).toHaveLength(1);
    expect(stale.el('submitBtn').disabled).toBe(true);
    expect(JSON.parse(b.data.get(KEY)!).submitted).toBe(true);
    expect(JSON.parse(b.data.get(KEY)!).studentName).toBe('王小明');
    expect(b.errors).toEqual([]);

    a.close();
    stale.close();
  });

  it('離線下載檔不讀寫暫存，仍可在本機完成作答', () => {
    const b = createBrowser();
    b.data.set(KEY, '{"sid":"existing"}');
    const p = b.load(offlineHtml);
    p.type('classInput', '301');
    p.type('nameInput', '王小明');
    p.type('blankInput', 'apple');
    p.el('checkBtn').click();
    p.go(1);
    p.type('blankInput', '玉山');
    p.type('blankInput1', '台北');
    p.el('checkBtn').click();
    p.submit();

    expect(p.el('resultOverlay').hidden).toBe(false);
    expect(p.el('finalScore')).toHaveTextContent('100');
    expect(p.doc.querySelector('.foot')?.textContent).toContain('離線也能開');
    expect([...b.data.entries()]).toEqual([[KEY, '{"sid":"existing"}']]);
    expect(b.calls).toHaveLength(0);
    expect(b.errors).toEqual([]);

    p.close();

    const again = b.load(offlineHtml);

    expect(again.el('blankInput').value).toBe('');
    expect(again.el('submitBtn').disabled).toBe(false);

    again.close();
  });

  it.each(['{broken', 'null', '[]', '{"answers":[null,{"typed":3}],"cur":99}'])(
    '暫存內容損壞（%s）時仍可正常作答',
    (raw) => {
      const b = createBrowser();
      b.data.set(KEY, raw);
      const p = b.load(online(24));
      p.type('blankInput', 'apple');
      p.el('checkBtn').click();

      expect(p.el('checkedNum')).toHaveTextContent('1');
      expect(b.errors).toEqual([]);

      p.close();
    },
  );

  it('瀏覽器禁止使用 localStorage 時仍可作答', () => {
    const b = createBrowser();
    const p = b.load(online(24), { blocked: true });
    p.type('blankInput', 'apple');
    p.el('checkBtn').click();
    p.go(1);

    expect(p.el('checkedNum')).toHaveTextContent('1');
    expect(b.errors).toEqual([]);

    p.close();
  });
});
