// 涵蓋 mc/tf/short/fill/rank/cloze/listening 七種 type 的轉換規則與答案正規化。
// P0 正確性修正：答案格式容忍（(A)、A. 甲、對、正確。、boolean…），
// 對應不了就留空正解交給 questionValidation 攔下，不再偽造正解。
import { describe, expect, it } from 'vitest';

import { buildQuestionInsertRows, type GeneratedQuestion } from './questionRows';

describe('buildQuestionInsertRows', () => {
  it('mc：answer 用字母時，依 options 順序比對出正確 id', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: '光合作用發生在哪？', options: ['葉綠體', '粒線體', '細胞核', '液泡'], answer: 'B' }],
      1,
      1,
    );

    expect(rows[0]!.options).toEqual([
      { id: 'a', text: '葉綠體' },
      { id: 'b', text: '粒線體' },
      { id: 'c', text: '細胞核' },
      { id: 'd', text: '液泡' },
    ]);
    expect(rows[0]!.correctAnswers).toEqual(['b']);
    expect(rows[0]!.type).toBe('single_choice');
  });

  it('mc：answer 用選項文字本身時也能比對到（無字母 fallback 走文字比對）', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: 'Q', options: ['甲', '乙', '丙', '丁'], answer: '丙' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['c']);
  });

  it('mc：options 文字帶「(A)」前綴會被去除', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: 'Q', options: ['(A)甲', '(B)乙'], answer: 'A' }],
      1,
      1,
    );

    expect(rows[0]!.options).toEqual([
      { id: 'a', text: '甲' },
      { id: 'b', text: '乙' },
    ]);
  });

  it('tf：answer 為「正確」時，options 固定為 tf-true/tf-false，correctAnswers 為 tf-true', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'tf', question: 'Q', answer: '正確' }],
      1,
      1,
    );

    expect(rows[0]!.options).toEqual([
      { id: 'tf-true', text: '正確' },
      { id: 'tf-false', text: '錯誤' },
    ]);
    expect(rows[0]!.correctAnswers).toEqual(['tf-true']);
    expect(rows[0]!.type).toBe('true_false');
  });

  it('tf：answer 為「錯誤」時 correctAnswers 為 tf-false', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'tf', question: 'Q', answer: '錯誤' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['tf-false']);
  });

  it('tf：看不懂的 answer 不預設成錯誤，留空正解交給驗證器攔下', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'tf', question: 'Q', answer: '不知道' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toBeNull();
  });

  it('short：answer 字串直接存進 correctAnswers 單一元素陣列', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'short', question: 'Q', answer: '光合作用' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['光合作用']);
    expect(rows[0]!.type).toBe('short_answer');
    expect(rows[0]!.options).toBeNull();
  });

  it('rank：answer 文字順序對應出 correctAnswers 的 id 順序（與 options 呈現順序可以不同）', () => {
    const rows = buildQuestionInsertRows(
      [{
        type: 'rank',
        question: 'Q',
        options: ['文藝復興', '工業革命', '二次大戰'],
        answer: ['工業革命', '文藝復興', '二次大戰'],
      }],
      1,
      1,
    );

    expect(rows[0]!.options).toEqual([
      { id: 'a', text: '文藝復興' },
      { id: 'b', text: '工業革命' },
      { id: 'c', text: '二次大戰' },
    ]);
    expect(rows[0]!.correctAnswers).toEqual(['b', 'a', 'c']);
  });

  it('rank：answer 對映失敗時不偽造正解（不再 fallback 回 options 原順序）', () => {
    const rows = buildQuestionInsertRows(
      [{
        type: 'rank',
        question: 'Q',
        options: ['甲', '乙', '丙'],
        answer: ['甲', '不存在的選項'],
      }],
      1,
      1,
    );

    // 只剩對映成功的「甲」，長度不符會被驗證器以 rank_not_permutation 攔下
    expect(rows[0]!.correctAnswers).toEqual(['a']);
  });

  it('cloze：correctAnswers 從 [[ ]] 標記依序解析，不看 answer 欄位', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'cloze', question: '光合作用需要[[陽光]]和[[水]]。', answer: '忽略這個值' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['陽光', '水']);
    expect(rows[0]!.type).toBe('cloze');
    expect(rows[0]!.body).toBe('光合作用需要[[陽光]]和[[水]]。');
  });

  it('cloze：完全沒有 [[ ]] 標記時保留 cloze 型別且正解空白，交給驗證器攔下', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'cloze', question: '這句話沒有標記', answer: 'x' }],
      1,
      1,
    );

    expect(rows[0]!.type).toBe('cloze');
    expect(rows[0]!.correctAnswers).toBeNull();
  });

  it('listening：跟 mc 一樣做選項比對，並存入 audioUrl/audioDurationSec/audioTranscript', () => {
    const rows = buildQuestionInsertRows(
      [{
        type: 'listening',
        question: 'Q',
        options: ['甲', '乙'],
        answer: 'A',
        audioUrl: 'https://blob.example/a.mp3',
        audioDurationSec: 12,
        listeningText: '小明說了什麼',
      }],
      1,
      1,
    );

    expect(rows[0]!.type).toBe('listening');
    expect(rows[0]!.correctAnswers).toEqual(['a']);
    expect(rows[0]!.audioUrl).toBe('https://blob.example/a.mp3');
    expect(rows[0]!.audioDurationSec).toBe(12);
    expect(rows[0]!.audioTranscript).toBe('小明說了什麼');
  });

  it('position 從 startPosition 開始逐題遞增，quizId 帶入每一列', () => {
    const questions: GeneratedQuestion[] = [
      { type: 'short', question: 'Q1', answer: 'A1' },
      { type: 'short', question: 'Q2', answer: 'A2' },
      { type: 'short', question: 'Q3', answer: 'A3' },
    ];
    const rows = buildQuestionInsertRows(questions, 42, 5);

    expect(rows.map(r => r.position)).toEqual([5, 6, 7]);
    expect(rows.every(r => r.quizId === 42)).toBe(true);
  });

  it('每題預設 points = 1', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'short', question: 'Q', answer: 'A' }],
      1,
      1,
    );

    expect(rows[0]!.points).toBe(1);
  });

  it('bloomLevel：AI 判定的層級原樣存入；沒給或亂給存 null', () => {
    const rows = buildQuestionInsertRows(
      [
        { type: 'short', question: 'Q1', answer: 'A', bloomLevel: '創造' },
        { type: 'short', question: 'Q2', answer: 'A' },
        { type: 'short', question: 'Q3', answer: 'A', bloomLevel: '亂填' as never },
      ],
      1,
      1,
    );

    expect(rows.map(r => r.bloomLevel)).toEqual(['創造', null, null]);
  });
});

