import { describe, expect, it } from 'vitest';

import { AdaptiveEngine, type Item } from './engine';
import { parseVariant, sanitizeHint } from './itemAssist';
import { TemplateTutorProvider, type TutorProvider } from './tutor';
import { createVariantSource, MAX_VARIANTS_PER_KNOWLEDGE, type VariantRow, type VariantStore } from './variants';

const graph = { nodes: [{ id: 'k1', name: '變數', prerequisites: [] }] };
const source: Item = {
  id: 'V02',
  knowledgeId: 'k1',
  difficulty: 0.4,
  prompt: 'double 與 int 相除（例如 7.0 / 2）的結果型別為何？',
  options: ['int', 'float', 'double', '編譯錯誤'],
  answerIndex: 2,
};

function memoryStore(): VariantStore & { rows: VariantRow[] } {
  const rows: VariantRow[] = [];
  return {
    rows,
    listAfter: async afterId => rows.filter(r => r.id > afterId),
    insert: async (sourceItemId, item) => {
      const row: VariantRow = {
        id: rows.length + 1,
        knowledgeId: item.knowledgeId,
        sourceItemId,
        item: { prompt: item.prompt, options: item.options, answerIndex: item.answerIndex, explanation: item.explanation, difficulty: item.difficulty },
      };
      rows.push(row);
      return row;
    },
  };
}

function tutorWithVariant(make: () => Item | null): TutorProvider {
  const t = new TemplateTutorProvider();
  return {
    generateLesson: (e, d) => t.generateLesson(e, d),
    answerAnnotation: c => t.answerAnnotation(c),
    generateVariant: async () => make(),
  };
}

describe('createVariantSource', () => {
  it('學生還有沒做過的題時不產生變化題', async () => {
    const engine = new AdaptiveEngine(graph, { items: [source] });
    await engine.registerStudent('s');
    const store = memoryStore();
    const vs = createVariantSource({ engine, graph, tutor: tutorWithVariant(() => null), store });

    expect(await vs.ensureFreshItem('s', 'k1', source)).toBe(true);
    expect(store.rows).toHaveLength(0);
  });

  it('題目做完時產生變化題、存進儲存層，並以 VAR-<id> 加入引擎；別台機器 sync 後也看得到', async () => {
    const engine = new AdaptiveEngine(graph, { items: [source] });
    await engine.registerStudent('s');
    await engine.updateStudentState('s', 'V02', false, 0, 20);
    const store = memoryStore();
    const tutor = tutorWithVariant(() => ({ ...source, id: 'pending', knowledgeId: 'other', prompt: '5.0 / 2 的結果型別？', options: ['int', 'double', 'float', 'char'], answerIndex: 1 }));
    const vs = createVariantSource({ engine, graph, tutor, store });

    expect(await vs.ensureFreshItem('s', 'k1', source)).toBe(true);
    expect(store.rows[0]).toMatchObject({ knowledgeId: 'k1', sourceItemId: 'V02' }); // knowledgeId 綁回來源知識點
    expect(engine.findItem('VAR-1')).toMatchObject({ variantOf: 'V02', difficulty: 0.4 });

    const otherEngine = new AdaptiveEngine(graph, { items: [source] });
    const otherVs = createVariantSource({ engine: otherEngine, graph, tutor, store });
    await otherVs.sync();

    expect(otherEngine.findItem('VAR-1')?.prompt).toBe('5.0 / 2 的結果型別？');
  });

  it('AI 產生不了變化題時回 false', async () => {
    const engine = new AdaptiveEngine(graph, { items: [source] });
    await engine.registerStudent('s');
    await engine.updateStudentState('s', 'V02', false, 0, 20);
    const vs = createVariantSource({ engine, graph, tutor: tutorWithVariant(() => null), store: memoryStore() });

    expect(await vs.ensureFreshItem('s', 'k1', source)).toBe(false);
  });

  it(`每個知識點最多 ${MAX_VARIANTS_PER_KNOWLEDGE} 題變化題，超過就不再呼叫 AI`, async () => {
    const existing = Array.from({ length: MAX_VARIANTS_PER_KNOWLEDGE }, (_, i) => ({ ...source, id: `VAR-x${i}`, prompt: `p${i}`, variantOf: 'V02' }));
    const engine = new AdaptiveEngine(graph, { items: [source, ...existing] });
    await engine.registerStudent('s');
    for (const it of [source, ...existing]) {
      await engine.updateStudentState('s', it.id, false, 0, 20);
    }
    let called = 0;
    const vs = createVariantSource({ engine, graph, tutor: tutorWithVariant(() => {
      called++;
      return null;
    }), store: memoryStore() });

    expect(await vs.ensureFreshItem('s', 'k1', source)).toBe(false);
    expect(called).toBe(0);
  });
});

describe('parseVariant', () => {
  const ok = JSON.stringify({
    prompt: '兩個 int 相除（例如 7 / 2）的結果型別為何？',
    options: ['double', 'int', 'char', '編譯錯誤'],
    answerIndex: 1,
    explanation: '兩個 int 相除仍是整數除法，所以答案是 int',
  });

  it('合格的變化題：綁回來源知識點與難度', () => {
    expect(parseVariant(ok, source, [])).toMatchObject({ knowledgeId: 'k1', difficulty: 0.4, answerIndex: 1, variantOf: 'V02' });
  });

  it('正解內容和來源題相同（背答案仍會答對）→ 不合格', () => {
    const same = JSON.stringify({ ...JSON.parse(ok), options: ['int', 'float', 'double', '編譯錯誤'], answerIndex: 2, explanation: '提升為 double，所以答案是 double' });

    expect(parseVariant(same, source, [])).toBeNull();
  });

  it('選項數不同、選項重複、答案索引超出、題幹重複、非 JSON → 不合格', () => {
    const base = JSON.parse(ok);

    expect(parseVariant(JSON.stringify({ ...base, options: ['double', 'int', 'char'] }), source, [])).toBeNull();
    expect(parseVariant(JSON.stringify({ ...base, options: ['int', 'int', 'char', 'double'] }), source, [])).toBeNull();
    expect(parseVariant(JSON.stringify({ ...base, answerIndex: 4 }), source, [])).toBeNull();
    expect(parseVariant(ok, source, [base.prompt])).toBeNull();
    expect(parseVariant('不是 JSON', source, [])).toBeNull();
  });

  it('解析結論和答案鍵不一致 → 不合格', () => {
    const conflict = JSON.stringify({ ...JSON.parse(ok), explanation: '會提升型別，所以答案是 double' });

    expect(parseVariant(conflict, source, [])).toBeNull();
  });
});

describe('sanitizeHint', () => {
  it('去掉引號；空白、過長或洩漏答案回 null', () => {
    expect(sanitizeHint('「想想混合運算時誰會被提升」', source)).toBe('想想混合運算時誰會被提升');
    expect(sanitizeHint('  ', source)).toBeNull();
    expect(sanitizeHint('長'.repeat(201), source)).toBeNull();
    expect(sanitizeHint('結果會是 double 喔', source)).toBeNull();
  });
});
