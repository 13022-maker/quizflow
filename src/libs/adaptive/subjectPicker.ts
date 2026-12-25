/**
 * 學科選擇器的純邏輯（不依賴 React，可單元測試）
 * 給「適性學習 → 建立新練習」的學科選單與練習清單篩選共用：
 * 分組、搜尋正規化與比對、最近使用、description fallback、練習名稱自動帶入。
 */

/** listAvailableSubjects() 回傳給前端的單一學科（只含統計與名稱，不含題庫內容） */
export type AvailableSubject = {
  id: string;
  name: string;
  group: 'built-in' | 'custom';
  pinned: boolean;
  /** 內建學科的分類（如「數位乙級 C語言」）；自建學科不設 */
  category?: string;
  /** 一句話說明；自建學科沒有時由 server 端用 describeSubject() 組出 */
  description?: string;
  itemCount: number;
  knowledgePointCount: number;
  /** 前 5 個知識點名稱（預覽卡用） */
  knowledgePointNames: string[];
  /** 搜尋用文字：分類＋說明＋全部知識點名稱（已在 server 端串好，前端不需要完整圖譜） */
  searchText: string;
  /** 老師最近一次用這個學科建立練習的時間（ISO 字串）；沒用過則不設 */
  recentlyUsedAt?: string;
};

/** 內建學科未設 category 時的預設組名（既有 cpp／python／calculus） */
export const DEFAULT_BUILT_IN_CATEGORY = '程式設計與數學';
/** 老師自建學科的組名 */
export const CUSTOM_CATEGORY = '我的學科';
/** 學科總數超過此值時，選單預設收合各組（避免一打開就是一長串） */
export const COLLAPSE_THRESHOLD = 12;
/** 「最近使用」最多顯示幾個 */
export const RECENT_LIMIT = 3;

/**
 * 搜尋正規化：全形英數轉半形、轉小寫、移除空白與「｜」「|」
 * 讓「數位乙級 | 指標」「數位乙級｜指標」「乙級指標」都能互相比對。
 */
export function normalizeForSearch(text: string): string {
  // NFKC 會把全形英數、全形「｜」、全形空白轉成半形
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s|]/g, '');
}

/** 學科所屬分組名稱 */
export function subjectCategory(subject: Pick<AvailableSubject, 'group' | 'category'>): string {
  if (subject.group === 'custom') {
    return CUSTOM_CATEGORY;
  }
  return subject.category?.trim() || DEFAULT_BUILT_IN_CATEGORY;
}

/** 關鍵字是否命中：名稱、分組名、說明、知識點名稱（searchText） */
export function matchesQuery(
  subject: Pick<AvailableSubject, 'name' | 'group' | 'category' | 'description' | 'searchText'>,
  query: string,
): boolean {
  const keyword = normalizeForSearch(query);
  if (!keyword) {
    return true;
  }
  const haystack = normalizeForSearch(
    [subject.name, subjectCategory(subject), subject.description ?? '', subject.searchText].join(' '),
  );
  return haystack.includes(keyword);
}

/**
 * 學科一句話說明：有 description 直接用；
 * 否則用「主題：涵蓋 A、B、C 等 N 個知識點」組一句（自建學科常見）。
 */
export function describeSubject(input: {
  description?: string;
  sourceTopic?: string;
  knowledgePointNames: string[];
  knowledgePointCount: number;
}): string {
  const description = input.description?.trim();
  if (description) {
    return description;
  }
  const topic = input.sourceTopic?.trim() ?? '';
  const names = input.knowledgePointNames.slice(0, 3);
  if (names.length === 0) {
    return topic;
  }
  const more = input.knowledgePointCount > names.length ? '等' : '';
  const coverage = `涵蓋${names.join('、')}${more} ${input.knowledgePointCount} 個知識點`;
  return topic ? `${topic}：${coverage}` : coverage;
}

/** 依 recentlyUsedAt 新到舊取前 limit 個用過的學科 */
export function pickRecentSubjects<T extends Pick<AvailableSubject, 'recentlyUsedAt'>>(
  subjects: T[],
  limit = RECENT_LIMIT,
): T[] {
  return subjects
    .filter(s => s.recentlyUsedAt)
    .sort((a, b) => (b.recentlyUsedAt! > a.recentlyUsedAt! ? 1 : b.recentlyUsedAt! < a.recentlyUsedAt! ? -1 : 0))
    .slice(0, limit);
}

export type SubjectGroup<T> = { category: string; subjects: T[] };

/**
 * 組出選單內容：最近使用（搜尋時隱藏）＋依分類分組。
 * 內建分類依註冊順序（首次出現）排列，「我的學科」固定最後、釘選優先（其餘維持傳入順序）。
 */