// DeepTutor 借鏡文件表格的 regression cases：
// 舊版這些格式會存進空白或錯誤正解，P0 後必須正確對應或留空待驗證攔下。
describe('答案格式正規化（文件表格 regression）', () => {
  const mcOptions = ['甲', '乙', '丙', '丁'];

  it.each([
    ['(A)', 'a'],
    ['（Ａ）', 'a'],
    ['A.', 'a'],
    ['A)', 'a'],
    ['A、', 'a'],
    ['A. 甲', 'a'],
    ['(B) 乙', 'b'],
    ['b', 'b'],
    ['丙', 'c'],
    [' 丙 ', 'c'],
  ])('mc：answer「%s」對應到選項 %s', (answer, expectedId) => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: 'Q', options: mcOptions, answer }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual([expectedId]);
  });

  it('mc：字母與後面文字矛盾（A. 乙）不猜，留空正解', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: 'Q', options: mcOptions, answer: 'A. 乙' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toBeNull();
  });

  it('mc：純文字選項以字母開頭（Apple）不被誤認成 A 標籤', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'mc', question: 'Q', options: ['Banana', 'Apple'], answer: 'Apple' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['b']);
  });

  it.each([
    ['對', 'tf-true'],
    ['正確。', 'tf-true'],
    ['○', 'tf-true'],
    ['O', 'tf-true'],
    ['true', 'tf-true'],
    [true, 'tf-true'],
    ['錯', 'tf-false'],
    ['錯誤。', 'tf-false'],
    ['✕', 'tf-false'],
    ['X', 'tf-false'],
    ['false', 'tf-false'],
    [false, 'tf-false'],
  ])('tf：answer「%s」正規化為 %s', (answer, expectedId) => {
    const rows = buildQuestionInsertRows(
      [{ type: 'tf', question: 'Q', answer }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual([expectedId]);
  });

  it('rank：answer 項目帶標籤與空白也能對映', () => {
    const rows = buildQuestionInsertRows(
      [{
        type: 'rank',
        question: 'Q',
        options: ['甲', '乙', '丙'],
        answer: ['(B) 乙', ' 丙 ', 'A. 甲'],
      }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['b', 'c', 'a']);
  });

  it('fill：answer 只有空白視為沒給答案', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'fill', question: 'Q', answer: '   ' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toBeNull();
  });
});

describe('buildQuestionInsertRows 別名（P1）', () => {
  it('fill：answer 陣列視為別名清單存入 correctAnswers', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'fill', question: '行程先進 ___ 等待', answer: ['就緒佇列', 'ready queue'] }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['就緒佇列', 'ready queue']);
  });

  it('fill：answer 字串用 || 分隔別名也拆開；別名正規化去重複', () => {
    const rows = buildQuestionInsertRows(
      [
        { type: 'fill', question: 'Q1 ___', answer: '排程||scheduling' },
        { type: 'fill', question: 'Q2 ___', answer: ['Ready', 'ready', ' 就緒 '] },
      ],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['排程', 'scheduling']);
    expect(rows[1]!.correctAnswers).toEqual(['Ready', '就緒']);
  });

  it('fill：別名全空視為沒給答案（交驗證器攔下）', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'fill', question: 'Q ___', answer: ['', '  '] }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toBeNull();
  });

  it('short：answer 陣列別名保留；字串參考答案不拆 ||', () => {
    const rows = buildQuestionInsertRows(
      [
        { type: 'short', question: 'Q1', answer: ['排程', 'scheduling'] },
        { type: 'short', question: 'Q2', answer: '說明 a||b 的差異' },
      ],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['排程', 'scheduling']);
    expect(rows[1]!.correctAnswers).toEqual(['說明 a||b 的差異']);
  });

  it('cloze：[[中文||English]] 每格一筆、別名以 || 連接', () => {
    const rows = buildQuestionInsertRows(
      [{ type: 'cloze', question: '先進[[就緒佇列||ready queue]]等待[[排程]]。' }],
      1,
      1,
    );

    expect(rows[0]!.correctAnswers).toEqual(['就緒佇列||ready queue', '排程']);
  });
});
