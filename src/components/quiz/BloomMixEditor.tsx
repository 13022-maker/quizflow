'use client';

import {
  BLOOM_LEVELS,
  type BloomMix,
  lowLevelShare,
  MAX_LOW_LEVEL_SHARE,
} from '@/lib/ai/bloomTagging';

type Props = {
  value: BloomMix;
  onChange: (mix: BloomMix) => void;
};

export function bloomMixTotal(mix: BloomMix): number {
  return BLOOM_LEVELS.reduce((sum, l) => sum + mix[l], 0);
}

/**
 * Bloom 認知層級配比編輯器（百分比）：AI 出題 Modal 與 Bloom 出題頁共用。
 * 總和必須是 100 才能出題；記憶＋理解超過 70% 時提示（與段考命題助手雙向細目表同一條警示）。
 */
export function BloomMixEditor({ value, onChange }: Props) {
  const total = bloomMixTotal(value);
  const low = lowLevelShare(value);

  return (
    <div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {BLOOM_LEVELS.map(level => (
          <label key={level} className="flex flex-col items-center gap-1 rounded-lg border border-gray-200 bg-white px-1 py-2 text-xs font-semibold text-gray-600">
            {level}
            <span className="flex items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={value[level]}
                onChange={(e) => {
                  const n = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
                  onChange({ ...value, [level]: n });
                }}
                className="w-12 rounded border border-gray-200 px-1 py-0.5 text-center text-sm tabular-nums focus:border-indigo-400 focus:outline-none"
                aria-label={`${level} 百分比`}
              />
              %
            </span>
          </label>
        ))}
      </div>
      <p className={`mt-1.5 text-xs ${total === 100 ? 'text-gray-400' : 'font-semibold text-red-600'}`}>
        合計
        {' '}
        {total}
        %
        {total !== 100 && '（需剛好 100% 才能出題）'}
        {total === 100 && low > MAX_LOW_LEVEL_SHARE && (
          <span className="ml-1 font-semibold text-amber-600">
            記憶＋理解占
            {' '}
            {low}
            %，高層次題目偏少
          </span>
        )}
      </p>
    </div>
  );
}
