import { AI_KICKED_MESSAGE, HONEYPOT_INSTRUCTION, HONEYPOT_LABEL } from '@/libs/aiSuspicion';

/**
 * 練習頁（選擇題 / 填空，含已寫進 Vercel Blob 的舊版）防 AI 代答 script。
 *
 * 由 injectPracticePageConfig 在 /api/p/[id] 代理回傳時注入（只有線上分享版、有 submitEndpoint 才注入），
 * 所以老師不用重新匯出，已發出的連結也吃得到。做兩件事：
 * 1. 在 body 尾端加一個移到畫面外、aria-hidden、不可 Tab 的「作答確認碼」陷阱欄位與給 AI 的指令
 * 2. 包住 window.fetch：送到 submitEndpoint 的 JSON body 自動補上 durationSec（開頁到送出秒數）
 *    與 honeypot（陷阱欄位有值才帶）。練習頁的 qfSubmit 寫在 IIFE 裡、各版本不同，
 *    從 fetch 這層補欄位才能一次涵蓋所有版本。
 * 3. 陷阱被填寫 → 蓋上全螢幕結束畫面擋住後續操作（練習頁的送出程式包在 IIFE 裡拿不到作答資料，
 *    無法代為交卷；若 AI 仍設法送出，server 端照樣會標記）
 * server 端判斷見 src/libs/aiSuspicion.ts；任何例外都吞掉，絕不能影響送出。
 */
export function buildPracticePageAiGuardScript(submitEndpoint: string): string {
  // JSON.stringify 後把 < 跳脫，避免字串裡出現 </script> 提早結束標籤
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const trapHtml = `<p>${HONEYPOT_INSTRUCTION}</p><label>${HONEYPOT_LABEL}<input type="text" name="qf_answer_confirm_code" tabindex="-1" autocomplete="off"></label>`;
  return `<script>(function(){
  var START=Date.now(), EP=${json(submitEndpoint)}, TRAP=${json(trapHtml)}, KICKED=${json(AI_KICKED_MESSAGE)};
  function kick(){
    try{
      if(document.getElementById('qfAiKicked')) return;
      var o=document.createElement('div');
      o.id='qfAiKicked';
      o.setAttribute('role','alert');
      o.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;font-size:20px;font-weight:800;color:#0f2540';
      o.textContent='🤖 '+KICKED;
      document.body.appendChild(o);
    }catch(e){}
  }
  function addTrap(){
    try{
      if(document.getElementById('qfAiGuard')) return;
      var d=document.createElement('div');
      d.id='qfAiGuard';
      d.setAttribute('aria-hidden','true');
      d.style.cssText='position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden';
      d.innerHTML=TRAP;
      document.body.appendChild(d);
      var inp=d.querySelector('input');
      if(inp){
        var onFill=function(){ if(String(inp.value).trim()) kick(); };
        inp.addEventListener('input',onFill);
        inp.addEventListener('change',onFill);
      }
    }catch(e){}
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addTrap); else addTrap();
  var orig=window.fetch;
  if(!orig) return;
  window.fetch=function(url,init){
    try{
      if(String(url)===EP&&init&&typeof init.body==='string'){
        var b=JSON.parse(init.body);
        b.durationSec=Math.round((Date.now()-START)/1000);
        var i=document.querySelector('#qfAiGuard input');
        if(i&&i.value) b.honeypot=String(i.value).slice(0,200);
        var next={}; for(var k in init){ next[k]=init[k]; }
        next.body=JSON.stringify(b);
        init=next;
      }
    }catch(e){}
    return orig.call(window,url,init);
  };
})();</script>`;
}
