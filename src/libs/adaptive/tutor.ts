/**
 * ============================================================================
 * Bloom 式導師介入層 (Bloom Tutor Layer)
 * ============================================================================
 * 結合 https://github.com/Li-Evan/Bloom 的核心教學功能到適性派題引擎：
 *
 *   Bloom 概念                    →  本層對應實作
 *   ─────────────────────────────────────────────────────────────
 *   自適應課文（針對薄弱點客製）    →  卡關偵測 + RemedialLesson 補強課文
 *   劃線問答會話（即問即答、可追問） →  askAnnotation() 即時回答，並餵入下次課文生成
 *   思考題（間隔檢索）             →  課文附思考題，開頭複盤上次錯題
 *   「我讀完了」→ 生成下一篇        →  completeLesson() → BKT 學習轉移 → 回到派題
 *   LearningEvent 學習事件         →  learning-log.jsonl（JSONL 格式，同 Bloom）
 *   掌握學習法（精熟才推進）        →  沿用引擎的精熟門檻與知識點鎖定
 *
 * 分層架構：
 *   AdaptiveEngine（診斷：卡在哪個知識點、錯哪些題）
 *        ↑ 唯讀快照 / 學習轉移
 *   BloomTutorLayer（介入：卡關時派補強課文，而不是無限降低題目難度）
 *        → TutorProvider（課文生成：MVP 用模板；正式版換成 LLM 或 Bloom 後端 API）
 *
 * 執行方式：node bloom-tutor.ts
 * ============================================================================
 */

import {
  type AdaptiveEngine,
  clamp,
  type DispatchResult,
  type Item,
  type ItemBank,
  type KnowledgeGraph,
  type KnowledgeNode,
} from './engine';

// ============================================================================
// 第一部分：資料結構
// ============================================================================

/** 導師層參數：集中管理，方便校準 */
export const TUTOR_CONFIG = {
  STRUGGLE_WRONG_STREAK: 2, // 同一知識點連續答錯 N 題 → 判定卡關，介入補強課文
  // 對錯交替的學生永遠湊不到「連錯 2 題」：同一知識點作答這麼多題仍未精熟，也派補強課文
  LESSON_AFTER_ATTEMPTS: 6,
  // 同一知識點累計作答這麼多題仍未精熟（課文也讀過了）→ 停止派題、標記卡關請老師協助
  STUCK_MAX_ATTEMPTS: 12,
  HISTORY_LENGTH: 12, // 每個知識點保留最近幾題的對錯（老師端顯示「對錯交替」用）
  LESSON_BASE_TRANSIT: 0.2, // 讀完補強課文的基礎學習轉移率（BKT 的 P(T)，無證據版）
  LESSON_ANNOTATION_BONUS: 0.02, // 每提出一條劃線提問（有問有答 = 更深入），轉移率加成
  LESSON_MAX_TRANSIT: 0.3, // 單篇課文轉移率上限
} as const;

/** 卡關證據：交給 TutorProvider 客製課文的完整上下文（對應 Bloom「讀懂你的理解程度」） */
export type StruggleEvidence = {
  node: KnowledgeNode; // 卡關的知識點
  mastery: number; // 當前精熟度機率
  wrongItems: Item[]; // 本次卡關期間答錯的題目（課文要針對這些點補強）
  totalHintsUsed: number; // 期間累計使用的提示次數
  previousAnnotations: string[]; // 上一篇課文的劃線提問（若同一知識點二度卡關）
};

/** 補強課文：對應 Bloom 的 Lesson（number/content/思考題） */
export type RemedialLesson = {
  knowledgeId: string;
  title: string;
  content: string; // Markdown 課文內容
  thoughtQuestions: string[]; // 思考題（Bloom 的間隔檢索：下次作答前先複盤）
  videoRef?: { videoId: string; startSec: number; endSec: number }; // YouTube 匯入學科才有值：對應的來源影片關鍵片段，前端顯示「重看關鍵片段」用
};

/** 一輪劃線問答：劃了哪段、問了什麼、導師答了什麼 */
export type AnnotationExchange = {
  highlightedText: string; // 學生劃線的課文片段
  question: string; // 學生的提問
  answer: string; // 導師的即時回答
};

