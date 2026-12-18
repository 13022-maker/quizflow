import { describe, expect, it } from 'vitest';

import { findAnswerKeyConflicts } from '../answerKeyCheck';
import { AdaptiveEngine } from '../engine';
import { getSubject, listSubjects } from './index';

describe('network-printer-case smoke', () => {
  it('註冊與內容完整', () => {
    const s = getSubject('network-printer-case');

    expect(s.name).toBe('電腦網路案例 科辦印表機');
    expect(listSubjects().map(x => x.id)).toContain('network-printer-case');
    expect(s.graph.nodes.map(n => n.id)).toEqual(['k-ethernet', 'k-ip', 'k-discovery', 'k-security']);
    expect(s.itemBank.items).toHaveLength(20);

    for (const n of s.graph.nodes) {
      const items = s.itemBank.items.filter(i => i.knowledgeId === n.id);

      expect(items).toHaveLength(5);
      expect(items.map(i => i.difficulty).sort()).toEqual([0.2, 0.3, 0.5, 0.7, 0.9]);
      expect(new Set(items.map(i => i.answerIndex)).size).toBeGreaterThanOrEqual(3);

      for (const it of items) {
        expect(it.options).toHaveLength(4);
        expect(it.explanation).toContain(`所以答案是 ${it.options[it.answerIndex]}`);
      }
    }

    expect(findAnswerKeyConflicts(s.itemBank.items)).toEqual([]);
  });

  it('引擎可派題且答對後能推進', async () => {
    const s = getSubject('network-printer-case');
    const eng = new AdaptiveEngine(s.graph, s.itemBank);
    await eng.registerStudent('smoke-student');
    const first = await eng.getNextItem('smoke-student');

    expect(first).not.toBeNull();
    expect(first!.targetKnowledgeId).toBe('k-ethernet');

    for (let i = 0; i < 3; i++) {
      const d = await eng.getNextItem('smoke-student');
      await eng.updateStudentState('smoke-student', d!.item.id, true, 0, 20);
    }
    const next = await eng.getNextItem('smoke-student');

    expect(next).not.toBeNull();
  });
});
