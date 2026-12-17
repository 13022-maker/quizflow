/**
 * 學科設定：電腦網路案例 科辦印表機（高中電腦網路課，2.1/2.2 銜接補充）
 * 知識圖譜：有線連接 → IP 與私有位址 → Bonjour 與 AirPrint → Wi-Fi Direct 與安全列印（線性前置鏈，4 個知識點）
 * 每題為單選題：options 為選項、answerIndex 為正解索引（只存在伺服器端，
 * 派題 API 會剝除）、explanation 為作答後顯示的一句話解析，結尾固定為
 * 「所以答案是 X」，X 逐字等於 options[answerIndex]。
 * 案例資料已遮蔽：不含任何密碼、PIN、序號或完整 IP，位址僅以 172.16.x.x 示意。
 */

import type { ItemBank, KnowledgeGraph } from '../engine';
import type { Subject } from './index';

/** 知識圖譜：有線連接 → IP 與私有位址 → Bonjour 與 AirPrint → Wi-Fi Direct 與安全列印（線性前置鏈） */
const graph: KnowledgeGraph = {
  nodes: [
    { id: 'k-ethernet', name: '有線連接', prerequisites: [] },
    { id: 'k-ip', name: 'IP 與私有位址', prerequisites: ['k-ethernet'] },
    { id: 'k-discovery', name: 'Bonjour 與 AirPrint', prerequisites: ['k-ip'] },
    { id: 'k-security', name: 'Wi-Fi Direct 與安全列印', prerequisites: ['k-discovery'] },
  ],
};

