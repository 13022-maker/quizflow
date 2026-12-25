import { describe, expect, it } from 'vitest';

import type { AvailableSubject, SimilarSubjectCandidate } from './subjectPicker';
import {
  buildCreatePracticeHref,
  buildSubjectSections,
  CUSTOM_CATEGORY,
  DEFAULT_BUILT_IN_CATEGORY,
  defaultCollapsedCategories,
  describeSubject,
  filterManagedSubjects,
  findSimilarSubjects,
  flattenVisibleOptions,
  matchesQuery,
  normalizeForSearch,
  pickRecentSubjects,
  resolvePreselectedSubject,
  subjectCategory,
  suggestTitle,
} from './subjectPicker';

/** 測試用學科工廠：只填必要欄位，其餘給預設值 */
function make(partial: Partial<AvailableSubject> & { id: string; name: string }): AvailableSubject {
  return {
    group: 'built-in',
    pinned: false,
    itemCount: 0,
    knowledgePointCount: 0,
    knowledgePointNames: [],
    searchText: '',
    ...partial,
  };
}

const cpp = make({ id: 'cpp', name: 'C++ 程式設計', itemCount: 40, knowledgePointCount: 8, searchText: '變數 迴圈 陣列' });
const python = make({ id: 'python', name: 'Python 入門' });
const calculus = make({ id: 'calculus', name: '微積分' });
const dzbPointer = make({
  id: 'dzb-pointer',
  name: '數位乙級｜指標與陣列',
  category: '數位乙級 C語言',
  description: '指標運算、陣列走訪與字串處理',
  searchText: '指標宣告 指標運算 二維陣列',
});
const dzbBit = make({
  id: 'dzb-bit',
  name: '數位乙級｜位元運算',
  category: '數位乙級 C語言',
  searchText: 'AND OR XOR 位移',
});
const myQuad = make({ id: 'db:1', name: '二次函數', group: 'custom', searchText: '頂點 判別式' });
const myPinned = make({ id: 'db:2', name: '光合作用', group: 'custom', pinned: true });

describe('normalizeForSearch', () => {
  it('轉小寫、移除空白與全形／半形「｜」', () => {
    expect(normalizeForSearch('數位乙級｜ 指標 與陣列')).toBe('數位乙級指標與陣列');
    expect(normalizeForSearch('數位乙級 | C語言')).toBe('數位乙級c語言');
  });

  it('全形英數轉半形', () => {
    expect(normalizeForSearch('ＣＰＰ　Ａｂｃ')).toBe('cppabc');
  });
});

describe('subjectCategory', () => {
  it('自建學科一律歸「我的學科」', () => {
    expect(subjectCategory(myQuad)).toBe('我的學科');
  });

  it('內建學科有 category 用 category，否則用預設組名', () => {
    expect(subjectCategory(dzbPointer)).toBe('數位乙級 C語言');
    expect(subjectCategory(cpp)).toBe('程式設計與數學');
    expect(DEFAULT_BUILT_IN_CATEGORY).toBe('程式設計與數學');
    expect(CUSTOM_CATEGORY).toBe('我的學科');
  });
});

describe('matchesQuery', () => {
  it('空字串全部符合', () => {
    expect(matchesQuery(cpp, '  ')).toBe(true);
  });

  it('比對名稱，不分大小寫', () => {
    expect(matchesQuery(cpp, 'c++')).toBe(true);
    expect(matchesQuery(python, 'PYTHON')).toBe(true);
  });

  it('比對分類：「乙級」找得到數位乙級學科', () => {
    expect(matchesQuery(dzbBit, '乙級')).toBe(true);
    expect(matchesQuery(cpp, '乙級')).toBe(false);
  });

  it('比對 description 與知識點名稱', () => {
    expect(matchesQuery(dzbPointer, '字串處理')).toBe(true);
    expect(matchesQuery(dzbPointer, '指標')).toBe(true);
    expect(matchesQuery(cpp, '迴圈')).toBe(true);
    expect(matchesQuery(dzbBit, 'xor')).toBe(true);
  });

  it('忽略「｜」與空白差異', () => {
    expect(matchesQuery(dzbPointer, '數位乙級 | 指標')).toBe(true);
    expect(matchesQuery(dzbPointer, '乙級指標')).toBe(true);
  });

  it('自建學科可用「我的學科」找到', () => {
    expect(matchesQuery(myQuad, '我的')).toBe(true);
  });
});