/** 劃線提問的完整上下文（比照 Bloom：整篇課文 + 劃線段落 + 本會話對話歷史） */
export type AnnotationContext = {
  lesson: RemedialLesson; // 正在閱讀的課文全文
  highlightedText: string; // 本次劃線的段落
  question: string; // 本次提問
  history: AnnotationExchange[]; // 同一篇課文內先前的問答（支援多輪追問）
};

/**
 * 導師介面：MVP 內建模板版（零依賴）。
 * 正式版替換點——實作同一介面即可無痛切換：
 *   - LLM 版：呼叫 Claude API（見 claude-tutor-provider.ts）
 *   - Bloom 後端版：POST http://localhost:8000/api/courses/{id}/lessons
 */
export type TutorProvider = {
  /**
   * 卡關時生成補強課文。
   * onDelta（可選）：生成過程中逐段回呼課文文字，供前端串流顯示
   * （Bloom 的「流式生成」——學生即時看導師寫課文，不用乾等）
   */
  generateLesson: (
    evidence: StruggleEvidence,
    onDelta?: (text: string) => void
  ) => Promise<RemedialLesson>;
  /** 劃線提問的即時回答（Bloom 的劃線問答會話） */
  answerAnnotation: (context: AnnotationContext) => Promise<string>;
  /**
   * （選填）產生同概念變化題：同一知識點、同難度、換數字或換情境，答案不能和來源題相同。
   * 回傳 null 代表產生不了（模板版沒有這個能力）。
   */
  generateVariant?: (source: Item, node: KnowledgeNode, existingPrompts: string[]) => Promise<Item | null>;
  /** （選填）產生第 1 層觀念提示（不可洩漏答案）；回傳 null 時改用模板提示 */
  generateHint?: (item: Item, node: KnowledgeNode) => Promise<string | null>;
};

/** getNextStep 的回傳：派題、派課文、或課程完成 */
export type NextStep =
  | { type: 'item'; dispatch: DispatchResult }
  | { type: 'lesson'; lesson: RemedialLesson }
  | { type: 'stuck'; knowledgeId: string; knowledgeName: string; reason: StuckReason }
  | { type: 'completed' };

/**
 * 卡關原因（停止派題、通知老師）：
 *   - no_progress：同一知識點作答很多題仍未精熟（例如對錯交替），讀過補強課文也沒起色
 *   - pool_exhausted：題目都做過了、也產生不出新的變化題，再派只會重複看過答案的題
 */
export type StuckReason = 'no_progress' | 'pool_exhausted';

/** 看提示的回應：第幾層、提示文字、被刪去的錯誤選項 */
export type HintResult = {
  level: number; // 目前已看到第幾層（1 起算）
  maxLevel: number; // 這題最多幾層
  text: string; // 第 1 層的觀念提示（之後每層沿用）
  eliminatedIndices: number[]; // 已刪去的錯誤選項索引（第 2 層起每層刪一個，至少留 2 個選項）
};

/** 學習事件（對應 Bloom 的 LearningEvent 資料表），以 JSONL 追加寫入日誌 */
export type LearningEvent = {
  date: string; // ISO 日期（Bloom 相容欄位）
  at: string; // 完整 ISO 時間戳（儀表板時間軸用）
  studentId: string;
  eventType:
    | 'remedial_lesson_dispatched'
    | 'annotation_added'
    | 'lesson_completed'
    | 'knowledge_mastered'
    | 'course_completed'
    | 'student_stuck'
    | 'stuck_released';
  knowledgeId?: string;
  detail?: string;
};

/**
 * 單一學生對單一知識點的「卡關回合」追蹤狀態（可 JSON 序列化，存進資料庫）
 * 舊版存在記憶體 Map，Vercel 多台機器／冷啟動就會遺失，補強課文可能永遠不觸發。
 */
export type StruggleEpisode = {
  wrongStreak: number; // 連續答錯計數（答對即歸零）
  wrongItemIds: string[]; // 本回合答錯的題目 id
  hintsUsed: number; // 本回合累計提示次數
  lastAnnotations: string[]; // 上一篇補強課文收到的劃線提問
  attempts: number; // 本知識點累計作答（精熟或老師解除卡關時歸零）
  attemptsSinceLesson: number; // 上一篇課文讀完後的作答數
  lessonsGiven: number; // 本知識點派過幾篇補強課文
  recentResults: boolean[]; // 最近幾題的對錯（老師端顯示用）
  stuck: { reason: StuckReason; at: string } | null; // 卡關標記（老師解除前不再派題）
};

