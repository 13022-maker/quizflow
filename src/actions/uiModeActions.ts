'use server';

import { auth } from '@clerk/nextjs/server';
import { cookies } from 'next/headers';
import { z } from 'zod';

import { UI_MODE_COOKIE } from '@/libs/uiMode';

const SetUiModeSchema = z.object({ mode: z.enum(['simple', 'full']) });

/** 切換精簡版／完整版（存 cookie，一年有效，不改資料庫） */
export async function setUiMode(data: { mode: 'simple' | 'full' }) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error('Unauthorized');
  }

  const parsed = SetUiModeSchema.safeParse(data);
  if (!parsed.success) {
    return { error: '資料格式錯誤' };
  }

  cookies().set(UI_MODE_COOKIE, parsed.data.mode, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  });
  return { ok: true };
}
