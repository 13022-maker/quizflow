/**
 * AdaptiveService — 適性學習的服務單例（每個「適性練習」一個實例）
 * 組裝「BKT 引擎＋導師層＋Drizzle 儲存」；globalThis 快取跨請求／熱重載共用。
 * 導師層的卡關計數、待讀課文、提示層數都存在資料庫（adaptive_student_state.tutor_state），
 * 每個請求重新讀取，Vercel 多台機器之間一致。AI 變化題存在 adaptive_item_variant，
 * 每次取得服務時增量同步進引擎題庫。
 * 學習事件 sink：非同步寫入 adaptive_event 表（失敗只記 log，不中斷教學流程）。
 */
import { eq } from 'drizzle-orm';

import { db } from '@/libs/DB';
import { Env } from '@/libs/Env';
import {
  adaptiveEventSchema,
  adaptivePracticeSchema,
  adaptiveSubjectSchema,
} from '@/models/Schema';

import { ClaudeTutorProvider } from './claude-provider';
import { AdaptiveEngine, type Item } from './engine';
import { generateConceptHint, generateVariantItem } from './itemAssist';
import { DrizzleAdaptiveRepository, DrizzleTutorStateStore, DrizzleVariantRepository } from './repository';
import { getSubject, type Subject } from './subjects';
import {
  BloomTutorLayer,
  type LearningEvent,
  type NextStep,
  TemplateTutorProvider,
  type TutorProvider,
} from './tutor';
import { createVariantSource, type PracticeVariantSource } from './variants';

export type AdaptiveService = {
  subject: Subject;
  engine: AdaptiveEngine;
  layer: BloomTutorLayer;
  repo: DrizzleAdaptiveRepository;
  tutorStore: DrizzleTutorStateStore;
  variants: PracticeVariantSource;
  /** 依題目 id 查題（含變化題；本機找不到時先同步資料庫的變化題再找一次） */
  findItem: (itemId: string) => Promise<Item | undefined>;
};

/** 學習事件 → adaptive_event 資料列（fire-and-forget，姓名查 state 表反正規化存入） */
function makeLogSink(practiceId: number, repo: DrizzleAdaptiveRepository) {
  return (event: LearningEvent): void => {
    void (async () => {
      try {
        const names = await repo.getDisplayNames();
        await db.insert(adaptiveEventSchema).values({
          practiceId,
          studentKey: event.studentId,
          displayName: names.get(event.studentId) ?? event.studentId,
          eventType: event.eventType,
          knowledgeId: event.knowledgeId ?? null,
          detail: event.detail ?? null,
        });
      } catch (error) {
        console.error(`[adaptive] 學習事件寫入失敗：${(error as Error).message}`);
      }
    })();
  };
}

/** 自建學科的 subjectId 前綴：practice.subject_id 存 "db:<adaptive_subject.id>" */
export const DB_SUBJECT_PREFIX = 'db:';

/**
 * 解析學科：內建（cpp/python/calculus，程式碼 registry）或
 * 老師自建（"db:<id>"，從 adaptive_subject 表載入 AI 生成的內容）。
 */
export async function resolveSubject(subjectId: string): Promise<Subject> {
  if (!subjectId.startsWith(DB_SUBJECT_PREFIX)) {
    return getSubject(subjectId); // 內建學科；不存在會丟出含可用清單的錯誤
  }
  const id = Number(subjectId.slice(DB_SUBJECT_PREFIX.length));
  if (!Number.isInteger(id)) {
    throw new TypeError(`學科不存在：${subjectId}`);
  }
  const [row] = await db
    .select()
    .from(adaptiveSubjectSchema)
    .where(eq(adaptiveSubjectSchema.id, id));
  if (!row) {
    throw new Error(`學科不存在：${subjectId}`);
  }
  return {
    id: subjectId,
    name: row.name,
    graph: row.graph,
    itemBank: row.itemBank,
    tutor: row.tutor,
  };
}