/** 進行中的提示狀態（只對目前派出的那一題有效） */
export type HintState = {
  itemId: string;
  level: number;
  text: string;
  eliminatedIndices: number[];
};

/** 一位學生的導師層狀態（整包存在 adaptive_student_state.tutor_state JSONB） */
export type TutorState = {
  episodes: Record<string, StruggleEpisode>; // key = 知識點 id
  pendingLesson: { lesson: RemedialLesson; dialog: AnnotationExchange[]; dispatchedAt: string } | null;
  lastLessonCompletedAt: string | null; // 上一篇課文讀完的時間（「已讀」狀態）
  currentItemId: string | null; // 最近一次派出的題目（提示 API 只接受這一題）
  hint: HintState | null;
};

export function emptyTutorState(): TutorState {
  return { episodes: {}, pendingLesson: null, lastLessonCompletedAt: null, currentItemId: null, hint: null };
}

/** 把資料庫讀出的 JSON（可能是舊資料的 {} 或缺欄位）整理成完整 TutorState */
export function normalizeTutorState(raw: unknown): TutorState {
  const base = emptyTutorState();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const r = raw as Partial<TutorState>;
  const episodes: Record<string, StruggleEpisode> = {};
  for (const [k, ep] of Object.entries(r.episodes ?? {})) {
    episodes[k] = { ...newEpisode(), ...ep };
  }
  return {
    episodes,
    pendingLesson: r.pendingLesson ?? null,
    lastLessonCompletedAt: r.lastLessonCompletedAt ?? null,
    currentItemId: r.currentItemId ?? null,
    hint: r.hint ?? null,
  };
}

export function newEpisode(): StruggleEpisode {
  return {
    wrongStreak: 0,
    wrongItemIds: [],
    hintsUsed: 0,
    lastAnnotations: [],
    attempts: 0,
    attemptsSinceLesson: 0,
    lessonsGiven: 0,
    recentResults: [],
    stuck: null,
  };
}

/** 導師層狀態儲存介面（QuizFlow 用 Drizzle 實作；測試用記憶體版） */
export type TutorStateStore = {
  get: (studentId: string) => Promise<TutorState>;
  save: (studentId: string, state: TutorState) => Promise<void>;
};

/** 記憶體版（單元測試／CLI 用；正式環境請用資料庫版） */
export class InMemoryTutorStateStore implements TutorStateStore {
  private states = new Map<string, string>(); // 存 JSON 字串，模擬資料庫序列化

  async get(studentId: string): Promise<TutorState> {
    const raw = this.states.get(studentId);
    return normalizeTutorState(raw ? JSON.parse(raw) : null);
  }

  async save(studentId: string, state: TutorState): Promise<void> {
    this.states.set(studentId, JSON.stringify(state));
  }
}

/**
 * 變化題來源：題目做完仍未精熟時，補一題「同概念、換數字／換情境」的新題。
 * 回傳 true 代表引擎題庫已有新題可派（可能是別的同學先前產生的變化題）。
 */
export type VariantSource = {
  ensureFreshItem: (studentId: string, knowledgeId: string, sourceItem: Item) => Promise<boolean>;
};

/** 第 1 層提示的模板（AI 不可用或產生的提示不合格時使用） */
export function templateHint(node: KnowledgeNode): string {
  return `這題考的是「${node.name}」。先回想這個觀念的關鍵規則，再逐一檢查每個選項是否符合，不確定的先刪掉明顯不對的。`;
}

// ============================================================================
// 第二部分：模板版課文生成器（TutorProvider 的 MVP 實作）
// ============================================================================

/**
 * 模板版導師：用確定性模板組出課文骨架。
 * 課文結構完全比照 Bloom：複盤上次的坑 → 重點講解 → 思考題。
 */
