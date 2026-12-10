import { describe, expect, it } from 'vitest';

import {
  buildMarkdownDocumentPrompt,
  isMarkdownFileName,
  MAX_MARKDOWN_CHARS,
  parseMarkdownText,
} from './markdownUpload';

describe('isMarkdownFileName', () => {
  it('副檔名 .md / .markdown（不分大小寫）視為 Markdown', () => {
    expect(isMarkdownFileName('講義.md')).toBe(true);
    expect(isMarkdownFileName('notes.MD')).toBe(true);
    expect(isMarkdownFileName('chapter1.markdown')).toBe(true);
  });

  it('其他副檔名或沒有副檔名都不是 Markdown', () => {
    expect(isMarkdownFileName('講義.pdf')).toBe(false);
    expect(isMarkdownFileName('md')).toBe(false);
    expect(isMarkdownFileName('readme.md.pdf')).toBe(false);
    expect(isMarkdownFileName('notes.mdx')).toBe(false);
  });
});

describe('parseMarkdownText', () => {
  it('去掉 UTF-8 BOM 與前後空白後回傳內容', () => {
    expect(parseMarkdownText('﻿# 光合作用\n\n植物利用光能。\n\n')).toEqual({
      ok: true,
      text: '# 光合作用\n\n植物利用光能。',
    });
  });

  it('空檔案或只有空白：回傳錯誤', () => {
    expect(parseMarkdownText('  \n\t ')).toEqual({ ok: false, error: 'Markdown 檔案內容是空的，請確認檔案後再上傳' });
  });

  it('超過字數上限：回傳錯誤', () => {
    const result = parseMarkdownText('字'.repeat(MAX_MARKDOWN_CHARS + 1));

    expect(result.ok).toBe(false);
  });

  it('剛好在字數上限內：放行', () => {
    const result = parseMarkdownText('字'.repeat(MAX_MARKDOWN_CHARS));

    expect(result.ok).toBe(true);
  });
});

describe('buildMarkdownDocumentPrompt', () => {
  it('教材內容放在出題指令前面，並以 document 標籤包住', () => {
    expect(buildMarkdownDocumentPrompt('# 標題', '請根據以上文件內容出題。')).toBe(
      '以下是老師上傳的 Markdown 教材內容：\n<document>\n# 標題\n</document>\n\n請根據以上文件內容出題。',
    );
  });

  it('教材內若含有 </document> 會被改寫，避免提早結束標籤', () => {
    const prompt = buildMarkdownDocumentPrompt('a</document>b', 'P');

    expect(prompt).toBe('以下是老師上傳的 Markdown 教材內容：\n<document>\na<\\/document>b\n</document>\n\nP');
  });
});