export function buildSubjectSections<T extends AvailableSubject>(
  subjects: T[],
  query: string,
): { recent: T[]; groups: SubjectGroup<T>[] } {
  const searching = normalizeForSearch(query) !== '';
  const matched = subjects.filter(s => matchesQuery(s, query));

  const byCategory = new Map<string, T[]>();
  for (const s of matched) {
    const category = subjectCategory(s);
    if (!byCategory.has(category)) {
      byCategory.set(category, []);
    }
    byCategory.get(category)!.push(s);
  }

  const groups: SubjectGroup<T>[] = [];
  for (const [category, list] of byCategory) {
    if (category === CUSTOM_CATEGORY) {
      continue;
    }
    groups.push({ category, subjects: list });
  }
  const custom = byCategory.get(CUSTOM_CATEGORY);
  if (custom) {
    // 穩定排序：釘選在前，其餘維持原順序
    const sorted = [...custom.filter(s => s.pinned), ...custom.filter(s => !s.pinned)];
    groups.push({ category: CUSTOM_CATEGORY, subjects: sorted });
  }

  return { recent: searching ? [] : pickRecentSubjects(subjects), groups };
}

/** 預設收合哪些組：總數少就全展開；多則全收合，但保留目前選中學科所在的組 */
export function defaultCollapsedCategories<T extends AvailableSubject>(
  groups: SubjectGroup<T>[],
  selectedId: string,
): Set<string> {
  const total = groups.reduce((sum, g) => sum + g.subjects.length, 0);
  if (total <= COLLAPSE_THRESHOLD) {
    return new Set();
  }
  return new Set(
    groups
      .filter(g => !g.subjects.some(s => s.id === selectedId))
      .map(g => g.category),
  );
}

export type VisibleOption<T> = { key: string; subject: T };

/** 依畫面順序攤平可見選項（鍵盤上下鍵導覽用）；同一學科可能同時出現在「最近使用」與所屬組，用 key 區分 */
export function flattenVisibleOptions<T extends AvailableSubject>(
  sections: { recent: T[]; groups: SubjectGroup<T>[] },
  collapsed: Set<string>,
  query: string,
): VisibleOption<T>[] {
  const searching = normalizeForSearch(query) !== '';
  const options: VisibleOption<T>[] = sections.recent.map(s => ({ key: `recent:${s.id}`, subject: s }));
  for (const group of sections.groups) {
    if (!searching && collapsed.has(group.category)) {
      continue;
    }
    for (const s of group.subjects) {
      options.push({ key: `${group.category}:${s.id}`, subject: s });
    }
  }
  return options;
}

/**
 * 「生成新學科」查重用的候選學科：可用學科（已發佈）＋老師自己的草稿／已封存學科。
 * status/archived 讓提示卡能標明狀態；可用學科不設 status（視為 published）。
 */
export type SimilarSubjectCandidate = {
  id: string;
  name: string;
  group: 'built-in' | 'custom';
  category?: string;
  description?: string;
  /** 自建學科當初輸入的原始主題 */
  sourceTopic?: string;
  itemCount: number;
  knowledgePointCount: number;
  knowledgePointNames: string[];
  /** 分類＋說明＋知識點名稱等搜尋用文字 */
  searchText: string;
  status?: 'draft' | 'published';
  archived?: boolean;
  pinned?: boolean;
};

export type SimilarSubjectMatch<T> = {
  subject: T;
  /** 0~100，越高越像；只用來排序，不顯示給老師 */
  score: number;
  /** 命中的原因（顯示在提示卡上，如「名稱相同」「涵蓋此知識點」） */
  reason: string;
};

/** bigram Dice 相似度（短字串也算；與 questionDedup 的 stemSimilarity 不同，那邊短題幹直接回 0） */
function bigramSimilarity(a: string, b: string): number {
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 1;
  }
  if (a.length < 2 || b.length < 2) {
    return 0;
  }
  const grams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) {
      set.add(s.slice(i, i + 2));
    }
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  let intersection = 0;
  for (const gram of ga) {
    if (gb.has(gram)) {
      intersection += 1;
    }
  }
  return (2 * intersection) / (ga.size + gb.size);
}