export class TemplateTutorProvider implements TutorProvider {
  async generateLesson(
    evidence: StruggleEvidence,
    onDelta?: (text: string) => void,
  ): Promise<RemedialLesson> {
    const { node, mastery, wrongItems, totalHintsUsed, previousAnnotations } = evidence;

    // 段落一：複盤錯題（Bloom 的「思考題複盤」精神——先面對上次的坑）
    const reviewSection = wrongItems
      .map(it => `- 你在「${it.prompt}」（難度 ${it.difficulty.toFixed(1)}）答錯了`)
      .join('\n');

    // 段落二：若學生上次讀課文時有劃線提問，本篇開頭先回應（Bloom 的批注解答）
    const annotationSection
      = previousAnnotations.length > 0
        ? `\n## 回應你上次的提問\n${
          previousAnnotations.map(q => `> ❓ ${q}\n>\n> 這個問題問得好，本篇會特別針對它展開。`).join('\n\n')}`
        : '';

    // 段落三：依精熟度決定講解起點（精熟度越低，起點越基礎）
    const depthNote
      = mastery < 0.2
        ? '我們從最基礎的觀念重新建立，一步一步來。'
        : '你已有部分基礎，我們針對誤解的環節精準修補。';

    const content = [
      `# 補強課文：${node.name}`,
      ``,
      `## 先看看你卡在哪`,
      reviewSection,
      totalHintsUsed > 0 ? `\n（期間你使用了 ${totalHintsUsed} 次提示——別擔心，這正是導師存在的意義）` : ``,
      annotationSection,
      ``,
      `## 本篇目標`,
      depthNote,
      ``,
      `## 重點講解`,
      `（模板版佔位：正式版由 LLM 依上方錯題證據，生成針對「${node.name}」`,
      `誤解點的完整講解，含範例程式碼與逐步推導。）`,
      ``,
      `讀課文時，任何看不懂的句子都可以「劃線提問」，我會即時回答，`,
      `你的提問也會讓下一篇課文更貼近你的需要。`,
    ].join('\n');

    onDelta?.(content); // 模板版沒有真串流：一次回呼完整內容（模擬串流結束）

    return {
      knowledgeId: node.id,
      title: `補強課文：${node.name}`,
      content,
      // 思考題：下次作答前先自我檢核（Bloom 的間隔檢索）
      thoughtQuestions: [
        `用自己的話說明「${node.name}」的核心觀念是什麼？`,
        `回頭看你答錯的第一題，現在你會怎麼解？`,
      ],
    };
  }

  /** 模板版即時回答：確定性佔位文字（正式版由 LLM 依課文與劃線段落作答） */
  async answerAnnotation(context: AnnotationContext): Promise<string> {
    const followUpNote
      = context.history.length > 0
        ? `這是你在本篇課文的第 ${context.history.length + 1} 個問題，問得越多代表讀得越深入。`
        : '';
    return (
      `（模板版佔位）你劃線的「${context.highlightedText}」確實是關鍵段落。`
      + `${followUpNote}建議先回頭對照課文「重點講解」一節逐步推導一次；`
      + `你的這個提問已被記錄，下一篇課文會針對它展開。`
    );
  }
}

// ============================================================================
// 第三部分：Bloom 導師介入層
// ============================================================================

/** BloomTutorLayer 的選填相依：狀態儲存與變化題來源 */
export type BloomTutorOptions = {
  store?: TutorStateStore; // 預設記憶體版（只適合測試）
  variants?: VariantSource; // 沒提供 = 不產生變化題，題目用完未精熟直接判卡關
};

export class BloomTutorLayer {
  private engine: AdaptiveEngine;
  private graph: KnowledgeGraph;
  private tutor: TutorProvider;
  private logSink: (event: LearningEvent) => void;
  private store: TutorStateStore;
  private variants?: VariantSource;

  constructor(
    engine: AdaptiveEngine,
    graph: KnowledgeGraph,
    _itemBank: ItemBank, // 保留參數相容舊呼叫端；題目一律向引擎查（含變化題）
    tutor: TutorProvider,
    logSink: (event: LearningEvent) => void,
    options: BloomTutorOptions = {},
  ) {
    this.engine = engine;
    this.graph = graph;
    this.tutor = tutor;
    this.logSink = logSink;
    this.store = options.store ?? new InMemoryTutorStateStore();
    this.variants = options.variants;
  }

  /** 學習事件交給 sink（QuizFlow 寫入 adaptive_event 表；失敗不影響主流程由 sink 自理） */
  private log(event: Omit<LearningEvent, 'date' | 'at'>): void {
    const now = new Date();
    const full: LearningEvent = {
      date: now.toISOString().slice(0, 10),
      at: now.toISOString(),
      ...event,
    };
    this.logSink(full);
  }

  private episodeOf(state: TutorState, knowledgeId: string): StruggleEpisode {
    let ep = state.episodes[knowledgeId];
    if (!ep) {
      ep = newEpisode();
      state.episodes[knowledgeId] = ep;
    }
    return ep;
  }