describe('describeSubject', () => {
  it('有 description 直接用', () => {
    expect(describeSubject({ description: '  練習指標  ', sourceTopic: 'x', knowledgePointNames: ['a'], knowledgePointCount: 1 }))
      .toBe('練習指標');
  });

  it('無 description：主題＋前 3 個知識點', () => {
    expect(describeSubject({
      sourceTopic: '國二二次函數',
      knowledgePointNames: ['頂點', '對稱軸', '判別式', '圖形平移'],
      knowledgePointCount: 6,
    })).toBe('國二二次函數：涵蓋頂點、對稱軸、判別式等 6 個知識點');
  });

  it('無主題時只列知識點；不超過 3 個就不加「等」', () => {
    expect(describeSubject({ knowledgePointNames: ['變數', '迴圈'], knowledgePointCount: 2 }))
      .toBe('涵蓋變數、迴圈 2 個知識點');
  });

  it('只有主題', () => {
    expect(describeSubject({ sourceTopic: '光合作用', knowledgePointNames: [], knowledgePointCount: 0 })).toBe('光合作用');
  });

  it('什麼都沒有回空字串', () => {
    expect(describeSubject({ knowledgePointNames: [], knowledgePointCount: 0 })).toBe('');
  });
});

describe('pickRecentSubjects', () => {
  it('依最近使用時間新到舊取前 3 個，沒用過的排除', () => {
    const subjects = [
      { ...cpp, recentlyUsedAt: '2026-10-01T00:00:00.000Z' },
      python,
      { ...calculus, recentlyUsedAt: '2026-10-20T00:00:00.000Z' },
      { ...dzbBit, recentlyUsedAt: '2026-10-10T00:00:00.000Z' },
      { ...myQuad, recentlyUsedAt: '2026-09-01T00:00:00.000Z' },
    ];

    expect(pickRecentSubjects(subjects).map(s => s.id)).toEqual(['calculus', 'dzb-bit', 'cpp']);
    expect(pickRecentSubjects(subjects, 2).map(s => s.id)).toEqual(['calculus', 'dzb-bit']);
  });
});

describe('buildSubjectSections', () => {
  const all = [
    { ...cpp, recentlyUsedAt: '2026-10-01T00:00:00.000Z' },
    python,
    calculus,
    dzbPointer,
    dzbBit,
    myQuad,
    myPinned,
  ];

  it('依分類分組：內建分類依首次出現順序，「我的學科」放最後且釘選優先', () => {
    const { recent, groups } = buildSubjectSections(all, '');

    expect(recent.map(s => s.id)).toEqual(['cpp']);
    expect(groups.map(g => [g.category, g.subjects.map(s => s.id)])).toEqual([
      ['程式設計與數學', ['cpp', 'python', 'calculus']],
      ['數位乙級 C語言', ['dzb-pointer', 'dzb-bit']],
      ['我的學科', ['db:2', 'db:1']],
    ]);
  });

  it('搜尋時隱藏「最近使用」、只留有結果的組', () => {
    const { recent, groups } = buildSubjectSections(all, '指標');

    expect(recent).toEqual([]);
    expect(groups.map(g => [g.category, g.subjects.map(s => s.id)])).toEqual([
      ['數位乙級 C語言', ['dzb-pointer']],
    ]);
  });
});

describe('defaultCollapsedCategories', () => {
  it('學科總數 ≤ 12 全部展開', () => {
    const { groups } = buildSubjectSections([cpp, python, dzbBit, myQuad], '');

    expect([...defaultCollapsedCategories(groups, '')]).toEqual([]);
  });

  it('學科多時收合所有組，但保留目前選中學科所在的組', () => {
    const many = [
      cpp,
      python,
      calculus,
      ...Array.from({ length: 6 }, (_, i) => make({ id: `dzb-${i}`, name: `乙級 ${i}`, category: '數位乙級 C語言' })),
      ...Array.from({ length: 5 }, (_, i) => make({ id: `db:${i + 10}`, name: `自建 ${i}`, group: 'custom' })),
    ];
    const { groups } = buildSubjectSections(many, '');

    expect([...defaultCollapsedCategories(groups, '')].sort()).toEqual(['我的學科', '數位乙級 C語言', '程式設計與數學'].sort());
    expect([...defaultCollapsedCategories(groups, 'dzb-3')].sort()).toEqual(['我的學科', '程式設計與數學'].sort());
  });
});

