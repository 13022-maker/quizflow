/**
 * Markdown 教材上傳的共用邏輯（前端判斷檔案類型 + generate-from-file API 讀取內容）
 *
 * Markdown 是純文字，不走多模態（Gemini inlineData / Claude document 都不需要），
 * 直接把內容以文字放進出題 prompt，Gemini 與 Claude 兩條路都能用。
 *
 * 瀏覽器回報 .md 的 MIME 很不一致（空字串、text/markdown、text/x-markdown 都有），
 * 所以一律用副檔名判斷，不看 file.type。
 */

export const MARKDOWN_EXTENSIONS = ['md', 'markdown'] as const;

// 約 20 萬字：遠超一般講義長度，同時避免把整本書塞進 prompt 導致逾時或超出模型上下文
export const MAX_MARKDOWN_CHARS = 200_000;

export function isMarkdownFileName(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) {
    return false;
  }
  const ext = name.slice(dot + 1).toLowerCase();
  return (MARKDOWN_EXTENSIONS as readonly string[]).includes(ext);
}

export type ParseMarkdownResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

export function parseMarkdownText(raw: string): ParseMarkdownResult {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (text.length === 0) {
    return { ok: false, error: 'Markdown 檔案內容是空的，請確認檔案後再上傳' };
  }
  if (text.length > MAX_MARKDOWN_CHARS) {
    return {
      ok: false,
      error: `Markdown 檔案太長（約 ${Math.round(text.length / 1000)} 千字），上限約 ${MAX_MARKDOWN_CHARS / 1000} 千字，請分段上傳`,
    };
  }
  return { ok: true, text };
}

// 教材內容放在出題指令前面（與多模態「先素材、後指令」的順序一致）
export function buildMarkdownDocumentPrompt(text: string, prompt: string): string {
  const safeText = text.replaceAll('</document>', '<\\/document>');
  return `以下是老師上傳的 Markdown 教材內容：\n<document>\n${safeText}\n</document>\n\n${prompt}`;
}
