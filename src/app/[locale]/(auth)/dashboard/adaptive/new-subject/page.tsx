import Link from 'next/link';

import { listAvailableSubjects, listMySubjectsForManagement } from '@/actions/adaptiveActions';
import { DB_SUBJECT_PREFIX } from '@/libs/adaptive/service';
import type { SimilarSubjectCandidate } from '@/libs/adaptive/subjectPicker';

import { NewSubjectForm } from './NewSubjectForm';

export const dynamic = 'force-dynamic';

/**
 * 生成前查重的候選清單：可用學科（內建＋已發佈自建）＋老師自己的草稿／已封存學科。
 * 草稿/封存也要提示，避免老師不知道自己其實生成過、又重複生成一份。
 * 查不到（未登入等）就回空清單，表單照常可用，生成 action 會自己擋。
 */
async function loadExistingSubjects(): Promise<SimilarSubjectCandidate[]> {
  try {
    const [available, mine] = await Promise.all([
      listAvailableSubjects(),
      listMySubjectsForManagement(),
    ]);
    const unavailableMine = mine
      .filter(s => !(s.status === 'published' && s.archivedAt === null))
      .map((s): SimilarSubjectCandidate => ({
        id: `${DB_SUBJECT_PREFIX}${s.id}`,
        name: s.name,
        group: 'custom',
        sourceTopic: s.sourceTopic,
        itemCount: s.itemCount,
        knowledgePointCount: s.knowledgeCount,
        knowledgePointNames: [],
        searchText: s.sourceTopic,
        status: s.status,
        archived: s.archivedAt !== null,
        pinned: s.pinned,
      }));
    return [
      ...available.map((s): SimilarSubjectCandidate => ({ ...s, status: 'published' })),
      ...unavailableMine,
    ];
  } catch {
    return [];
  }
}

/** AI 生成學科 — 老師輸入單元主題（可選附教材），Claude 生成知識圖譜＋題庫 */
export default async function NewSubjectPage() {
  // YOUTUBE_API_KEY 是否存在的判斷留在伺服器端，只有 boolean 跨到 client component
  const youtubeSearchEnabled = Boolean(process.env.YOUTUBE_API_KEY);
  const existingSubjects = await loadExistingSubjects();

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <div className="mb-1 flex items-center justify-between">
        <h1 className="text-xl font-bold">✨ AI 生成學科</h1>
        <Link href="/dashboard/adaptive" className="text-sm text-muted-foreground hover:underline">
          ← 回適性學習
        </Link>
      </div>
      <p className="mb-6 text-sm text-muted-foreground">
        輸入單元主題，AI 會自動規劃 3～5 個知識點（含前置依賴）與每點 5～8 題單選題。
        生成後可直接用來建立練習。若已有相似學科，輸入主題時會提示你直接使用，不用重新生成。
      </p>
      <NewSubjectForm youtubeSearchEnabled={youtubeSearchEnabled} existingSubjects={existingSubjects} />
    </div>
  );
}