function createService(practiceId: number, subject: Subject): AdaptiveService {
  const repo = new DrizzleAdaptiveRepository(practiceId);
  const engine = new AdaptiveEngine(subject.graph, subject.itemBank, repo);

  // 有 Claude 金鑰用 LLM 生成課文與即答，否則離線模板（教學流程不中斷）
  const base: TutorProvider = Env.ANTHROPIC_API_KEY
    ? new ClaudeTutorProvider(subject)
    : new TemplateTutorProvider();
  // 變化題與觀念提示走 generateAIText（學生端＝Gemini），不需要 Claude 金鑰；
  // 失敗時回 null，導師層會改用模板提示／判定卡關請老師協助
  const tutor: TutorProvider = {
    generateLesson: (evidence, onDelta) => base.generateLesson(evidence, onDelta),
    answerAnnotation: context => base.answerAnnotation(context),
    generateVariant: async (source, node, existingPrompts) => {
      const variant = await generateVariantItem(subject, source, node, existingPrompts);
      return variant ? { ...variant, id: 'pending' } : null; // id 由資料庫產生後再換掉
    },
    generateHint: (item, node) => generateConceptHint(subject, item, node),
  };

  const tutorStore = new DrizzleTutorStateStore(practiceId);
  const variants = createVariantSource({
    engine,
    graph: subject.graph,
    tutor,
    store: new DrizzleVariantRepository(practiceId),
  });

  const layer = new BloomTutorLayer(
    engine,
    subject.graph,
    subject.itemBank,
    tutor,
    makeLogSink(practiceId, repo),
    { store: tutorStore, variants },
  );

  return {
    subject,
    engine,
    layer,
    repo,
    tutorStore,
    variants,
    findItem: async (itemId) => {
      const found = engine.findItem(itemId);
      if (found) {
        return found;
      }
      await variants.sync(); // 可能是別台機器剛產生的變化題
      return engine.findItem(itemId);
    },
  };
}

// globalThis 快取：dev 熱重載與多個 route module 之間共用同一組實例
const globalStore = globalThis as unknown as {
  __adaptiveServices?: Map<number, AdaptiveService>;
};

/** 取得指定練習的服務單例（key = practiceId；subjectId 來自 practice 資料列） */
export async function getAdaptiveService(
  practiceId: number,
  subjectId: string,
): Promise<AdaptiveService> {
  globalStore.__adaptiveServices ??= new Map();
  let service = globalStore.__adaptiveServices.get(practiceId);
  if (!service) {
    const subject = await resolveSubject(subjectId); // 自建學科需查表（一次後進快取）
    service = createService(practiceId, subject);
    globalStore.__adaptiveServices.set(practiceId, service);
  }
  // 增量同步變化題（只查新增的資料列；失敗不影響派題）
  await service.variants.sync().catch(error =>
    console.error(`[adaptive] 變化題同步失敗：${(error as Error).message}`));
  return service;
}

/**
 * 學生端入口：以分享碼（accessCode，8 碼隨機）查練習並取得服務。
 * 學生 API 一律走分享碼而非流水號 id，防止循序猜測別班的練習。
 */
export async function getServiceByCode(code: string) {
  const rows = await db
    .select()
    .from(adaptivePracticeSchema)
    .where(eq(adaptivePracticeSchema.accessCode, code));
  const practice = rows[0];
  if (!practice) {
    throw new Error(`練習不存在：${code}`);
  }
  return { practice, service: await getAdaptiveService(practice.id, practice.subjectId) };
}

/** 統一的錯誤轉 HTTP 回應：依錯誤訊息分類狀態碼（學生端公開 API 用） */
export function toErrorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[adaptive-api] ${new Date().toISOString()} ${message}`);
  const status = message.includes('不存在')
    ? 404 // 練習 / 學生 / 題目不存在
    : message.includes('沒有進行中的課文') || message.includes('不是目前派給你的題目')
      ? 409 // 狀態衝突：沒有課文卻要提問或完成閱讀；對非目前題目要提示
      : 400;
  return Response.json({ error: message }, { status });
}

/**
 * 派題結果的「前端安全版」：剝除正確答案與解析後才回傳。
 * 判對錯一律在伺服器端做——否則學生開瀏覽器開發者工具就能直接看到答案。
 */
export function toClientStep(step: NextStep): NextStep {
  if (step.type !== 'item') {
    return step;
  }
  const { answerIndex: _answer, explanation: _explain, ...safeItem } = step.dispatch.item;
  return {
    ...step,
    // 剝除後缺 answerIndex 欄位，但這正是本函式的目的，故斷言回 Item
    dispatch: { ...step.dispatch, item: safeItem as typeof step.dispatch.item },
  };
}
