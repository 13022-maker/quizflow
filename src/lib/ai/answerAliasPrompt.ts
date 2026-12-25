/**
 * 填空／克漏字「答案別名」出題規則：讓學生填英文或縮寫也不被判錯。
 *
 * 背景：克漏字與填空原本每格只支援一個標準答案，學生填 ready、scheduling
 * 這類英文寫法會被精準比對判錯，老師只能事前提醒「填中文」。
 * 別名格式與解析端對齊：
 * - fill：answer 給別名陣列（見 questionRows.ts，存入 correctAnswers，任一命中即對）
 * - cloze：[[中文||English]]，|| 分隔同一格的別名（見 src/lib/cloze.ts）
 *
 * 用法比照 buildSingleAnswerRule()：串在出題 prompt 尾端，
 * 傳入本次勾選的題型，只在有 fill／cloze 時才出現，避免干擾其他題型。
 */
export function buildAnswerAliasRule(selectedTypes: string[]): string {
  const hasFill = selectedTypes.includes('fill');
  const hasCloze = selectedTypes.includes('cloze');
  if (!hasFill && !hasCloze) {
    return '';
  }

  const lines: string[] = [];
  if (hasFill) {
    lines.push(
      '- 填空題（fill）單一空格時，answer 給別名陣列：第一個是中文標準答案，'
      + '後面依序給英文原文、常見縮寫等同義寫法，例："answer": ["就緒佇列", "ready queue"]。'
      + '學生填任一別名都算對；沒有合適別名時陣列只放一個答案即可，不要硬湊不正確的同義詞。'
      + '同一題有多個空格時維持原格式（answer 依空格順序用「、」分隔的字串），不要用陣列',
    );
  }
  if (hasCloze) {
    lines.push(
      '- 克漏字題（cloze）每個空格標記可帶別名：[[中文||English]]，例：[[排程||scheduling]]。'
      + '第一個是中文標準答案，後面給英文原文或常見縮寫；學生填任一別名都算對。'
      + '沒有合適別名時只寫 [[中文]] 即可，不要硬湊',
    );
  }

  return `

【填空答案別名規則】
${lines.join('\n')}`;
}