  private nodeOf(knowledgeId: string): KnowledgeNode {
    const node = this.graph.nodes.find(n => n.id === knowledgeId);
    if (!node) {
      throw new Error(`知識點不存在：${knowledgeId}`);
    }
    return node;
  }

  /** 讀取學生的導師層狀態（教師儀表板也用這個看卡關標記） */
  async getState(studentId: string): Promise<TutorState> {
    return this.store.get(studentId);
  }

  /** 標記卡關、記事件、回傳 stuck 步驟 */
  private markStuck(
    studentId: string,
    state: TutorState,
    ep: StruggleEpisode,
    knowledgeId: string,
    reason: StuckReason,
  ): NextStep {
    const node = this.nodeOf(knowledgeId);
    if (!ep.stuck) {
      ep.stuck = { reason, at: new Date().toISOString() };
      this.log({
        studentId,
        eventType: 'student_stuck',
        knowledgeId,
        detail: reason === 'no_progress'
          ? `作答 ${ep.attempts} 題仍未精熟（最近對錯：${ep.recentResults.map(r => (r ? '○' : '×')).join('')}），已停止派題`
          : `題目都做過了仍未精熟，也沒有新的變化題，已停止派題`,
      });
    }
    state.currentItemId = null;
    state.hint = null;
    return { type: 'stuck', knowledgeId, knowledgeName: node.name, reason: ep.stuck.reason };
  }

  /**
   * 取得下一步學習活動（取代直接呼叫 engine.getNextItem 的新入口）：
   *   1. 有未讀完的補強課文 → 先讀課文（讀完才繼續，Bloom 的掌握學習法）
   *   2. 該知識點已標記卡關 → 停在卡關畫面，等老師解除
   *   3. 作答太多題仍未精熟（課文也讀過）→ 標記卡關、通知老師
   *   4. 連錯達門檻，或讀完課文後又作答多題仍未精熟 → 生成補強課文介入
   *   5. 題目都做過 → 先補一題同概念變化題；補不出來 → 標記卡關
   *   6. 其餘情況 → 照引擎的差異化邏輯派題
   * onLessonDelta（可選）：課文生成過程的串流回呼，透傳給 TutorProvider
   */
  async getNextStep(
    studentId: string,
    onLessonDelta?: (text: string) => void,
  ): Promise<NextStep> {
    const state = await this.store.get(studentId);

    // 步驟 1：有課文沒讀完，先讀完
    if (state.pendingLesson) {
      return { type: 'lesson', lesson: state.pendingLesson.lesson };
    }

    let dispatch = await this.engine.getNextItem(studentId);
    if (!dispatch) {
      this.log({ studentId, eventType: 'course_completed' });
      return { type: 'completed' };
    }
    const knowledgeId = dispatch.targetKnowledgeId;
    const ep = this.episodeOf(state, knowledgeId);

    // 步驟 2：已卡關，等老師解除
    if (ep.stuck) {
      const step = this.markStuck(studentId, state, ep, knowledgeId, ep.stuck.reason);
      await this.store.save(studentId, state);
      return step;
    }

    // 步驟 3：作答很多題仍未精熟，而且至少讀過一篇課文 → 不再無限循環，請老師協助
    if (ep.attempts >= TUTOR_CONFIG.STUCK_MAX_ATTEMPTS && ep.lessonsGiven > 0) {
      const step = this.markStuck(studentId, state, ep, knowledgeId, 'no_progress');
      await this.store.save(studentId, state);
      return step;
    }

    // 步驟 4：卡關偵測 → 切換成課文介入
    const wrongStreakHit = ep.wrongStreak >= TUTOR_CONFIG.STRUGGLE_WRONG_STREAK;
    const noProgressHit = ep.attemptsSinceLesson >= TUTOR_CONFIG.LESSON_AFTER_ATTEMPTS;
    if (wrongStreakHit || noProgressHit) {
      const node = this.nodeOf(knowledgeId);
      const snapshot = await this.engine.getKnowledgeSnapshot(studentId, node.id);
      const wrongItems = ep.wrongItemIds
        .map(id => this.engine.findItem(id))
        .filter((it): it is Item => it !== undefined);
      const lesson = await this.tutor.generateLesson(
        {
          node,
          mastery: snapshot.mastery,
          wrongItems,
          totalHintsUsed: ep.hintsUsed,
          previousAnnotations: [...ep.lastAnnotations],
        },
        onLessonDelta,
      );
      // 課文生成本身不知道影片來源，這裡事後把知識點的 videoRef 貼上去
      // （TutorProvider 實作完全不用改，見設計文件「答題端」一節）
      lesson.videoRef = node.videoRef;
      state.pendingLesson = { lesson, dialog: [], dispatchedAt: new Date().toISOString() };
      state.currentItemId = null;
      state.hint = null;
      ep.lessonsGiven += 1;
      this.log({
        studentId,
        eventType: 'remedial_lesson_dispatched',
        knowledgeId: node.id,
        detail: wrongStreakHit
          ? `連錯 ${ep.wrongStreak} 題觸發介入，精熟度 ${snapshot.mastery.toFixed(3)}`
          : `作答 ${ep.attemptsSinceLesson} 題仍未精熟觸發介入，精熟度 ${snapshot.mastery.toFixed(3)}`,
      });
      await this.store.save(studentId, state);
      return { type: 'lesson', lesson };
    }

    // 步驟 5：題目都做過了 → 補一題同概念變化題（重派做過的題等於背答案）
    if (dispatch.isReview) {
      const source = this.pickVariantSource(ep, knowledgeId, dispatch.item);
      const gotFresh = this.variants
        ? await this.variants.ensureFreshItem(studentId, knowledgeId, source).catch((error) => {
          console.error(`[adaptive] 變化題產生失敗：${(error as Error).message}`);
          return false;
        })
        : false;
      const retried = gotFresh ? await this.engine.getNextItem(studentId) : null;
      if (retried && !retried.isReview && retried.targetKnowledgeId === knowledgeId) {
        dispatch = retried;
      } else {
        const step = this.markStuck(studentId, state, ep, knowledgeId, 'pool_exhausted');
        await this.store.save(studentId, state);
        return step;
      }
    }

    // 步驟 6：正常派題（記下目前這題，提示 API 只接受這一題）
    if (state.currentItemId !== dispatch.item.id) {
      state.hint = null;
    }
    state.currentItemId = dispatch.item.id;
    await this.store.save(studentId, state);
    return { type: 'item', dispatch };
  }

