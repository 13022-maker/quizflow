/**
 * DrizzleAdaptiveRepository — 學生 BKT 狀態的 QuizFlow 資料庫實作
 * 一個「適性練習（practice）」一個 repository 實例，資料以 practice_id 隔離；
 * studentId（引擎概念）＝ studentKey（學號／座號，免登入、同一練習內唯一）。
 * displayName 由註冊 API 另行寫入（引擎的 StudentState 不含姓名，save 不碰它）。
 */
import { and, asc, eq, gt, sql } from 'drizzle-orm';

import { db } from '@/libs/DB';
import { adaptiveItemVariantSchema, adaptiveStudentStateSchema } from '@/models/Schema';

import type { Item, StudentState, StudentStateRepository } from './engine';
import { normalizeTutorState, type TutorState, type TutorStateStore } from './tutor';
import type { VariantRow, VariantStore } from './variants';

/** DB 資料列 → 引擎的 StudentState（JSONB 普通物件/陣列 → Map/Set） */
function rowToState(row: typeof adaptiveStudentStateSchema.$inferSelect): StudentState {
  return {
    studentId: row.studentKey,
    knowledge: new Map(Object.entries(row.knowledge)),
    answeredItemIds: new Set(row.answeredItemIds),
    itemWrongCounts: row.itemWrongCounts,
  };
}

export class DrizzleAdaptiveRepository implements StudentStateRepository {
  constructor(private practiceId: number) {}

  async get(studentId: string): Promise<StudentState | undefined> {
    const rows = await db
      .select()
      .from(adaptiveStudentStateSchema)
      .where(
        and(
          eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
          eq(adaptiveStudentStateSchema.studentKey, studentId),
        ),
      );
    const row = rows[0];
    return row ? rowToState(row) : undefined;
  }

  async save(state: StudentState): Promise<void> {
    const knowledge = Object.fromEntries(state.knowledge); // Map → JSONB 物件
    const answeredItemIds = [...state.answeredItemIds]; // Set → JSONB 陣列
    const { itemWrongCounts } = state;
    await db
      .insert(adaptiveStudentStateSchema)
      .values({
        practiceId: this.practiceId,
        studentKey: state.studentId,
        displayName: state.studentId, // 佔位；註冊 API 隨後以 setDisplayName 補真名
        knowledge,
        answeredItemIds,
        itemWrongCounts,
      })
      .onConflictDoUpdate({
        target: [adaptiveStudentStateSchema.practiceId, adaptiveStudentStateSchema.studentKey],
        set: { knowledge, answeredItemIds, itemWrongCounts, updatedAt: new Date() }, // 不覆寫 displayName
      });
  }

  async list(): Promise<StudentState[]> {
    const rows = await db
      .select()
      .from(adaptiveStudentStateSchema)
      .where(eq(adaptiveStudentStateSchema.practiceId, this.practiceId));
    return rows.map(rowToState);
  }

  /** 寫入學生姓名（首次註冊時），upsert 之後呼叫 */
  async setDisplayName(studentKey: string, displayName: string): Promise<void> {
    await db
      .update(adaptiveStudentStateSchema)
      .set({ displayName })
      .where(
        and(
          eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
          eq(adaptiveStudentStateSchema.studentKey, studentKey),
        ),
      );
  }

  /**
   * 驗證模式：累加學生離開頁面次數（學生端逐題送出時夾帶新增次數 delta）。
   * 用 SQL 原子 increment，避免同時送出時 read-modify-write 互相覆蓋；
   * delta 為 0 時不寫 DB。回傳累加後的總次數（查無學生狀態回傳 null）。
   */
  async addLeaveCount(studentKey: string, delta: number): Promise<number | null> {
    if (delta <= 0) {
      const rows = await db
        .select({ leaveCount: adaptiveStudentStateSchema.leaveCount })
        .from(adaptiveStudentStateSchema)
        .where(
          and(
            eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
            eq(adaptiveStudentStateSchema.studentKey, studentKey),
          ),
        );
      return rows[0]?.leaveCount ?? null;
    }
    const rows = await db
      .update(adaptiveStudentStateSchema)
      .set({ leaveCount: sql`${adaptiveStudentStateSchema.leaveCount} + ${delta}` })
      .where(
        and(
          eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
          eq(adaptiveStudentStateSchema.studentKey, studentKey),
        ),
      )
      .returning();
    return rows[0]?.leaveCount ?? null;
  }

