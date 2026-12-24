/**
 * POST /api/adaptive/:code/answers — 提交答題（伺服器端判對錯 → BKT 更新與卡關偵測）
 *   body: { "studentKey": "s01", "itemId": "L07", "selectedIndex": 2, "hintsUsed": 0, "responseTimeSec": 45 }
 * 對錯由伺服器比對 answerIndex 判定（前端拿不到答案，無法作弊）；
 * 回傳判題結果（含正解與解析，供作答回饋畫面）與該知識點最新狀態。
 * 驗證模式（practice.preventLeave）開啟時，學生端夾帶 leaveCountDelta
 * （自上次送出後新增的離開頁面次數），伺服器累加進學生狀態，
 * 與防 AI 代答標記（ai_suspect_reasons）一起顯示在班級儀表板；
 * 未開啟時忽略該欄位，學習模式不記錄。
 */
import { isAdaptiveStudentKicked, recordAnswerSuspicion } from '@/libs/adaptive/aiSuspicionStore';
import { parseLeaveCountDelta } from '@/libs/adaptive/leaveCount';
import { getServiceByCode, toErrorResponse } from '@/libs/adaptive/service';
import { AI_KICKED_MESSAGE } from '@/libs/aiSuspicion';

type AnswerBody = {
  studentKey?: string;
  itemId?: string;
  selectedIndex?: number;
  hintsUsed?: number;
  responseTimeSec?: number;
  honeypot?: string; // 防 AI 代答陷阱欄位（見 src/libs/aiSuspicion.ts）
  leaveCountDelta?: number; // 驗證模式：自上次送出後新增的離開頁面次數
};

export async function POST(
  request: Request,
  { params }: { params: { code: string } },
) {
  try {
    const body = (await request.json()) as AnswerBody;
    const studentKey = body.studentKey?.trim();
    if (!studentKey) {
      return Response.json({ error: '缺少必填欄位 studentKey' }, { status: 400 });
    }
    if (!body.itemId || typeof body.itemId !== 'string') {
      return Response.json({ error: '缺少必填欄位 itemId（字串）' }, { status: 400 });
    }
    if (typeof body.selectedIndex !== 'number' || !Number.isInteger(body.selectedIndex)) {
      return Response.json({ error: '缺少必填欄位 selectedIndex（整數）' }, { status: 400 });
    }
    const leaveCountDelta = parseLeaveCountDelta(body.leaveCountDelta);
    if (leaveCountDelta === null) {
      return Response.json({ error: 'leaveCountDelta 格式錯誤（須為非負整數）' }, { status: 400 });
    }

    const { practice, service } = await getServiceByCode(params.code);
    // 防 AI 代答：陷阱已觸發的學生不再收作答
    if (await isAdaptiveStudentKicked(practice.id, studentKey)) {
      return Response.json({ error: AI_KICKED_MESSAGE, code: 'AI_SUSPECTED' }, { status: 403 });
    }

    const item = await service.findItem(body.itemId);
    if (!item) {
      return Response.json({ error: `題目不存在：${body.itemId}` }, { status: 404 });
    }
    if (body.selectedIndex < 0 || body.selectedIndex >= item.options.length) {
      return Response.json(
        { error: `selectedIndex 超出範圍（本題有 ${item.options.length} 個選項）` },
        { status: 400 },
      );
    }

    // 伺服器端判題：比對正解索引
    const isCorrect = body.selectedIndex === item.answerIndex;

    await service.layer.submitAnswer(
      studentKey,
      body.itemId,
      isCorrect,
      body.hintsUsed ?? 0,
      body.responseTimeSec,
    );

    // 防 AI 代答：只做標記，失敗不影響作答流程
    await recordAnswerSuspicion(practice.id, studentKey, {
      honeypot: typeof body.honeypot === 'string' ? body.honeypot.slice(0, 200) : undefined,
      responseTimeSec: typeof body.responseTimeSec === 'number' ? body.responseTimeSec : undefined,
    }).catch(error => console.error('[adaptive-api] 記錄 AI 代答疑慮失敗', error));

    // 驗證模式才累計離開次數；學習模式即使前端夾帶也忽略
    const leaveCount = practice.preventLeave
      ? await service.repo.addLeaveCount(studentKey, leaveCountDelta)
      : null;

    const km = await service.engine.getKnowledgeSnapshot(studentKey, item.knowledgeId);
    return Response.json({
      // 驗證模式累計離開次數（學習模式為 null）
      leaveCount,
      // 判題結果（作答完才揭露正解與解析）
      isCorrect,
      answerIndex: item.answerIndex,
      explanation: item.explanation,
      // 該知識點最新狀態
      knowledgeId: item.knowledgeId,
      mastery: km.mastery,
      targetDifficulty: km.targetDifficulty,
      attempts: km.attempts,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
