'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { AiHoneypotField, AiKickedNotice } from '@/components/AiHoneypotField';
import { LiveBuzzerPlayer } from '@/features/live/LiveBuzzerPlayer';
import { LiveLeaderboard } from '@/features/live/LiveLeaderboard';
import { LivePlayerQuestion } from '@/features/live/LivePlayerQuestion';
import { LiveTeamLeaderboard } from '@/features/live/LiveTeamLeaderboard';
import { useLiveHeartbeat } from '@/hooks/useLiveHeartbeat';
import { useLivePlayerGame } from '@/hooks/useLivePlayerGame';
import { AI_KICKED_MESSAGE } from '@/libs/aiSuspicion';
import { loadPlayerSession } from '@/services/live/playerSession';

type Props = {
  gameId: number;
};

export function LivePlayRoom({ gameId }: Props) {
  const router = useRouter();
  const [session, setSession]
    = useState<{ playerId: number; playerToken: string } | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const saved = loadPlayerSession(gameId);
    if (!saved) {
      router.replace('/live/join');
      return;
    }
    setSession(saved);
  }, [gameId, router]);

  // 在拿到 session 前不要訂閱（避免用 0 打 API）
  return hydrated && session
    ? (
        <LiveRoomInner
          gameId={gameId}
          playerId={session.playerId}
          playerToken={session.playerToken}
        />
      )
    : (
        <div className="mx-auto max-w-md py-20 text-center">
          <p className="text-sm text-muted-foreground">載入中⋯</p>
        </div>
      );
}

function LiveRoomInner({
  gameId,
  playerId,
  playerToken,
}: {
  gameId: number;
  playerId: number;
  playerToken: string;
}) {
  const { state, error, submit, submitting, isReconnecting, buzz, buzzAnswer } = useLivePlayerGame(
    gameId,
    playerId,
    playerToken,
  );

  // 心跳：game 還沒結束才打 (status='finished' 後 player 斷線無意義)
  useLiveHeartbeat(gameId, playerToken, state?.game.status !== 'finished');

  // 防 AI 代答：陷阱欄位被填寫 → 通知 server 標記（之後作答 API 拒收）並結束作答
  const [honeypot, setHoneypot] = useState('');
  const [aiKicked, setAiKicked] = useState(false);

  // Reconnect banner：固定在頁面頂端，所有 state 分支共用；陷阱欄位一起放這裡，所有畫面都有
  const banner = (
    <>
      {isReconnecting && (
        <div className="sticky top-0 z-50 bg-red-500 px-4 py-2 text-center text-sm font-medium text-white">
          ⚠️ 網路斷線中⋯ 正在重新連線
        </div>
      )}
      <AiHoneypotField
        value={honeypot}
        onChange={setHoneypot}
        onTriggered={(value) => {
          setAiKicked(true);
          void fetch(`/api/live/${gameId}/ai-flag`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ playerId, playerToken, honeypot: value }),
          }).catch(() => {});
        }}
      />
    </>
  );

  if (aiKicked) {
    return <AiKickedNotice />;
  }

  if (error && !state) {
    return (
      <>
        {banner}
        <div className="mx-auto max-w-md py-20 text-center">
          <p className="text-sm text-destructive">{error}</p>
          <Link href="/live/join" className="mt-4 inline-block text-xs text-primary hover:underline">
            重新加入
          </Link>
        </div>
      </>
    );
  }

  if (!state) {
    return (
      <>
        {banner}
        <div className="mx-auto max-w-md py-20 text-center">
          <p className="text-sm text-muted-foreground">連線中⋯</p>
        </div>
      </>
    );
  }

  const { status } = state.game;
  const isTeamBuzzer = state.game.gameMode === 'team_buzzer';

  if (status === 'waiting') {
    return (
      <>
        {banner}
        <div className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 text-center">
          <div className="space-y-3">
            <div className="text-4xl">⏳</div>
            <h1 className="text-xl font-bold">等待老師開始⋯</h1>
            <p className="text-sm text-muted-foreground">
              你的暱稱：
              <strong>{state.me.nickname}</strong>
            </p>
            {isTeamBuzzer && (
              <p className="text-sm text-muted-foreground">🔔 本場是小組搶答，老師開始時會自動分組</p>
            )}
          </div>
        </div>
      </>
    );
  }

  if (status === 'finished' && isTeamBuzzer) {
    return (
      <>
        {banner}
        <LiveTeamLeaderboard
          teams={state.buzzer?.teams ?? []}
          highlightTeamId={state.buzzer?.myTeam?.id ?? null}
        />
      </>
    );
  }

  if (isTeamBuzzer) {
    return (
      <>
        {banner}
        <LiveBuzzerPlayer
          state={state}
          onBuzz={buzz}
          onAnswer={buzzAnswer}
          busy={isReconnecting}
        />
      </>
    );
  }

  if (status === 'finished') {
    return (
      <>
        {banner}
        <LiveLeaderboard
          players={state.leaderboard}
          highlightPlayerId={state.me.id}
        />
      </>
    );
  }

  return (
    <>
      {banner}
      <LivePlayerQuestion
        state={state}
        onSubmit={async (questionId, sel) => {
          const res = await submit(questionId, sel);
          // 陷阱已觸發過（例如重新整理後）→ server 拒收，直接顯示結束畫面
          if (!res.ok && res.error === AI_KICKED_MESSAGE) {
            setAiKicked(true);
          }
        }}
        submitting={submitting || isReconnecting}
      />
    </>
  );
}
