import { describe, expect, it } from 'vitest';

import type { Subject } from './subjects';
import { cppSubject } from './subjects/cpp';
import {
  buildAnnotationSystemPrompt,
  buildLessonSystemPrompt,
  HINT_LADDER_RULES,
} from './tutorPrompt';

const subject = cppSubject as Subject;

describe('HINT_LADDER_RULES（家教提示階梯）', () => {
  it('含 L1 反問 → L2 指向 → L3 類比 → L4 變體四階', () => {
    expect(HINT_LADDER_RULES).toContain('L1 反問');
    expect(HINT_LADDER_RULES).toContain('L2 指向');
    expect(HINT_LADDER_RULES).toContain('L3 類比');
    expect(HINT_LADDER_RULES).toContain('L4 變體');
  });

  it('一次只爬一階、等學生回答；L4 還錯才完整講解再考一次', () => {
    expect(HINT_LADDER_RULES).toContain('一次只爬一階');
    expect(HINT_LADDER_RULES).toContain('等學生回答');
    expect(HINT_LADDER_RULES).toContain('回到 L4 再考一次');
  });

  it('四種錯誤類型都有對應回應', () => {
    expect(HINT_LADDER_RULES).toContain('觀念混淆');
    expect(HINT_LADDER_RULES).toContain('數字記錯');
    expect(HINT_LADDER_RULES).toContain('以課本為準');
    expect(HINT_LADDER_RULES).toContain('題目看不懂');
    expect(HINT_LADDER_RULES).toContain('簡單中文');
    expect(HINT_LADDER_RULES).toContain('猜對但不確定');
  });

  it('結尾固定問「下次遇到這種題，你第一步會先想什麼？」', () => {
    expect(HINT_LADDER_RULES).toContain('下次遇到這種題，你第一步會先想什麼？');
  });
});

describe('buildAnnotationSystemPrompt（劃線問答）', () => {
  it('家教定位：不是答案機，含完整提示階梯', () => {
    const prompt = buildAnnotationSystemPrompt(subject);

    expect(prompt).toContain('家教，不是答案機');
    expect(prompt).toContain(HINT_LADDER_RULES);
    expect(prompt).toContain(subject.name);
  });
});

describe('buildLessonSystemPrompt（補強課文）', () => {
  it('保留原格式約定（標題、思考題在最後）', () => {
    const prompt = buildLessonSystemPrompt(subject);

    expect(prompt).toContain('# 課文標題');
    expect(prompt).toContain('## 思考題');
    expect(prompt).toContain('蘇格拉底式教學');
  });

  it('複盤段要判斷錯誤類型，思考題含變體題與結尾反思問', () => {
    const prompt = buildLessonSystemPrompt(subject);

    expect(prompt).toContain('錯誤類型（觀念混淆／數字記錯／題目看不懂／猜對不確定）');
    expect(prompt).toContain('變體題');
    expect(prompt).toContain('下次遇到這種題，你第一步會先想什麼？');
  });

  it('數字不確定提醒以課本為準、不編造', () => {
    expect(buildLessonSystemPrompt(subject)).toContain('不要編造');
  });
});