  /** 變化題的來源題：優先用本回合最近答錯的題，其次用引擎選的題 */
  private pickVariantSource(ep: StruggleEpisode, knowledgeId: string, fallback: Item): Item {
    for (let i = ep.wrongItemIds.length - 1; i >= 0; i--) {
      const it = this.engine.findItem(ep.wrongItemIds[i]!);
      if (it && it.knowledgeId === knowledgeId) {
        return it;
      }
    }
    return fallback;
  }

  /**
   * 提交答題結果：委派引擎更新 BKT 狀態，同時維護卡關偵測與精熟事件。
   * 提示次數取「前端回報」與「伺服器記錄的提示層數」較大者，避免前端少報。
   */
  async submitAnswer(
    studentId: string,
    itemId: string,
    isCorrect: boolean,
    hintsUsed: number,
    responseTimeSec?: number,
  ): Promise<void> {
    const item = this.engine.findItem(itemId);
    if (!item) {
      throw new Error(`題目不存在：${itemId}`);
    }
    const state = await this.store.get(studentId);
    const serverHints = state.hint?.itemId === itemId ? state.hint.level : 0;
    const effectiveHints = Math.max(Math.max(0, Math.floor(hintsUsed || 0)), serverHints);

    const before = (await this.engine.getKnowledgeSnapshot(studentId, item.knowledgeId)).mastery;
    await this.engine.updateStudentState(studentId, itemId, isCorrect, effectiveHints, responseTimeSec);
    const after = (await this.engine.getKnowledgeSnapshot(studentId, item.knowledgeId)).mastery;

    // 維護卡關回合：答錯累積、答對歸零
    const ep = this.episodeOf(state, item.knowledgeId);
    ep.hintsUsed += effectiveHints;
    ep.attempts += 1;
    ep.attemptsSinceLesson += 1;
    ep.recentResults = [...ep.recentResults, isCorrect].slice(-TUTOR_CONFIG.HISTORY_LENGTH);
    if (isCorrect) {
      ep.wrongStreak = 0;
      ep.wrongItemIds = [];
    } else {
      ep.wrongStreak += 1;
      ep.wrongItemIds = [...ep.wrongItemIds, item.id];
    }
    if (state.currentItemId === itemId) {
      state.currentItemId = null;
    }
    state.hint = null;

    // 精熟度跨越門檻 → 記錄里程碑事件，該知識點的卡關回合結束
    if (before < 0.8 && after >= 0.8) {
      delete state.episodes[item.knowledgeId];
      this.log({
        studentId,
        eventType: 'knowledge_mastered',
        knowledgeId: item.knowledgeId,
        detail: `精熟度 ${before.toFixed(3)} → ${after.toFixed(3)}`,
      });
    }
    await this.store.save(studentId, state);
  }