/** 題庫：每題綁定單一知識點，每點 5 題，難度覆蓋 0.2 ~ 0.9 光譜 */
const itemBank: ItemBank = {
  items: [
    // --- 有線連接 ---
    {
      id: 'ET01',
      knowledgeId: 'k-ethernet',
      difficulty: 0.2,
      prompt: '科辦印表機資訊報告寫著 Ethernet: Connected，代表這台印表機目前用什麼方式連上網路？',
      options: ['網路線（有線）', '藍牙', '紅外線', '衛星'],
      answerIndex: 0,
      explanation: 'Ethernet 是有線乙太網路，Connected 表示網路線已接通，所以答案是 網路線（有線）。',
    },
    {
      id: 'ET02',
      knowledgeId: 'k-ethernet',
      difficulty: 0.3,
      prompt: '有線乙太網路遵循的國際標準系列是哪一個？',
      options: ['IEEE 802.11', 'IEEE 802.15', 'IEEE 802.3', 'USB 3.0'],
      answerIndex: 2,
      explanation: '有線乙太網路遵循 IEEE 802.3，802.11 則是 Wi-Fi 的標準，所以答案是 IEEE 802.3。',
    },
    {
      id: 'ET03',
      knowledgeId: 'k-ethernet',
      difficulty: 0.5,
      prompt: '報告註明「有線連接時無線連線不可用」，這句話的意思是什麼？',
      options: ['印表機壞了', '插著網路線時，印表機的 Wi-Fi 連線會停用', '手機不能上網', '網路線和 Wi-Fi 會互相加速'],
      answerIndex: 1,
      explanation: '這台印表機同一時間只用一種連接方式，插網路線時就停用它自己的 Wi-Fi 連線，所以答案是 插著網路線時，印表機的 Wi-Fi 連線會停用。',
    },
    {
      id: 'ET04',
      knowledgeId: 'k-ethernet',
      difficulty: 0.7,
      prompt: '印表機插網路線、手機連 Wi-Fi，手機卻能把文件送到印表機，原因是？',
      options: ['手機和印表機用藍牙直連', '有線和無線設備接在同一個區域網路裡互通', '文件先傳到衛星再下來', '印表機自己會收手機訊號'],
      answerIndex: 1,
      explanation: '交換器和無線基地台把有線與無線設備接成同一個區域網路，彼此就能互通，所以答案是 有線和無線設備接在同一個區域網路裡互通。',
    },
    {
      id: 'ET05',
      knowledgeId: 'k-ethernet',
      difficulty: 0.9,
      prompt: '固定放在科辦的印表機適合插網路線而不是連 Wi-Fi，主要理由是什麼？',
      options: ['網路線比較便宜', '插線就不用 IP 位址', '插線後任何人都能印', '有線連接較穩定、不易受無線干擾'],
      answerIndex: 3,
      explanation: '固定設備插網路線連接穩定、不受無線干擾影響，也不會佔用 Wi-Fi 頻寬，所以答案是 有線連接較穩定、不易受無線干擾。',
    },
    // --- IP 與私有位址 ---
    {
      id: 'IP01',
      knowledgeId: 'k-ip',
      difficulty: 0.2,
      prompt: '印表機在網路上有一個 172.16.x.x 形式的位址，這種位址稱為什麼？',
      options: ['MAC 位址', 'SSID', 'IP 位址', '座號'],
      answerIndex: 2,
      explanation: '172.16.x.x 這種四段數字是設備在網路上的 IP 位址，所以答案是 IP 位址。',
    },
    {
      id: 'IP02',
      knowledgeId: 'k-ip',
      difficulty: 0.3,
      prompt: '172.16.x.x 這類只能在校園或家裡內部網路使用的位址，稱為什麼？',
      options: ['公開位址', '私有位址', '廣播位址', '網域名稱'],
      answerIndex: 1,
      explanation: '172.16 開頭的位址屬於私有位址範圍，只在內部網路使用，所以答案是 私有位址。',
    },
    {
      id: 'IP03',
      knowledgeId: 'k-ip',
      difficulty: 0.5,
      prompt: '下列哪一個範圍是私有 IP 位址的範圍？',
      options: ['172.16.0.0/12', '8.8.8.0/24', '1.1.1.0/24', '203.0.113.0/24'],
      answerIndex: 0,
      explanation: '私有位址範圍包含 172.16.0.0/12，也就是 172.16 到 172.31 開頭的位址，所以答案是 172.16.0.0/12。',
    },
    {
      id: 'IP04',
      knowledgeId: 'k-ip',
      difficulty: 0.7,
      prompt: '兩台設備拿到完全相同的 IP 位址，會發生什麼事？',
      options: ['速度變兩倍', 'IP 衝突，兩台都可能連不上網路', '自動變成一台', '完全沒影響'],
      answerIndex: 1,
      explanation: '同一網路裡 IP 位址必須唯一，兩台相同會造成 IP 衝突，資料不知道要送給誰，所以答案是 IP 衝突，兩台都可能連不上網路。',
    },
    {
      id: 'IP05',
      knowledgeId: 'k-ip',
      difficulty: 0.9,
      prompt: '手機在學校 Wi-Fi 拿到私有位址，卻能連上外面的網站，靠的是什麼機制？',
      options: ['藍牙', 'Bonjour', 'Wi-Fi Direct', 'NAT 位址轉換'],
      answerIndex: 3,
      explanation: '路由器用 NAT 把內部私有位址轉換成對外的公開位址，手機才能連上外面的網站，所以答案是 NAT 位址轉換。',
    },
    // --- Bonjour 與 AirPrint ---
    {
      id: 'DC01',
      knowledgeId: 'k-discovery',
      difficulty: 0.2,
      prompt: 'iPhone 列印清單自動出現好幾台印表機，不用自己輸入 IP，這是因為印表機有做什麼？',
      options: ['廣播自己的服務讓設備探索', '插了手機的線', '裝了 SIM 卡', '開了藍牙耳機模式'],
      answerIndex: 0,
      explanation: '印表機會在區域網路上宣告自己的列印服務，手機探索到就自動列出來，所以答案是 廣播自己的服務讓設備探索。',
    },
    {
      id: 'DC02',
      knowledgeId: 'k-discovery',
      difficulty: 0.3,
      prompt: 'Apple 設備用來自動探索印表機等服務的技術稱為什麼？',
      options: ['Bonjour', 'Ethernet', 'NAT', 'SSID'],
      answerIndex: 0,
      explanation: 'Bonjour 是 Apple 的零設定服務探索技術，靠 mDNS 在區域網路找服務，所以答案是 Bonjour。',
    },
    {
      id: 'DC03',
      knowledgeId: 'k-discovery',
      difficulty: 0.5,
      prompt: 'iPhone 免裝驅動程式就能列印的 Apple 列印技術稱為什麼？',
      options: ['AirDrop', 'AirPrint', 'AirPlay', 'iCloud'],
      answerIndex: 1,
      explanation: 'AirPrint 是 Apple 的無線列印技術，支援的印表機不用另外裝驅動程式，所以答案是 AirPrint。',
    },
    {
      id: 'DC04',
      knowledgeId: 'k-discovery',
      difficulty: 0.7,
      prompt: 'AirPrint 送出列印工作時，背後主要使用的網路列印協定是什麼？',
      options: ['FTP', 'SMTP', 'IPP', 'DHCP'],
      answerIndex: 2,
      explanation: 'AirPrint 以 IPP（網際網路列印協定）為基礎，把列印工作送到印表機，所以答案是 IPP。',
    },
    {
      id: 'DC05',
      knowledgeId: 'k-discovery',
      difficulty: 0.9,
      prompt: '手機明明連著學校 Wi-Fi，卻看不到科辦印表機，最可能的原因是什麼？',
      options: ['印表機紙用完了', '手機和印表機在不同網段，服務探索被隔開', '手機螢幕太暗', '印表機沒有藍牙'],
      answerIndex: 1,
      explanation: 'Bonjour 探索只在同一個區域網路網段內有效，手機若連到隔離的訪客或學生網段就看不到印表機，所以答案是 手機和印表機在不同網段，服務探索被隔開。',
    },
    // --- Wi-Fi Direct 與安全列印 ---
    {
      id: 'SC01',
      knowledgeId: 'k-security',
      difficulty: 0.2,
      prompt: '報告寫 Wi-Fi Direct: Enabled，代表這台印表機可以做什麼？',
      options: ['自己發出無線訊號讓設備直連', '連上衛星', '變成手機', '自動換碳粉'],
      answerIndex: 0,
      explanation: 'Wi-Fi Direct 讓印表機自己發出無線訊號，設備不用經過基地台就能直連它，所以答案是 自己發出無線訊號讓設備直連。',
    },
    {
      id: 'SC02',
      knowledgeId: 'k-security',
      difficulty: 0.3,
      prompt: 'Wi-Fi Direct 的網路名稱形式是 DIRECT-xx-HP M236 LaserJet，這個名稱稱為什麼？',
      options: ['IP 位址', 'SSID', 'MAC 位址', 'PIN'],
      answerIndex: 1,
      explanation: '無線網路的名稱就叫 SSID，Wi-Fi Direct 發出的訊號也有自己的 SSID，所以答案是 SSID。',
    },
    {
      id: 'SC03',
      knowledgeId: 'k-security',
      difficulty: 0.5,
      prompt: '選科辦印表機時跳出要輸入帳號 admin 和 PIN，這種設計的目的是什麼？',
      options: ['讓列印變慢', '測試手機打字速度', '確認是授權的人才能使用印表機', '幫印表機充電'],
      answerIndex: 2,
      explanation: '安全列印要求輸入帳號和機身專屬 PIN，避免任何連上網路的人都能亂印，所以答案是 確認是授權的人才能使用印表機。',
    },
    {
      id: 'SC04',
      knowledgeId: 'k-security',
      difficulty: 0.7,
      prompt: '印表機的 PIN 應該從哪裡取得，做法才正確？',
      options: ['上網搜尋通用密碼', '看機身貼紙或資訊報告，由本人輸入', '拍照傳到班級群組問大家', '隨便猜四個數字'],
      answerIndex: 1,
      explanation: '每台印表機的 PIN 是機身專屬的，印在貼紙或資訊報告上，應由本人查看輸入、不可外傳，所以答案是 看機身貼紙或資訊報告，由本人輸入。',
    },
    {
      id: 'SC05',
      knowledgeId: 'k-security',
      difficulty: 0.9,
      prompt: '把印有 PIN 和 Wi-Fi Direct 密碼的資訊報告拍照傳出去，會有什麼風險？',
      options: ['完全沒風險', '印表機會自動關機', '手機會沒電', '拿到照片的人就能未授權使用甚至管理這台印表機'],
      answerIndex: 3,
      explanation: '資訊報告上有管理 PIN 和無線密碼，外傳等於把鑰匙交給別人，所以答案是 拿到照片的人就能未授權使用甚至管理這台印表機。',
    },
  ],
};

export const networkPrinterCaseSubject: Subject = {
  id: 'network-printer-case',
  name: '電腦網路案例 科辦印表機',
  category: '電腦網路',
  description: '真實案例：有線連接、IP 與私有位址、Bonjour 與 AirPrint、Wi-Fi Direct 與安全列印',
  graph,
  itemBank,
  tutor: {
    lessonExampleRule:
      '必須用科辦印表機案例說明，例如印表機插網路線、手機連 Wi-Fi 用 AirPrint 列印、選印表機要輸入 admin 與 PIN',
    formatRule: '一律使用繁體中文與純文字說明，絕對不要使用 LaTeX 語法或圖片語法',
  },
};