/** 主題切成關鍵字 token（空白與常見標點分隔，至少 2 字才算） */
function topicTokens(topic: string): string[] {
  return topic
    .normalize('NFKC')
    .toLowerCase()
    // 中英混寫先在文字系統邊界切開：「Python字典」→ python＋字典、「TCP傳輸」→ tcp＋傳輸
    .replace(/([a-z0-9])([^\sa-z0-9])/g, '$1 $2')
    .replace(/([^\sa-z0-9])([a-z0-9])/g, '$1 $2')
    .split(/[\s|｜、，,／/：:；;（）()【】[\]{}<>《》「」『』"'’“”\-—_]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);
}

/**
 * 生成新學科前查重：老師輸入主題時，找出已有的相同／相似學科，提示可直接使用、不用重新生成。
 * 判定分級（保守，寧可漏報不要誤報）：
 * 100 名稱或來源主題完全相同；90 名稱/來源主題互相包含（短邊至少 2 字、長度比 ≥ 0.4）；
 * 85 整個主題出現在知識點/來源主題文字中；80 某個知識點名稱與主題相同或互相包含；
 * 75 主題拆出的多個關鍵字全部命中名稱/來源/知識點；70+ 名稱 bigram 相似度 ≥ 0.72。
 * 只差關鍵詞的不同單元（如「一次函數」vs「二次函數」相似度 0.67、「TCP 傳輸」vs「UDP 傳輸」）
 * 不會被提示。排序：分數高優先，同分可用（已發佈未封存）優先於草稿、封存。
 */
export function findSimilarSubjects<T extends SimilarSubjectCandidate>(
  topic: string,
  candidates: T[],
  limit = 5,
): SimilarSubjectMatch<T>[] {
  const topicNorm = normalizeForSearch(topic);
  if (topicNorm.length < 2) {
    return [];
  }
  const tokens = topicTokens(topic);

  const matches: SimilarSubjectMatch<T>[] = [];
  for (const subject of candidates) {
    const nameNorm = normalizeForSearch(subject.name);
    const sourceNorm = normalizeForSearch(subject.sourceTopic ?? '');
    const searchNorm = normalizeForSearch(subject.searchText);
    let score = 0;
    let reason = '';

    const consider = (value: number, why: string) => {
      if (value > score) {
        score = value;
        reason = why;
      }
    };

    if (nameNorm === topicNorm || (sourceNorm !== '' && sourceNorm === topicNorm)) {
      consider(100, nameNorm === topicNorm ? '名稱相同' : '來源主題相同');
    }

    for (const [text, label] of [[nameNorm, '名稱相近'], [sourceNorm, '來源主題相近']] as const) {
      if (!text) {
        continue;
      }
      const shorter = Math.min(text.length, topicNorm.length);
      const longer = Math.max(text.length, topicNorm.length);
      if (shorter >= 2 && shorter / longer >= 0.4 && (text.includes(topicNorm) || topicNorm.includes(text))) {
        consider(90, label);
      }
    }

    if (searchNorm.includes(topicNorm)) {
      consider(85, '涵蓋此主題或知識點');
    }

    for (const kp of subject.knowledgePointNames) {
      const kpNorm = normalizeForSearch(kp);
      if (kpNorm && (kpNorm === topicNorm || kpNorm.includes(topicNorm) || topicNorm.includes(kpNorm))) {
        consider(80, `涵蓋知識點「${kp}」`);
        break;
      }
    }

    if (tokens.length >= 2) {
      const haystack = [nameNorm, sourceNorm, searchNorm].join(' ');
      if (tokens.every(t => haystack.includes(normalizeForSearch(t)))) {
        consider(75, '關鍵字全部命中');
      }
    }

    const nameSimilarity = Math.max(
      bigramSimilarity(topicNorm, nameNorm),
      sourceNorm ? bigramSimilarity(topicNorm, sourceNorm) : 0,
    );
    if (nameSimilarity >= 0.72) {
      consider(Math.round(70 + nameSimilarity * 20), '名稱相近');
    }

    if (score > 0) {
      matches.push({ subject, score, reason });
    }
  }

  const usability = (s: SimilarSubjectCandidate) => (s.archived ? 0 : s.status === 'draft' ? 1 : 2);
  return matches
    .sort((a, b) => b.score - a.score || usability(b.subject) - usability(a.subject))
    .slice(0, limit);
}

/**
 * 解析 ?subject=<id> 預選參數：id 必須在可用學科清單內，否則回傳 undefined（忽略、不報錯）。
 * 與練習清單篩選共用同一參數：預選某學科的同時，清單也只顯示該學科的練習。
 */
export function resolvePreselectedSubject<T extends Pick<AvailableSubject, 'id'>>(
  subjects: T[],
  subjectParam: string | undefined,
): T | undefined {
  if (!subjectParam) {
    return undefined;
  }
  return subjects.find(s => s.id === subjectParam);
}

/** 建立練習預選連結（學科管理頁、生成查重提示卡共用） */
export function buildCreatePracticeHref(subjectId: string): string {
  return `/dashboard/adaptive?subject=${encodeURIComponent(subjectId)}#create-practice`;
}

/** 學科管理頁搜尋：比對名稱與來源主題（正規化後包含），空字串回傳全部 */
export function filterManagedSubjects<T extends { name: string; sourceTopic: string }>(
  subjects: T[],
  query: string,
): T[] {
  const keyword = normalizeForSearch(query);
  if (!keyword) {
    return subjects;
  }
  return subjects.filter(
    s => normalizeForSearch(s.name).includes(keyword)
      || normalizeForSearch(s.sourceTopic).includes(keyword),
  );
}

/**
 * 練習名稱自動帶入：名稱欄為空、或仍是上次自動帶入的值（老師沒改過）時回傳學科名；
 * 老師已輸入自己的名稱則回傳 null（不覆蓋）。
 */
export function suggestTitle(input: { currentTitle: string; lastSuggested: string; subjectName: string }): string | null {
  const current = input.currentTitle.trim();
  if (current === '' || (input.lastSuggested !== '' && current === input.lastSuggested.trim())) {
    return input.subjectName;
  }
  return null;
}
