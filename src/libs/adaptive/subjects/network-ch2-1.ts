/**
 * 學科設定：電腦網路 2.1 有線傳輸媒體（高中電腦網路課）
 * 知識圖譜：傳輸媒體概論 → 雙絞線 → 同軸電纜 → 光纖（線性前置鏈，4 個知識點）
 * 每題為單選題：options 為選項、answerIndex 為正解索引（只存在伺服器端，
 * 派題 API 會剝除）、explanation 為作答後顯示的一句話解析，結尾固定為
 * 「所以答案是 X」，X 逐字等於 options[answerIndex]。
 * 內容依標準高中電腦網路概論 2.1 有線傳輸媒體範圍編寫，不引用課本頁碼。
 */

import type { ItemBank, KnowledgeGraph } from '../engine';
import type { Subject } from './index';

/** 知識圖譜：傳輸媒體概論 → 雙絞線 → 同軸電纜 → 光纖（線性前置鏈） */
const graph: KnowledgeGraph = {
  nodes: [
    { id: 'k-media', name: '傳輸媒體概論', prerequisites: [] },
    { id: 'k-twisted', name: '雙絞線', prerequisites: ['k-media'] },
    { id: 'k-coax', name: '同軸電纜', prerequisites: ['k-twisted'] },
    { id: 'k-fiber', name: '光纖', prerequisites: ['k-coax'] },
  ],
};

