/**
 * 班級診斷摘要（AI 教學深化第 3、4 件）— 純函式，無 DB 依賴。
 *
 * 老師每週 5 分鐘看四個訊號：知識點掌握率、完成率、被標記人數、教學建議。
 * 標記（疑似 AI 代答／秒答／leaveCount 異常）只是「值得抽問看一眼」的訊號，
 * 不判定作弊——秒答可能是真的會，離開可能是查生字或看講義。
 * 分層徽章同理只是「建議」，不貼永久標籤，學生可自己往上挑戰。
 */

import { leaveWarningLevel } from './leaveCount';

export type DiagnosisEntry = {
  knowledgeId: string;
  name: string;
  status: 'mastered' | 'learning' | 'locked';
  mastery: number; // 0~1；locked 時只是引擎初始值，不代表學生卡住
  attempts: number;
};

export type StudentDiagnosisInput = {
  diagnosis: DiagnosisEntry[];
  /** 疑似 AI 代答／秒答標記（aiSuspectReasons 非空） */
  aiFlagged?: boolean;
  /** 驗證模式累計離開次數 */
  leaveCount?: number;
};

export type KnowledgeSummary = {
  knowledgeId: string;
  name: string;
  /** 已開始（非 locked）學生的平均掌握率；無人開始時為 null */
  avgMastery: number | null;
  startedCount: number;
  masteredCount: number;
  learningCount: number;
  lockedCount: number;
};

/** if-then 教學建議：依最低知識點平均掌握率決定 */
export type TeachingAdvice = 'no_data' | 'reteach' | 'peer_teaching' | 'challenge';

export type ClassDiagnosisSummary = {
  totalStudents: number;
  /** 已開始作答（任一知識點 attempts > 0）人數 */
  startedCount: number;
  /** 全部知識點皆已精熟人數 */
  masteredAllCount: number;
  knowledge: KnowledgeSummary[];
  /** 平均掌握率最低的知識點（無人開始任何知識點時為 null） */
  weakest: KnowledgeSummary | null;
  /** 被標記人數（AI 標記或 leaveCount 達 danger 的聯集，同一人不重複計） */
  flaggedCount: number;
  aiFlaggedCount: number;
  leaveFlaggedCount: number;
  advice: TeachingAdvice;
};

/** leaveCount 達 danger（3+ 次）才算異常標記，1–2 次只是警告不列入 */
export function isLeaveFlagged(leaveCount: number | undefined): boolean {
  return leaveWarningLevel(leaveCount ?? 0) === 'danger';
}

export function summarizeClassDiagnosis(
  students: StudentDiagnosisInput[],
): ClassDiagnosisSummary {
  // 知識點欄位以第一位學生的診斷排序為準（引擎已按學習路徑排序）
  const columns = students[0]?.diagnosis ?? [];
  const knowledge: KnowledgeSummary[] = columns.map((col) => {
    let masterySum = 0;
    let startedCount = 0;
    let masteredCount = 0;
    let learningCount = 0;
    let lockedCount = 0;
    for (const s of students) {
      const d = s.diagnosis.find(x => x.knowledgeId === col.knowledgeId);
      if (!d) {
        continue;
      }
      if (d.status === 'locked') {
        lockedCount += 1;
      } else {
        // locked 的 mastery 是初始值，納入平均會誤判全班卡住，故只算已開始者
        startedCount += 1;
        masterySum += d.mastery;
        if (d.status === 'mastered') {
          masteredCount += 1;
        } else {
          learningCount += 1;
        }
      }
    }
    return {
      knowledgeId: col.knowledgeId,
      name: col.name,
      avgMastery: startedCount > 0 ? masterySum / startedCount : null,
      startedCount,
      masteredCount,
      learningCount,
      lockedCount,
    };
  });

  const weakest = knowledge
    .filter((k): k is KnowledgeSummary & { avgMastery: number } => k.avgMastery !== null)
    .sort((a, b) => a.avgMastery - b.avgMastery)[0] ?? null;

  const advice: TeachingAdvice = weakest === null
    ? 'no_data'
    : weakest.avgMastery < 0.5
      ? 'reteach' // <50%：全班重講 10 分鐘，換例子
      : weakest.avgMastery <= 0.8
        ? 'peer_teaching' // 50–80%：小組互教，老師巡視抽問
        : 'challenge'; // >80%：進填充／變體挑戰

  let aiFlaggedCount = 0;
  let leaveFlaggedCount = 0;
  let flaggedCount = 0;
  for (const s of students) {
    const ai = s.aiFlagged === true;
    const leave = isLeaveFlagged(s.leaveCount);
    if (ai) {
      aiFlaggedCount += 1;
    }
    if (leave) {
      leaveFlaggedCount += 1;
    }
    if (ai || leave) {
      flaggedCount += 1;
    }
  }

  return {
    totalStudents: students.length,
    startedCount: students.filter(s => s.diagnosis.some(d => d.attempts > 0)).length,
    masteredAllCount: students.filter(
      s => s.diagnosis.length > 0 && s.diagnosis.every(d => d.status === 'mastered'),
    ).length,
    knowledge,
    weakest,
    flaggedCount,
    aiFlaggedCount,
    leaveFlaggedCount,
    advice,
  };
}