  /**
   * 看提示（分層）：只能對「目前派給你的那一題」看。
   *   第 1 層：觀念提示（出題者寫的 hints → AI 產生 → 模板，依序備援）
   *   第 2 層起：每層刪去一個錯誤選項，至少留 2 個選項
   * 每多看一層，作答時的提示次數 +1（降低本題的精熟度收益）。
   */
  async getHint(studentId: string, itemId: string): Promise<HintResult> {
    const state = await this.store.get(studentId);
    if (state.currentItemId !== itemId) {
      throw new Error('這題不是目前派給你的題目，無法看提示');
    }
    const item = this.engine.findItem(itemId);
    if (!item) {
      throw new Error(`題目不存在：${itemId}`);
    }
    const maxLevel = hintMaxLevel(item);
    const prev = state.hint?.itemId === itemId ? state.hint : null;

    if (prev && prev.level >= maxLevel) {
      return { level: prev.level, maxLevel, text: prev.text, eliminatedIndices: prev.eliminatedIndices };
    }

    let hint: HintState;
    if (!prev) {
      const node = this.nodeOf(item.knowledgeId);
      const authored = item.hints?.find(h => h.trim() !== '');
      let text = authored ?? null;
      if (!text && this.tutor.generateHint) {
        text = await this.tutor.generateHint(item, node).catch(() => null);
        if (text && leaksAnswer(text, item)) {
          text = null; // AI 提示疑似直接說出答案 → 改用模板
        }
      }
      hint = { itemId, level: 1, text: text ?? templateHint(node), eliminatedIndices: [] };
    } else {
      const remainingWrong = item.options
        .map((_, i) => i)
        .filter(i => i !== item.answerIndex && !prev.eliminatedIndices.includes(i));
      const pick = remainingWrong[Math.floor(Math.random() * remainingWrong.length)];
      hint = {
        ...prev,
        level: prev.level + 1,
        eliminatedIndices: pick === undefined ? prev.eliminatedIndices : [...prev.eliminatedIndices, pick],
      };
    }
    state.hint = hint;
    await this.store.save(studentId, state);
    return { level: hint.level, maxLevel, text: hint.text, eliminatedIndices: hint.eliminatedIndices };
  }

  /**
   * 老師解除卡關（老師已當面協助）：清除卡關標記與回合計數，
   * 並把該知識點的題目重新開放成新題（老師重新教過，重新計分）。
   */
  async releaseStuck(studentId: string, knowledgeId: string): Promise<void> {
    const state = await this.store.get(studentId);
    const ep = state.episodes[knowledgeId];
    if (!ep?.stuck) {
      return; // 沒有卡關標記：冪等，直接結束
    }
    const reason = ep.stuck.reason;
    state.episodes[knowledgeId] = { ...newEpisode(), lastAnnotations: ep.lastAnnotations };
    await this.engine.reopenKnowledgeItems(studentId, knowledgeId);
    await this.store.save(studentId, state);
    this.log({
      studentId,
      eventType: 'stuck_released',
      knowledgeId,
      detail: `老師解除卡關（原因：${reason === 'no_progress' ? '作答多題仍未精熟' : '題目用完'}），題目重新開放`,
    });
  }

  /**
   * 劃線提問即時回答（Bloom 的劃線問答會話）：
   * 學生在課文中劃線並提問 → 導師依「整篇課文 + 劃線段落 + 本會話歷史」即時作答，
   * 同一篇課文內可連續追問（多輪對話）。問答會被記錄：
   *   - 讀完課文時，提問數量提高 BKT 學習轉移率（有問有答 = 更深度的處理）
   *   - 若同一知識點再度卡關，下一篇課文開頭會先回應這些提問
   */
  async askAnnotation(
    studentId: string,
    highlightedText: string,
    question: string,
  ): Promise<string> {
    const state = await this.store.get(studentId);
    const pending = state.pendingLesson;
    if (!pending) {
      throw new Error(`學生 ${studentId} 沒有進行中的課文，無法劃線提問`);
    }

    const answer = await this.tutor.answerAnnotation({
      lesson: pending.lesson,
      highlightedText,
      question,
      history: [...pending.dialog], // 傳複本，避免 provider 誤改內部狀態
    });
    // AI 回答期間狀態可能被別的請求改過：重讀一次再寫回，只追加這一輪問答
    const latest = await this.store.get(studentId);
    if (latest.pendingLesson) {
      latest.pendingLesson.dialog.push({ highlightedText, question, answer });
      await this.store.save(studentId, latest);
    }

    this.log({
      studentId,
      eventType: 'annotation_added',
      knowledgeId: pending.lesson.knowledgeId,
      detail: question,
    });
    return answer;
  }