/** 題庫：每題綁定單一知識點，每點 5 題，難度覆蓋 0.2 ~ 0.9 光譜 */
const itemBank: ItemBank = {
  items: [
    // --- 傳輸媒體概論 ---
    {
      id: 'M01',
      knowledgeId: 'k-media',
      difficulty: 0.2,
      prompt: '有線傳輸媒體的訊號沿著實體線路傳送，又稱為哪一種媒體？',
      options: ['非導向式媒體', '導向式媒體', '無線媒體', '廣播媒體'],
      answerIndex: 1,
      explanation: '有線傳輸的訊號要沿著實體線路走，所以屬於導向式媒體，所以答案是 導向式媒體。',
    },
    {
      id: 'M02',
      knowledgeId: 'k-media',
      difficulty: 0.3,
      prompt: '下列何者不是有線傳輸媒體？',
      options: ['雙絞線', '同軸電纜', '光纖', '微波'],
      answerIndex: 3,
      explanation: '微波是靠空氣傳播的無線傳輸方式，其餘三者都要沿著實體線路傳送，所以答案是 微波。',
    },
    {
      id: 'M03',
      knowledgeId: 'k-media',
      difficulty: 0.5,
      prompt: '訊號沿線路傳送，距離愈長、強度愈弱的現象稱為什麼？',
      options: ['衰減', '串音', '反射', '繞射'],
      answerIndex: 0,
      explanation: '訊號強度隨傳輸距離增加而逐漸變弱，就是衰減現象，所以答案是 衰減。',
    },
    {
      id: 'M04',
      knowledgeId: 'k-media',
      difficulty: 0.7,
      prompt: '學校要連接相距 2 公里的兩棟建築，最適合選用哪一種有線傳輸媒體？',
      options: ['Cat5e 雙絞線', '同軸電纜', '光纖', '電話線'],
      answerIndex: 2,
      explanation: '2 公里已超過雙絞線與同軸電纜一般可穩定傳送的距離，只有光纖能勝任，所以答案是 光纖。',
    },
    {
      id: 'M05',
      knowledgeId: 'k-media',
      difficulty: 0.9,
      prompt: '選用傳輸媒體時，下列哪一項不是主要的考量因素？',
      options: ['傳輸速率', '線材顏色', '傳輸距離', '抗干擾能力'],
      answerIndex: 1,
      explanation: '速率、距離與抗干擾能力都會影響傳輸品質，線材顏色則不影響傳輸性能，所以答案是 線材顏色。',
    },
    // --- 雙絞線 ---
    {
      id: 'T01',
      knowledgeId: 'k-twisted',
      difficulty: 0.2,
      prompt: '雙絞線把兩條絕緣銅線互相纏繞，主要目的是什麼？',
      options: ['抵銷電磁干擾', '提高供電電壓', '增加線材顏色', '減少接頭數量'],
      answerIndex: 0,
      explanation: '兩條線纏繞後，感應到的電磁雜訊會互相抵銷，所以答案是 抵銷電磁干擾。',
    },
    {
      id: 'T02',
      knowledgeId: 'k-twisted',
      difficulty: 0.3,
      prompt: '下列哪一種雙絞線在外層包有金屬屏蔽層，抗干擾能力比 UTP 強？',
      options: ['UTP', 'Cat5e', 'STP', 'RJ-45'],
      answerIndex: 2,
      explanation: 'STP 的 S 就是 Shielded，代表包有金屬屏蔽層，所以答案是 STP。',
    },
    {
      id: 'T03',
      knowledgeId: 'k-twisted',
      difficulty: 0.5,
      prompt: '雙絞線在區域網路中最常用的接頭是哪一種？',
      options: ['BNC', 'ST', 'RJ-11', 'RJ-45'],
      answerIndex: 3,
      explanation: '區域網路的雙絞線多半使用 8 芯的 RJ-45 接頭連接電腦與交換器，所以答案是 RJ-45。',
    },
    {
      id: 'T04',
      knowledgeId: 'k-twisted',
      difficulty: 0.7,
      prompt: 'Cat5e 雙絞線在 100 公尺內一般可支援的最高傳輸速率是多少？',
      options: ['10 Mbps', '10 Gbps', '1 Gbps', '100 Gbps'],
      answerIndex: 2,
      explanation: 'Cat5e 是目前校園最常見的佈線等級，在 100 公尺內可支援 1 Gbps，所以答案是 1 Gbps。',
    },
    {
      id: 'T05',
      knowledgeId: 'k-twisted',
      difficulty: 0.9,
      prompt: '辦公室要跑 10 Gbps、距離約 90 公尺，應優先選用哪一種雙絞線？',
      options: ['Cat5e', 'Cat6a', 'Cat3', 'Cat6'],
      answerIndex: 1,
      explanation: 'Cat6 跑 10 Gbps 大約只能到 55 公尺，Cat6a 才能在 100 公尺內穩定跑 10 Gbps，所以答案是 Cat6a。',
    },
    // --- 同軸電纜 ---
    {
      id: 'C01',
      knowledgeId: 'k-coax',
      difficulty: 0.2,
      prompt: '同軸電纜的基本結構是哪一種？',
      options: [
        '兩條銅線互相纏繞',
        '玻璃纖維傳光',
        '中心銅導體外包絕緣層與金屬網',
        '空氣傳播電波',
      ],
      answerIndex: 2,
      explanation: '同軸電纜由中心銅導體、絕緣層、金屬網屏蔽層與外皮同心組成，所以答案是 中心銅導體外包絕緣層與金屬網。',
    },
    {
      id: 'C02',
      knowledgeId: 'k-coax',
      difficulty: 0.3,
      prompt: '同軸電纜中主要用來阻擋外界電磁干擾的是哪一層？',
      options: ['金屬網屏蔽層', '塑膠外皮', '中心導體', '絕緣層'],
      answerIndex: 0,
      explanation: '金屬網屏蔽層包在絕緣層外，能阻擋外界電磁干擾，所以答案是 金屬網屏蔽層。',
    },
    {
      id: 'C03',
      knowledgeId: 'k-coax',
      difficulty: 0.5,
      prompt: '同軸電纜常用的接頭是哪一種？',
      options: ['RJ-45', 'LC', 'RJ-11', 'BNC'],
      answerIndex: 3,
      explanation: '同軸電纜早期用於乙太網路與有線電視，常使用 BNC 接頭，所以答案是 BNC。',
    },
    {
      id: 'C04',
      knowledgeId: 'k-coax',
      difficulty: 0.7,
      prompt: '有線電視使用的同軸電纜，其特性阻抗一般是多少？',
      options: ['50 歐姆', '75 歐姆', '100 歐姆', '600 歐姆'],
      answerIndex: 1,
      explanation: '有線電視系統使用的同軸電纜特性阻抗為 75 歐姆，早期乙太網路用的則是 50 歐姆，所以答案是 75 歐姆。',
    },
    {
      id: 'C05',
      knowledgeId: 'k-coax',
      difficulty: 0.9,
      prompt: '關於同軸電纜與雙絞線的比較，下列敘述何者正確？',
      options: [
        '比雙絞線便宜',
        '比雙絞線柔軟好佈線',
        '抗干擾比雙絞線好但較硬較貴',
        '傳輸距離比光纖長',
      ],
      answerIndex: 2,
      explanation: '同軸電纜有金屬網屏蔽，抗干擾比雙絞線好，但線材較硬、成本較高且不易佈線，所以答案是 抗干擾比雙絞線好但較硬較貴。',
    },
    // --- 光纖 ---
    {
      id: 'F01',
      knowledgeId: 'k-fiber',
      difficulty: 0.2,
      prompt: '光纖傳送訊號時，線路中實際傳送的是什麼？',
      options: ['電流', '光', '聲波', '電波'],
      answerIndex: 1,
      explanation: '光纖以光脈衝在纖芯中傳送訊號，不是用電流，所以答案是 光。',
    },
    {
      id: 'F02',
      knowledgeId: 'k-fiber',
      difficulty: 0.3,
      prompt: '光纖中真正傳導光訊號、位於最內層的部分稱為什麼？',
      options: ['包層', '外皮', '接頭', '纖芯'],
      answerIndex: 3,
      explanation: '光在纖芯中靠全反射前進，包層只是協助把光留在纖芯裡，所以答案是 纖芯。',
    },
    {
      id: 'F03',
      knowledgeId: 'k-fiber',
      difficulty: 0.5,
      prompt: '下列哪一種光纖的纖芯較細，適合長距離傳輸？',
      options: ['單模光纖', '多模光纖', '雙絞線', '同軸電纜'],
      answerIndex: 0,
      explanation: '單模光纖纖芯只有約 9 微米，光沿直線前進、失真小，適合長距離傳輸，所以答案是 單模光纖。',
    },
    {
      id: 'F04',
      knowledgeId: 'k-fiber',
      difficulty: 0.7,
      prompt: '校園內短距離、成本較低的光纖佈線，一般會選用哪一種？',
      options: ['單模光纖', '同軸電纜', '多模光纖', '雙絞線'],
      answerIndex: 2,
      explanation: '多模光纖纖芯較粗、可用較便宜的光源，適合短距離使用，所以答案是 多模光纖。',
    },
    {
      id: 'F05',
      knowledgeId: 'k-fiber',
      difficulty: 0.9,
      prompt: '關於光纖的敘述，下列何者正確？',
      options: [
        '不受電磁干擾',
        '可以用一般銅線接頭',
        '接續施工比雙絞線容易',
        '彎曲不會影響傳輸',
      ],
      answerIndex: 0,
      explanation: '光纖傳的是光而不是電，所以完全不受電磁干擾，但接續施工較難且彎曲過度會增加損耗，所以答案是 不受電磁干擾。',
    },
  ],
};

export const networkCh21Subject: Subject = {
  id: 'network-ch2-1',
  name: '電腦網路 2.1 有線傳輸媒體',
  category: '電腦網路',
  description: '有線傳輸媒體：傳輸媒體概論、雙絞線、同軸電纜與光纖',
  graph,
  itemBank,
  tutor: {
    lessonExampleRule:
      '必須用教室、校園佈線等具體生活實例說明，例如電腦教室的網路線、兩棟建築間的光纖連線',
    formatRule: '一律使用繁體中文與純文字說明，絕對不要使用 LaTeX 語法或圖片語法',
  },
};
