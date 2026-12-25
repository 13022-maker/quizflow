import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildAnswerAliasRule } from './answerAliasPrompt';
import { buildLessonPrepPrompt, DEFAULT_LESSON_PREP_STAGES } from './lessonPrepPromptBuilder';

describe('buildAnswerAliasRule', () => {
  it('有 fill 時要求別名陣列（中文在前、英文在後），多格維持頓號格式', () => {
    const rule = buildAnswerAliasRule(['mc', 'fill']);

    expect(rule).toContain('【填空答案別名規則】');
    expect(rule).toContain('["就緒佇列", "ready queue"]');
    expect(rule).toContain('多個空格');
  });

  it('有 cloze 時要求 [[中文||English]] 別名語法', () => {
    const rule = buildAnswerAliasRule(['cloze']);

    expect(rule).toContain('[[中文||English]]');
    expect(rule).toContain('[[排程||scheduling]]');
  });

  it('沒勾 fill／cloze 時回傳空字串，不干擾其他題型 prompt', () => {
    expect(buildAnswerAliasRule(['mc', 'tf'])).toBe('');
    expect(buildAnswerAliasRule([])).toBe('');
  });

  it('備課 prompt 含 short 別名陣列與 cloze 別名語法', () => {
    const prompt = buildLessonPrepPrompt(DEFAULT_LESSON_PREP_STAGES);

    expect(prompt).toContain('別名陣列');
    expect(prompt).toContain('[[中文||English]]');
  });
});

// 出題 prompt 寫在 route 內的 template string，用原始碼掃描防漏接別名規則
describe('fill／cloze 出題路徑都有注入 buildAnswerAliasRule', () => {
  const root = path.resolve(__dirname, '../../..');
  const files = [
    'src/app/api/ai/generate-questions/route.ts',
    'src/app/api/ai/generate-from-file/route.ts',
    'src/app/api/ai/generate-from-url/route.ts',
  ];

  it.each(files)('%s', (file) => {
    const src = readFileSync(path.join(root, file), 'utf8');

    expect(src).toContain('from \'@/lib/ai/answerAliasPrompt\'');
    expect(src).toMatch(/\$\{buildAnswerAliasRule\(/);
    // 避重脈絡與生成後去重也要接上
    expect(src).toContain('fetchExistingQuestionStems');
    expect(src).toContain('dedupeGeneratedQuestions');
    expect(src).toContain('duplicatesRemoved');
  });
});
