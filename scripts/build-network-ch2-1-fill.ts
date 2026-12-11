/**
 * 產生 public/practice/network-ch2-1-fill.html —— 「電腦網路 2.1 有線傳輸媒體」填充題練習，
 * 套用靜態填空練習頁殼（src/lib/exportFillBlankPracticePage.ts）。
 *
 * 範圍：標準高中電腦網路概論 2.1 有線傳輸媒體（傳輸媒體概論、雙絞線、同軸電纜、光纖，
 * 各 10 題，共 40 題）。內容不引用課本頁碼、不引用課本原文。
 * 題目改寫原則：填空題與適性學習單元的單選題題幹不同寫法，空格答案盡量短且唯一，
 * 需要特定寫法的（英文縮寫、含單位的速率）在題幹括號註明格式。
 *
 * 產出三份：完整版 network-ch2-1-fill.html（40 題）、第一回 -1.html（前 20 題）、
 * 第二回 -2.html（後 20 題）。
 *
 * 用法：npx tsx scripts/build-network-ch2-1-fill.ts
 * 改題目只改這支，再重跑產生 HTML；不要直接手改產出的 HTML。
 */
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FillBlankPracticeQuestion } from '../src/lib/exportFillBlankPracticePage';
import { buildFillBlankPracticePageHtml, selectFillBlankQuestions } from '../src/lib/exportFillBlankPracticePage';

type Item = { id: string; group: string; body: string; answer: string; explanation: string };

const G_MEDIA = '2.1 傳輸媒體概論';
const G_TWISTED = '2.1 雙絞線';
const G_COAX = '2.1 同軸電纜';
const G_FIBER = '2.1 光纖';