  /** 學號 → 累計離開次數 對照表（教師儀表板與成績匯出用） */
  async getLeaveCounts(): Promise<Map<string, number>> {
    const rows = await db
      .select({
        studentKey: adaptiveStudentStateSchema.studentKey,
        leaveCount: adaptiveStudentStateSchema.leaveCount,
      })
      .from(adaptiveStudentStateSchema)
      .where(eq(adaptiveStudentStateSchema.practiceId, this.practiceId));
    return new Map(rows.map(r => [r.studentKey, r.leaveCount]));
  }

  /** 學號 → 姓名 對照表（教師儀表板與事件 sink 用） */
  async getDisplayNames(): Promise<Map<string, string>> {
    const rows = await db
      .select({
        studentKey: adaptiveStudentStateSchema.studentKey,
        displayName: adaptiveStudentStateSchema.displayName,
      })
      .from(adaptiveStudentStateSchema)
      .where(eq(adaptiveStudentStateSchema.practiceId, this.practiceId));
    return new Map(rows.map(r => [r.studentKey, r.displayName]));
  }
}

/**
 * 導師層狀態的資料庫實作：整包存在 adaptive_student_state.tutor_state（JSONB）。
 * 每個請求都從資料庫讀，Vercel 多台機器之間看到的是同一份卡關計數與待讀課文。
 */
export class DrizzleTutorStateStore implements TutorStateStore {
  constructor(private practiceId: number) {}

  async get(studentId: string): Promise<TutorState> {
    const rows = await db
      .select({ tutorState: adaptiveStudentStateSchema.tutorState })
      .from(adaptiveStudentStateSchema)
      .where(
        and(
          eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
          eq(adaptiveStudentStateSchema.studentKey, studentId),
        ),
      );
    return normalizeTutorState(rows[0]?.tutorState);
  }

  async save(studentId: string, state: TutorState): Promise<void> {
    await db
      .update(adaptiveStudentStateSchema)
      .set({ tutorState: state as unknown as Record<string, unknown> })
      .where(
        and(
          eq(adaptiveStudentStateSchema.practiceId, this.practiceId),
          eq(adaptiveStudentStateSchema.studentKey, studentId),
        ),
      );
  }

  /** 全班的導師層狀態（教師儀表板顯示卡關標記用） */
  async listAll(): Promise<Map<string, TutorState>> {
    const rows = await db
      .select({
        studentKey: adaptiveStudentStateSchema.studentKey,
        tutorState: adaptiveStudentStateSchema.tutorState,
      })
      .from(adaptiveStudentStateSchema)
      .where(eq(adaptiveStudentStateSchema.practiceId, this.practiceId));
    return new Map(rows.map(r => [r.studentKey, normalizeTutorState(r.tutorState)]));
  }
}

/** 變化題的資料庫存取（以練習為單位） */
export class DrizzleVariantRepository implements VariantStore {
  constructor(private practiceId: number) {}

  /** 讀取 id 大於 afterId 的變化題（增量同步用） */
  async listAfter(afterId: number): Promise<VariantRow[]> {
    return db
      .select()
      .from(adaptiveItemVariantSchema)
      .where(
        and(
          eq(adaptiveItemVariantSchema.practiceId, this.practiceId),
          gt(adaptiveItemVariantSchema.id, afterId),
        ),
      )
      .orderBy(asc(adaptiveItemVariantSchema.id));
  }

  async insert(sourceItemId: string, item: Omit<Item, 'id'>): Promise<VariantRow> {
    const [row] = await db
      .insert(adaptiveItemVariantSchema)
      .values({
        practiceId: this.practiceId,
        knowledgeId: item.knowledgeId,
        sourceItemId,
        item: {
          prompt: item.prompt,
          options: item.options,
          answerIndex: item.answerIndex,
          explanation: item.explanation,
          difficulty: item.difficulty,
        },
      })
      .returning();
    return row!;
  }
}
