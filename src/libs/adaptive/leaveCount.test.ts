import { describe, expect, it } from 'vitest';

import {
  leaveWarningLevel,
  MAX_LEAVE_COUNT_DELTA,
  parseLeaveCountDelta,
  pendingLeaveDelta,
  shouldTrackLeave,
} from './leaveCount';

describe('parseLeaveCountDelta', () => {
  it('未傳入時視為 0（舊版學生端向後相容）', () => {
    expect(parseLeaveCountDelta(undefined)).toBe(0);
    expect(parseLeaveCountDelta(null)).toBe(0);
  });

  it('接受非負整數', () => {
    expect(parseLeaveCountDelta(0)).toBe(0);
    expect(parseLeaveCountDelta(3)).toBe(3);
  });

  it('拒絕負數、小數、字串與 NaN', () => {
    expect(parseLeaveCountDelta(-1)).toBeNull();
    expect(parseLeaveCountDelta(1.5)).toBeNull();
    expect(parseLeaveCountDelta('3')).toBeNull();
    expect(parseLeaveCountDelta(Number.NaN)).toBeNull();
  });

  it('拒絕異常大的增量（防竄改灌爆紀錄）', () => {
    expect(parseLeaveCountDelta(MAX_LEAVE_COUNT_DELTA)).toBe(MAX_LEAVE_COUNT_DELTA);
    expect(parseLeaveCountDelta(MAX_LEAVE_COUNT_DELTA + 1)).toBeNull();
  });
});

describe('pendingLeaveDelta', () => {
  it('只回報尚未送出的離開次數（續學／多次送出不重複計）', () => {
    expect(pendingLeaveDelta(5, 2)).toBe(3);
    expect(pendingLeaveDelta(2, 2)).toBe(0);
  });

  it('已回報數大於總數時不回傳負數', () => {
    expect(pendingLeaveDelta(1, 4)).toBe(0);
  });
});

describe('shouldTrackLeave', () => {
  it('驗證模式開啟、已加入、未完課才偵測', () => {
    expect(shouldTrackLeave({ preventLeave: true, joined: true, completed: false })).toBe(true);
  });

  it('學習模式（未開啟）不偵測', () => {
    expect(shouldTrackLeave({ preventLeave: false, joined: true, completed: false })).toBe(false);
  });

  it('尚未加入或已完課不偵測', () => {
    expect(shouldTrackLeave({ preventLeave: true, joined: false, completed: false })).toBe(false);
    expect(shouldTrackLeave({ preventLeave: true, joined: true, completed: true })).toBe(false);
  });
});

describe('leaveWarningLevel', () => {
  it('0 次無警告、1–2 次黃色、3 次以上紅色（與一般測驗一致）', () => {
    expect(leaveWarningLevel(0)).toBeNull();
    expect(leaveWarningLevel(1)).toBe('warning');
    expect(leaveWarningLevel(2)).toBe('warning');
    expect(leaveWarningLevel(3)).toBe('danger');
    expect(leaveWarningLevel(10)).toBe('danger');
  });
});