const ITEMS: Item[] = [
  // --- 傳輸媒體概論（10 題）---
  { id: 'n01', group: G_MEDIA, body: '訊號沿著實體線路傳送的有線傳輸媒體，又稱為 ___ 媒體。（四個字）', answer: '導向式', explanation: '有線傳輸的訊號要沿著實體線路走，所以屬於導向式媒體。' },
  { id: 'n02', group: G_MEDIA, body: '訊號靠空氣傳播、不沿實體線路傳送的無線傳輸媒體，又稱為 ___ 媒體。（五個字）', answer: '非導向式', explanation: '無線傳輸沒有實體線路引導訊號，所以屬於非導向式媒體。' },
  { id: 'n03', group: G_MEDIA, body: '訊號強度隨傳輸距離增加而逐漸變弱的現象，稱為 ___。（兩個字）', answer: '衰減', explanation: '衰減是指訊號強度隨距離增加而變弱，距離愈長衰減愈明顯。' },
  { id: 'n04', group: G_MEDIA, body: '傳輸媒體依訊號是否沿線路傳送，可分為有線與 ___ 兩大類。（兩個字）', answer: '無線', explanation: '有線媒體沿實體線路傳送訊號，無線媒體則靠空氣或真空傳播。' },
  { id: 'n05', group: G_MEDIA, body: '選擇傳輸媒體時，要考慮傳輸速率、傳輸距離與 ___ 能力。（四個字）', answer: '抗干擾', explanation: '抗干擾能力決定訊號在雜訊環境中是否仍能正確傳送，是選用媒體的重要考量。' },
  { id: 'n06', group: G_MEDIA, body: '兩棟相距 2 公里的建築之間，最適合的有線傳輸媒體是 ___。（兩個字）', answer: '光纖', explanation: '2 公里已超過雙絞線與同軸電纜一般可穩定傳送的距離，只有光纖能勝任。' },
  { id: 'n07', group: G_MEDIA, body: '傳輸媒體的 ___ 是指單位時間內可傳送的資料量。（兩個字）', answer: '頻寬', explanation: '頻寬愈大，單位時間內可傳送的資料量愈多。' },
  { id: 'n08', group: G_MEDIA, body: '外界電磁波可能對傳輸中的訊號造成 ___，使資料出錯。（兩個字）', answer: '干擾', explanation: '電磁干擾會讓訊號失真，是佈線時要盡量避免的因素。' },
  { id: 'n09', group: G_MEDIA, body: '有線傳輸媒體包含雙絞線、同軸電纜與 ___ 三種。（兩個字）', answer: '光纖', explanation: '雙絞線、同軸電纜與光纖是本單元介紹的三種有線傳輸媒體。' },
  { id: 'n10', group: G_MEDIA, body: '訊號在傳輸過程中受到外界因素影響而失真，混入的無用訊號稱為 ___。（兩個字）', answer: '雜訊', explanation: '雜訊是傳輸過程中混入的無用訊號，會降低訊號的正確性。' },
  // --- 雙絞線（10 題）---
  { id: 'n11', group: G_TWISTED, body: '雙絞線由兩條 ___ 銅線互相纏繞而成。（兩個字）', answer: '絕緣', explanation: '雙絞線的兩條銅線外層都有絕緣皮，纏繞後才不會短路。' },
  { id: 'n12', group: G_TWISTED, body: '兩條銅線互相纏繞的目的是抵銷 ___ 干擾。（兩個字）', answer: '電磁', explanation: '纏繞後兩條線感應到的電磁雜訊會互相抵銷，訊號更穩定。' },
  { id: 'n13', group: G_TWISTED, body: '沒有金屬屏蔽層的雙絞線稱為 ___。（填英文縮寫）', answer: 'UTP', explanation: 'UTP 是 Unshielded Twisted Pair，沒有金屬屏蔽層，成本低、佈線容易。' },
  { id: 'n14', group: G_TWISTED, body: '包有金屬屏蔽層、抗干擾能力比 UTP 強的雙絞線稱為 ___。（填英文縮寫）', answer: 'STP', explanation: 'STP 是 Shielded Twisted Pair，包有金屬屏蔽層，抗干擾能力較強。' },
  { id: 'n15', group: G_TWISTED, body: '雙絞線在區域網路中最常用的接頭是 ___。（填英文）', answer: 'RJ-45', explanation: '區域網路的雙絞線多半使用 8 芯的 RJ-45 接頭連接電腦與交換器。' },
  { id: 'n16', group: G_TWISTED, body: 'RJ-45 接頭共有 ___ 芯。（填阿拉伯數字）', answer: '8', explanation: 'RJ-45 接頭有 8 個接點，對應雙絞線的 4 對、共 8 條銅線。' },
  { id: 'n17', group: G_TWISTED, body: 'Cat5e 雙絞線在 100 公尺內可支援 ___ 的傳輸速率。（填英文，如 1 Gbps）', answer: '1 Gbps', explanation: 'Cat5e 是校園最常見的佈線等級，在 100 公尺內可支援 1 Gbps。' },
  { id: 'n18', group: G_TWISTED, body: '要跑 10 Gbps、距離約 90 公尺，應選用 ___ 雙絞線。（填英文）', answer: 'Cat6a', explanation: 'Cat6 跑 10 Gbps 大約只能到 55 公尺，Cat6a 才能在 100 公尺內穩定跑 10 Gbps。' },
  { id: 'n19', group: G_TWISTED, body: 'Cat6 雙絞線跑 10 Gbps 時，傳輸距離大約只有 ___ 公尺。（填阿拉伯數字）', answer: '55', explanation: 'Cat6 的 10 Gbps 傳輸距離約 55 公尺，超過就容易出錯，要更遠應改用 Cat6a。' },
  { id: 'n20', group: G_TWISTED, body: '雙絞線的優點是成本低、佈線容易，缺點是傳輸距離較 ___。（兩個字）', answer: '短', explanation: '雙絞線訊號衰減較快，傳輸距離比同軸電纜與光纖短。' },
  // --- 同軸電纜（10 題）---
  { id: 'n21', group: G_COAX, body: '同軸電纜中心導體的材質通常是 ___。（一個字）', answer: '銅', explanation: '同軸電纜的中心是一條銅導體，外面包著絕緣層與金屬網。' },
  { id: 'n22', group: G_COAX, body: '同軸電纜中包覆中心導體、防止短路的是 ___ 層。（兩個字）', answer: '絕緣', explanation: '絕緣層隔開中心導體與外層金屬網，避免兩者接觸短路。' },
  { id: 'n23', group: G_COAX, body: '同軸電纜外層用來阻擋電磁干擾的是金屬網 ___ 層。（兩個字）', answer: '屏蔽', explanation: '金屬網屏蔽層包在絕緣層外，能阻擋外界電磁干擾。' },
  { id: 'n24', group: G_COAX, body: '同軸電纜常用的接頭是 ___。（填英文）', answer: 'BNC', explanation: '同軸電纜早期用於乙太網路與有線電視，常使用 BNC 接頭。' },
  { id: 'n25', group: G_COAX, body: '有線電視使用的同軸電纜，特性阻抗為 ___ 歐姆。（填阿拉伯數字）', answer: '75', explanation: '有線電視系統使用的同軸電纜特性阻抗為 75 歐姆。' },
  { id: 'n26', group: G_COAX, body: '早期乙太網路使用的同軸電纜，特性阻抗為 ___ 歐姆。（填阿拉伯數字）', answer: '50', explanation: '早期乙太網路使用的同軸電纜特性阻抗為 50 歐姆，與有線電視的 75 歐姆不同。' },
  { id: 'n27', group: G_COAX, body: '同軸電纜有金屬網屏蔽，抗干擾能力比雙絞線 ___。（兩個字）', answer: '較好', explanation: '金屬網屏蔽讓同軸電纜的抗干擾能力比沒有屏蔽的雙絞線好。' },
  { id: 'n28', group: G_COAX, body: '同軸電纜的缺點是線材較硬、成本較 ___。（兩個字）', answer: '高', explanation: '同軸電纜結構較複雜，成本比雙絞線高，線材也較硬、不易佈線。' },
  { id: 'n29', group: G_COAX, body: '有線電視訊號常透過 ___ 電纜傳送到家中。（兩個字）', answer: '同軸', explanation: '有線電視多半以同軸電纜把訊號從戶外傳送到家中的電視機。' },
  { id: 'n30', group: G_COAX, body: '同軸電纜的傳輸速率與距離表現介於雙絞線與 ___ 之間。（兩個字）', answer: '光纖', explanation: '三種有線媒體中，雙絞線最慢最短，同軸電纜居中，光纖最快最遠。' },
  // --- 光纖（10 題）---
  { id: 'n31', group: G_FIBER, body: '光纖傳送訊號時，線路中傳送的是 ___ 訊號。（一個字）', answer: '光', explanation: '光纖以光脈衝傳送訊號，不是用電流。' },
  { id: 'n32', group: G_FIBER, body: '光纖最內層、真正傳導光的部分稱為 ___。（兩個字）', answer: '纖芯', explanation: '光在纖芯中靠全反射前進，是光纖真正傳導光的部分。' },
  { id: 'n33', group: G_FIBER, body: '包覆在纖芯外層、協助把光留在纖芯裡的是 ___。（兩個字）', answer: '包層', explanation: '包層的折射率比纖芯低，能讓光在纖芯內全反射、不跑出去。' },
  { id: 'n34', group: G_FIBER, body: '光在光纖中前進的方式是 ___ 反射。（兩個字）', answer: '全', explanation: '光在纖芯與包層的交界面發生全反射，才能沿著光纖一直前進。' },
  { id: 'n35', group: G_FIBER, body: '纖芯較細、適合長距離傳輸的是 ___ 光纖。（兩個字）', answer: '單模', explanation: '單模光纖纖芯只有約 9 微米，光沿直線前進、失真小，適合長距離傳輸。' },
  { id: 'n36', group: G_FIBER, body: '纖芯較粗、適合短距離傳輸的是 ___ 光纖。（兩個字）', answer: '多模', explanation: '多模光纖纖芯較粗、可用較便宜的光源，適合短距離使用。' },
  { id: 'n37', group: G_FIBER, body: '單模光纖的纖芯直徑大約是 ___ 微米。（填阿拉伯數字）', answer: '9', explanation: '單模光纖的纖芯直徑約 9 微米，比多模光纖細得多。' },
  { id: 'n38', group: G_FIBER, body: '光纖最大的優點之一是不受 ___ 干擾。（兩個字）', answer: '電磁', explanation: '光纖傳的是光而不是電，所以完全不受電磁干擾。' },
  { id: 'n39', group: G_FIBER, body: '光纖的缺點是成本高、接續施工較 ___。（兩個字）', answer: '難', explanation: '光纖接續需要專用工具與技術，施工比雙絞線困難。' },
  { id: 'n40', group: G_FIBER, body: '光纖的傳輸速率高、傳輸距離 ___，適合做骨幹網路。（兩個字）', answer: '長', explanation: '光纖傳輸距離長、速率高，常做為連接大樓或校園的骨幹網路。' },
];

