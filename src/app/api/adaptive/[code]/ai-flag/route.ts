/**
 * POST /api/adaptive/:code/ai-flag — 防 AI 代答陷阱被填寫時由學生端呼叫
 *   body: { "studentKey": "s01", "honeypot": "QF-7391" }
 * 標記該學生 ai_suspect_reasons 加上 honeypot；之後 /answers 會拒收該學生作答（自動結束作答）。
 * 只做標記，不洩漏任何資料；學生不存在時靜默成功。
 */
import { recordAnswerSuspicion } from '@/libs/adaptive/aiSuspicionStore';
import { getServiceByCode, toErrorResponse } from '@/libs/adaptive/service';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: { code: string } },
) {
  try {
    const body = (await request.json()) as { studentKey?: string; honeypot?: string };
    const studentKey = body.studentKey?.trim();
    const honeypot = typeof body.honeypot === 'string' ? body.honeypot.slice(0, 200) : '';
    if (!studentKey || honeypot.trim() === '') {
      return Response.json({ error: '缺少必填欄位' }, { status: 400 });
    }
    const { practice } = await getServiceByCode(params.code);
    await recordAnswerSuspicion(practice.id, studentKey, { honeypot });
    return Response.json({ ok: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
