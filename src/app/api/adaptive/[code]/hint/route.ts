/**
 * POST /api/adaptive/:code/hint — 看提示（分層）
 *   body: { "studentKey": "s01", "itemId": "V03" }
 * 每呼叫一次往下開一層：
 *   第 1 層：觀念提示（出題者寫的提示 → AI 產生 → 模板）
 *   第 2 層起：每層刪去一個錯誤選項（至少留 2 個選項）
 * 只能對「目前派給這位學生的題目」看提示，否則 409。
 * 伺服器記錄已看的層數，作答時以此計算提示次數（前端少報也沒用）。
 */
import { getServiceByCode, toErrorResponse } from '@/libs/adaptive/service';
import { enforcePublicAiLimit } from '@/libs/rateLimit';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: { code: string } },
) {
  const limited = await enforcePublicAiLimit(request, 'adaptive-hint');
  if (limited) {
    return limited;
  }
  try {
    const body = (await request.json()) as { studentKey?: string; itemId?: string };
    const studentKey = body.studentKey?.trim();
    if (!studentKey) {
      return Response.json({ error: '缺少必填欄位 studentKey' }, { status: 400 });
    }
    if (!body.itemId || typeof body.itemId !== 'string') {
      return Response.json({ error: '缺少必填欄位 itemId（字串）' }, { status: 400 });
    }
    const { service } = await getServiceByCode(params.code);
    if (!(await service.findItem(body.itemId))) {
      return Response.json({ error: `題目不存在：${body.itemId}` }, { status: 404 });
    }
    const hint = await service.layer.getHint(studentKey, body.itemId);
    return Response.json(hint);
  } catch (error) {
    return toErrorResponse(error);
  }
}