const questions: FillBlankPracticeQuestion[] = ITEMS.map((item) => {
  const { practiceQuestions, skipped } = selectFillBlankQuestions({
    groupLabel: item.group,
    questions: [{ type: 'short_answer', body: item.body, correctAnswers: [item.answer], explanation: item.explanation }],
  });
  if (skipped || practiceQuestions.length !== 1) {
    throw new Error(`${item.id} 轉換失敗：題幹必須剛好有一個 ___ 空格`);
  }
  return practiceQuestions[0]!;
});

// 完整版 40 題 + 兩份 20 題分回練習（前 20 題、後 20 題）
const PART_SIZE = 20;

const PAGES = [
  { file: 'network-ch2-1-fill.html', title: '電腦網路 2.1 有線傳輸媒體 填充題練習', from: 0, to: questions.length },
  { file: 'network-ch2-1-fill-1.html', title: '電腦網路 2.1 有線傳輸媒體 填充題練習（第一回）', from: 0, to: PART_SIZE },
  { file: 'network-ch2-1-fill-2.html', title: '電腦網路 2.1 有線傳輸媒體 填充題練習（第二回）', from: PART_SIZE, to: questions.length },
];

const outDir = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'public', 'practice');
for (const page of PAGES) {
  const pageQuestions = questions.slice(page.from, page.to);
  const html = buildFillBlankPracticePageHtml({
    title: page.title,
    kick: '電腦網路 2.1 有線傳輸媒體',
    enSubtitle: `依標準高中電腦網路概論 2.1 有線傳輸媒體範圍編寫（共 ${pageQuestions.length} 題）；不引用課本頁碼。`,
    questions: pageQuestions,
  });
  writeFileSync(join(outDir, page.file), html);
  console.log(`已產生 ${page.file}（${pageQuestions.length} 題）`);
}
