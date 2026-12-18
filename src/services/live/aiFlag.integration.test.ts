// Live Mode 防 AI 代答：陷阱觸發 → 標記學生並以 0 分計算（真實 migration，本機自動用 in-memory PGlite）。
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { db } from '@/libs/DB';
import { liveGameSchema, livePlayerSchema, quizSchema } from '@/models/Schema';

import { markPlayerAiSuspected, verifyPlayerToken } from './liveStore';

async function seed() {
  const [quiz] = await db.insert(quizSchema).values({ ownerId: 'user_live_ai', title: 'Live' }).returning();
  const [game] = await db.insert(liveGameSchema).values({
    quizId: quiz!.id,
    hostUserId: 'user_live_ai',
    title: 'Live',
    gamePin: 'AIFLAG',
  }).returning();
  const [cheater] = await db.insert(livePlayerSchema).values([
    { gameId: game!.id, nickname: '甲', playerToken: 'tok-ai-1', score: 1500, correctCount: 3 },
    { gameId: game!.id, nickname: '乙', playerToken: 'tok-ai-2', score: 900, correctCount: 2 },
  ]).returning();
  return { gameId: game!.id, cheater: cheater! };
}

describe('Live Mode 陷阱觸發', () => {
  it('被標記的學生分數歸 0、之後驗證身分會帶 aiSuspected；其他學生不受影響', async () => {
    const { gameId, cheater } = await seed();

    expect(await verifyPlayerToken(gameId, 'tok-ai-1')).toEqual({ playerId: cheater.id, aiSuspected: false });

    await markPlayerAiSuspected(gameId, cheater.id);

    const rows = await db.select().from(livePlayerSchema).where(eq(livePlayerSchema.gameId, gameId)).orderBy(livePlayerSchema.id);

    expect(rows.map(r => [r.nickname, r.score, r.aiSuspected])).toEqual([
      ['甲', 0, true],
      ['乙', 900, false],
    ]);
    expect(await verifyPlayerToken(gameId, 'tok-ai-1')).toEqual({ playerId: cheater.id, aiSuspected: true });
    expect((await verifyPlayerToken(gameId, 'tok-ai-2'))?.aiSuspected).toBe(false);
  });
});
