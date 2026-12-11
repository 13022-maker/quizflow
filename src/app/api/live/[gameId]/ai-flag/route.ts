/**
 * POST /api/live/[gameId]/ai-flag — 防 AI 代答陷阱被填寫時由學生端呼叫
 *   body: { playerId, playerToken, honeypot }
 * 把該學生標記為 ai_suspected；之後 /answer、/buzz、/buzz-answer 一律拒收（自動結束作答）。
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { markPlayerAiSuspected, verifyPlayerToken } from '@/services/live/liveStore';

export const runtime = 'nodejs';

const BodySchema = z.object({
  playerId: z.number().int().positive(),
  playerToken: z.string().min(1),
  honeypot: z.string().trim().min(1),
});

export async function POST(
  request: Request,
  { params }: { params: { gameId: string } },
) {
  const gameId = Number(params.gameId);
  if (!Number.isFinite(gameId) || gameId <= 0) {
    return NextResponse.json({ error: 'Bad gameId' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: '資料格式錯誤' }, { status: 400 });
  }

  const verified = await verifyPlayerToken(gameId, parsed.data.playerToken);
  if (!verified || verified.playerId !== parsed.data.playerId) {
    return NextResponse.json({ error: '身分驗證失敗' }, { status: 401 });
  }

  await markPlayerAiSuspected(gameId, verified.playerId);
  return NextResponse.json({ ok: true });
}