describe('flattenVisibleOptions', () => {
  const sections = buildSubjectSections(
    [cpp, python, { ...dzbBit, recentlyUsedAt: '2026-10-01T00:00:00.000Z' }, myQuad],
    '',
  );

  it('依畫面順序攤平（最近使用→各組），跳過收合的組，key 唯一', () => {
    const options = flattenVisibleOptions(sections, new Set(['我的學科']), '');

    expect(options.map(o => o.key)).toEqual([
      'recent:dzb-bit',
      '程式設計與數學:cpp',
      '程式設計與數學:python',
      '數位乙級 C語言:dzb-bit',
    ]);
  });

  it('搜尋中忽略收合狀態', () => {
    const searched = buildSubjectSections([cpp, myQuad], '二次');
    const options = flattenVisibleOptions(searched, new Set(['我的學科']), '二次');

    expect(options.map(o => o.subject.id)).toEqual(['db:1']);
  });
});

describe('suggestTitle', () => {
  it('名稱欄為空時帶入學科名', () => {
    expect(suggestTitle({ currentTitle: '', lastSuggested: '', subjectName: 'C++ 程式設計' })).toBe('C++ 程式設計');
    expect(suggestTitle({ currentTitle: '   ', lastSuggested: '', subjectName: '微積分' })).toBe('微積分');
  });

  it('名稱仍是上次自動帶入的值（老師沒改）時跟著換學科', () => {
    expect(suggestTitle({ currentTitle: 'C++ 程式設計', lastSuggested: 'C++ 程式設計', subjectName: '微積分' })).toBe('微積分');
  });

  it('老師已輸入自己的名稱就不覆蓋（回傳 null）', () => {
    expect(suggestTitle({ currentTitle: '一年甲班 迴圈', lastSuggested: '', subjectName: '微積分' })).toBeNull();
    expect(suggestTitle({ currentTitle: 'C++ 程式設計 期中', lastSuggested: 'C++ 程式設計', subjectName: '微積分' })).toBeNull();
  });
});

