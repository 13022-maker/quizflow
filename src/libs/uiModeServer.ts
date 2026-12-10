// 精簡版／完整版：server 端讀 cookie + 查測驗數（純規則在 uiMode.ts，拆開讓單測不載入 DB / env）

import { and, count, eq, ne } from 'drizzle-orm';
import { cookies } from 'next/headers';

import { db } from '@/libs/DB';
import { parseUiMode, resolveUiMode, UI_MODE_COOKIE, type UiMode } from '@/libs/uiMode';
import { quizSchema } from '@/models/Schema';

export async function getUiMode(userId: string | null): Promise<UiMode> {
  const cookieValue = cookies().get(UI_MODE_COOKIE)?.value;
  const chosen = parseUiMode(cookieValue);
  if (chosen) {
    return chosen;
  }
  if (!userId) {
    return 'full';
  }
  // 沒選過才查 DB：測驗數少於門檻的新老師預設精簡版
  const [row] = await db
    .select({ total: count() })
    .from(quizSchema)
    .where(and(eq(quizSchema.ownerId, userId), ne(quizSchema.quizMode, 'live_snapshot')));
  return resolveUiMode(undefined, row?.total ?? 0);
}