  /**
   * 學生點「我讀完了」：依本篇累積的劃線問答套用 BKT 學習轉移、解除課文門檻。
   * 提問越多轉移率越高——有問有答代表更深度的處理（Bloom 的劃線問答會話精神）。
   */
  async completeLesson(studentId: string): Promise<void> {
    const state = await this.store.get(studentId);
    const pending = state.pendingLesson;
    if (!pending) {
      throw new Error(`學生 ${studentId} 沒有進行中的課文`);
    }
    const { lesson, dialog } = pending;

    const transit = clamp(
      TUTOR_CONFIG.LESSON_BASE_TRANSIT + dialog.length * TUTOR_CONFIG.LESSON_ANNOTATION_BONUS,
      0,
      TUTOR_CONFIG.LESSON_MAX_TRANSIT,
    );
    const km = await this.engine.applyLearningOpportunity(studentId, lesson.knowledgeId, transit);

    // 重置卡關回合，並保留這次的提問（若再度卡關，下一篇課文會先回應它們）
    const ep = this.episodeOf(state, lesson.knowledgeId);
    ep.wrongStreak = 0;
    ep.wrongItemIds = [];
    ep.attemptsSinceLesson = 0;
    ep.lastAnnotations = dialog.map(d => d.question);
    state.pendingLesson = null;
    state.lastLessonCompletedAt = new Date().toISOString();
    if (km.mastery >= 0.8) {
      delete state.episodes[lesson.knowledgeId];
    }
    await this.store.save(studentId, state);

    this.log({
      studentId,
      eventType: 'lesson_completed',
      knowledgeId: lesson.knowledgeId,
      detail: `劃線提問 ${dialog.length} 條，學習轉移率 ${transit.toFixed(2)}，精熟度 → ${km.mastery.toFixed(3)}`,
    });
  }
}

/** 這題最多幾層提示：第 1 層觀念提示＋每層刪一個錯誤選項（至少留 2 個選項） */
export function hintMaxLevel(item: Item): number {
  return 1 + Math.max(0, item.options.length - 2);
}

/** 粗略檢查 AI 提示是否直接說出答案（含正解選項全文，或寫出「答案是 X」） */
export function leaksAnswer(text: string, item: Item): boolean {
  const normalized = text.replace(/\s+/g, '');
  const answer = (item.options[item.answerIndex] ?? '').replace(/\s+/g, '');
  if (answer.length >= 2 && normalized.includes(answer)) {
    return true;
  }
  // 短選項（如「丙」「3」）只在「答案是…」句型裡比對，避免誤判一般文字
  if (answer.length > 0 && /(?:答案|正解)(?:是|為|應該是|應選)?[:：]?/.test(normalized)) {
    const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:答案|正解)(?:是|為|應該是|應選)?[:：]?[「『"]?${escaped}`).test(normalized)) {
      return true;
    }
  }
  const letter = String.fromCharCode(65 + item.answerIndex);
  return new RegExp(`(?:答案|正解|選)(?:是|為)?[（(]?${letter}(?![A-Za-z])`).test(normalized);
}

/** 一位學生目前所有卡關的知識點（教師儀表板「需要老師協助」清單用），依卡關時間排序 */
export function collectStuck(state: TutorState): {
  knowledgeId: string;
  reason: StuckReason;
  at: string;
  attempts: number;
  recentResults: boolean[];
}[] {
  return Object.entries(state.episodes)
    .filter(([, ep]) => ep.stuck !== null)
    .map(([knowledgeId, ep]) => ({
      knowledgeId,
      reason: ep.stuck!.reason,
      at: ep.stuck!.at,
      attempts: ep.attempts,
      recentResults: ep.recentResults,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}