describe('findSimilarSubjects（生成前查重）', () => {
  const candidates: SimilarSubjectCandidate[] = [
    { ...cpp, searchText: '變數 迴圈 陣列 指標' },
    { ...python, knowledgePointNames: ['變數', '字典', '迴圈'], searchText: '變數 字典 迴圈 函式' },
    dzbPointer,
    dzbBit,
    { ...myQuad, sourceTopic: '國二二次函數', knowledgePointNames: ['頂點', '判別式'] },
    {
      id: 'db:9',
      name: '光合作用',
      group: 'custom',
      status: 'draft',
      sourceTopic: '光合作用',
      itemCount: 20,
      knowledgePointCount: 4,
      knowledgePointNames: ['葉綠體'],
      searchText: '光合作用 葉綠體',
    },
    {
      id: 'db:10',
      name: '細胞分裂',
      group: 'custom',
      status: 'published',
      archived: true,
      sourceTopic: '細胞分裂',
      itemCount: 15,
      knowledgePointCount: 3,
      knowledgePointNames: ['有絲分裂'],
      searchText: '細胞分裂 有絲分裂',
    },
  ];

  it('名稱完全相同排第一', () => {
    const found = findSimilarSubjects('二次函數', candidates);

    expect(found[0]?.subject.id).toBe('db:1');
    expect(found[0]?.score).toBe(100);
  });

  it('來源主題包含主題也提示（國二二次函數）', () => {
    const found = findSimilarSubjects('二次函數圖形', candidates);

    expect(found.map(f => f.subject.id)).toContain('db:1');
  });

  it('主題是既有學科的知識點時提示（指標 → 數位乙級｜指標與陣列）', () => {
    const found = findSimilarSubjects('指標', candidates);

    expect(found.map(f => f.subject.id)).toContain('dzb-pointer');
    expect(found.map(f => f.subject.id)).not.toContain('dzb-bit');
  });

  it('中英混寫多關鍵字全命中才提示（Python字典 → Python 入門）', () => {
    const found = findSimilarSubjects('Python字典', candidates);

    expect(found.map(f => f.subject.id)).toContain('python');
  });

  it('只差關鍵詞的不同單元不誤報：一次函數、UDP 傳輸、數位乙級位元運算不連到指標', () => {
    expect(findSimilarSubjects('一次函數', candidates).map(f => f.subject.id)).not.toContain('db:1');

    const udp = findSimilarSubjects('UDP 傳輸', [
      { id: 'tcp', name: 'TCP 傳輸', group: 'built-in', itemCount: 10, knowledgePointCount: 2, knowledgePointNames: [], searchText: 'TCP 三向交握' },
    ]);

    expect(udp).toEqual([]);

    const bit = findSimilarSubjects('數位乙級 位元運算', candidates);

    expect(bit.map(f => f.subject.id)).toContain('dzb-bit');
    expect(bit.map(f => f.subject.id)).not.toContain('dzb-pointer');
  });

  it('草稿與已封存的自建學科也會提示（標明狀態由 UI 處理）', () => {
    expect(findSimilarSubjects('光合作用', candidates)[0]?.subject.id).toBe('db:9');
    expect(findSimilarSubjects('細胞分裂', candidates)[0]?.subject.id).toBe('db:10');
  });

  it('同分時可用學科排在草稿前面；上限 5 筆；太短的主題不提示', () => {
    const many: SimilarSubjectCandidate[] = [
      { id: 'db:draft', name: '函數', group: 'custom', status: 'draft', itemCount: 1, knowledgePointCount: 1, knowledgePointNames: [], searchText: '' },
      { id: 'pub', name: '函數', group: 'built-in', itemCount: 1, knowledgePointCount: 1, knowledgePointNames: [], searchText: '' },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `s${i}`,
        name: `函數單元${i}`,
        group: 'built-in' as const,
        itemCount: 1,
        knowledgePointCount: 1,
        knowledgePointNames: [],
        searchText: '',
      })),
    ];
    const found = findSimilarSubjects('函數', many);

    expect(found).toHaveLength(5);
    expect(found[0]?.subject.id).toBe('pub');
    expect(findSimilarSubjects('函', candidates)).toEqual([]);
    expect(findSimilarSubjects('  ', candidates)).toEqual([]);
  });
});

describe('resolvePreselectedSubject / buildCreatePracticeHref', () => {
  it('id 在可用清單內才預選，無效或未指定回 undefined', () => {
    const subjects = [cpp, myQuad];

    expect(resolvePreselectedSubject(subjects, 'db:1')?.id).toBe('db:1');
    expect(resolvePreselectedSubject(subjects, 'db:999')).toBeUndefined();
    expect(resolvePreselectedSubject(subjects, undefined)).toBeUndefined();
    expect(resolvePreselectedSubject(subjects, '')).toBeUndefined();
  });

  it('連結帶 subject 參數並編碼', () => {
    expect(buildCreatePracticeHref('db:1')).toBe('/dashboard/adaptive?subject=db%3A1#create-practice');
  });
});

describe('filterManagedSubjects（學科管理搜尋）', () => {
  const managed = [
    { name: '二次函數', sourceTopic: '國二二次函數' },
    { name: 'Python 字典練習', sourceTopic: 'python dict' },
    { name: '光合作用', sourceTopic: '植物光合作用' },
  ];

  it('比對名稱與來源主題，忽略大小寫與空白', () => {
    expect(filterManagedSubjects(managed, '二次').map(s => s.name)).toEqual(['二次函數']);
    expect(filterManagedSubjects(managed, 'PYTHON').map(s => s.name)).toEqual(['Python 字典練習']);
    expect(filterManagedSubjects(managed, '植物').map(s => s.name)).toEqual(['光合作用']);
    expect(filterManagedSubjects(managed, '不存在')).toEqual([]);
    expect(filterManagedSubjects(managed, '  ')).toHaveLength(3);
  });
});