/**
 * 個人化分層建議（第 4 件）：依目前掌握度給 A 鷹架／B 標準／C 挑戰建議。
 * 只是當下建議、不是標籤：全部精熟 → C；已開始但有知識點掌握率 < 50% → A；
 * 其餘（含尚未開始）→ B 標準版起步。
 */
export type SuggestedTier = 'A' | 'B' | 'C';

export function suggestTier(diagnosis: DiagnosisEntry[]): SuggestedTier {
  if (diagnosis.length > 0 && diagnosis.every(d => d.status === 'mastered')) {
    return 'C';
  }
  const struggling = diagnosis.some(d => d.status !== 'locked' && d.mastery < 0.5);
  return struggling ? 'A' : 'B';
}

/**
 * 抽問名單一鍵產生（第 3 件的收尾）：把診斷卡的「被標記 N 人」變成
 * 老師巡視時直接照著問的名單，不用自己掃全班表格找徽章。
 * 入選理由：AI 標記、leaveCount 異常（3+ 次）、或已開始但有知識點
 * 掌握率 < 50%（卡關，需要老師過去看一眼）。理由只是抽問訊號，
 * 不判定作弊；每人附最弱知識點當提問焦點，問過程不問答案。
 */
export type SpotCheckReason = 'ai_flag' | 'leave_flag' | 'struggling';

export type SpotCheckCandidate = StudentDiagnosisInput & {
  studentKey: string;
  displayName: string;
};

export type SpotCheckItem = {
  studentKey: string;
  displayName: string;
  reasons: SpotCheckReason[];
  /** 已開始知識點中掌握率最低者（提問焦點）；尚未開始任何知識點時為 null */
  weakestKnowledgeName: string | null;
  weakestMastery: number | null;
  tier: SuggestedTier;
};

export function buildSpotCheckList(
  students: SpotCheckCandidate[],
  limit = 8,
): SpotCheckItem[] {
  const items: (SpotCheckItem & { priority: number })[] = [];
  for (const s of students) {
    const ai = s.aiFlagged === true;
    const leave = isLeaveFlagged(s.leaveCount);
    const started = s.diagnosis.filter(d => d.status !== 'locked');
    const weakest = started.length > 0
      ? [...started].sort((a, b) => a.mastery - b.mastery)[0] ?? null
      : null;
    const struggling = weakest !== null && weakest.mastery < 0.5;
    if (!ai && !leave && !struggling) {
      continue;
    }
    const reasons: SpotCheckReason[] = [
      ...(ai ? ['ai_flag' as const] : []),
      ...(leave ? ['leave_flag' as const] : []),
      ...(struggling ? ['struggling' as const] : []),
    ];
    // 優先序：雙標記先問，其次 AI 標記、離開異常，最後純卡關
    const priority = ai && leave ? 0 : ai ? 1 : leave ? 2 : 3;
    items.push({
      studentKey: s.studentKey,
      displayName: s.displayName,
      reasons,
      weakestKnowledgeName: weakest?.name ?? null,
      weakestMastery: weakest?.mastery ?? null,
      tier: suggestTier(s.diagnosis),
      priority,
    });
  }
  return items
    .sort((a, b) =>
      a.priority - b.priority
      || (a.weakestMastery ?? 1) - (b.weakestMastery ?? 1)
      || a.displayName.localeCompare(b.displayName))
    .slice(0, Math.max(0, limit))
    .map(({ priority: _priority, ...item }) => item);
}
