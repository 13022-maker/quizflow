import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { db } from '@/libs/DB';
import { enforcePublicAiLimit } from '@/libs/rateLimit';
import { quizSchema, vocabCardSchema, vocabSetSchema } from '@/models/Schema';

export const runtime = 'nodejs';

const MAX_CARDS_PER_SET = 50;

const VocabCardInputSchema = z.object({
  front: z.string().trim().min(1).max(200),
  back: z.string().trim().min(1).max(500),
  phonetic: z.string().trim().max(100).optional(),
  example: z.string().trim().max(500).optional(),
});

const SaveVocabSchema = z.object({
  quizId: z.number().int().positive(),
  title: z.string().trim().min(1).max(120),
  cards: z.array(VocabCardInputSchema).min(1).max(MAX_CARDS_PER_SET),
});

export async function POST(request: Request) {
  const limited = await enforcePublicAiLimit(request, 'vocab-save');
  if (limited) {
    return limited;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '請求格式錯誤' }, { status: 400 });
  }

  const parsed = SaveVocabSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: `卡片資料格式不符，每次最多儲存 ${MAX_CARDS_PER_SET} 張卡片` },
      { status: 400 },
    );
  }

  const { quizId, title, cards } = parsed.data;

  const [quiz] = await db
    .select({ ownerId: quizSchema.ownerId, status: quizSchema.status })
    .from(quizSchema)
    .where(eq(quizSchema.id, quizId))
    .limit(1);

  if (!quiz) {
    return NextResponse.json({ error: '找不到測驗' }, { status: 404 });
  }

  if (quiz.status !== 'published') {
    return NextResponse.json({ error: '此測驗未開放儲存單字卡' }, { status: 403 });
  }

  const accessCode = nanoid(8);

  const inserted = await db.transaction(async (tx) => {
    const [set] = await tx.insert(vocabSetSchema).values({
      ownerId: quiz.ownerId,
      title,
      accessCode,
      status: 'published',
    }).returning();

    if (!set) {
      return null;
    }

    await tx.insert(vocabCardSchema).values(
      cards.map((card, i) => ({
        setId: set.id,
        front: card.front,
        back: card.back,
        phonetic: card.phonetic || null,
        example: card.example || null,
        position: i,
      })),
    );

    return set;
  });

  if (!inserted) {
    return NextResponse.json({ error: '建立失敗' }, { status: 500 });
  }

  return NextResponse.json({ accessCode, id: inserted.id });
}
