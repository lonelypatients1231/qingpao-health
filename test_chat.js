/* 对话历史持久化：AI 回复必须落盘，重装/重开后能恢复（不能只剩问题） */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
 {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
  resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms||40));
const src=fs.readFileSync(path.join(W,'app.js'),'utf8');

const PREFS={};   // 模拟 SharedPreferences（重装后仍保留）
let aiReply = '好的：今天适合轻松跑 40 分钟。';
let aiFails = false;
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{sleep:[],acts:[],heart:null,hrv:null,stress:null,weight:null,zones:null,perf:null,pb:null},at:Date.now()})),5),
 aiAsync:(cfg,req,id)=>setTimeout(()=>window.__bridgeResult(id, JSON.stringify(
   aiFails ? {ok:false,error:'模型返回空内容'} : {ok:true,text:aiReply})),5)};

(async ()=>{
  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await wait(50);
  await wait(250);
  window.reloadAll();
  await wait(300);

  console.log('--- 发送一轮，AI 回复要落盘 ---');
  window.ss('aiBase','https://api.test/v1');
  window.ss('aiKey','sk-x');
  window.ss('aiModel','test-model');
  window.sendChat('今天能练吗');
  await wait(300);

  let lsChat=''; try{ lsChat = window.localStorage.getItem('chat') || ''; }catch(e){}
  const saved = PREFS['chat'] || lsChat;
  ok(saved.length > 0, '对话已写入存储');
  const arr = JSON.parse(saved || '[]');
  ok(arr.length >= 2, '存储里至少 2 条（问 + 答），实际 ' + arr.length);
  ok(arr.some(m=>m.role==='user'), '含用户问题');
  ok(arr.some(m=>m.role==='bot' && /轻松跑/.test(m.text)), '含 AI 回复正文 ← 本次 bug');

  console.log('--- 失败也要记录 ---');
  aiFails = true;
  window.sendChat('再问一次');
  await wait(300);
  const arr2 = JSON.parse(PREFS['chat'] || '[]');
  ok(arr2.some(m=>m.role==='bot' && m.err && /空内容/.test(m.text)), '失败提示也存入历史');

  console.log('--- 模拟重装：清掉会话内存 + localStorage，只留原生存储 ---');
  aiFails = false;
  const keepPrefs = PREFS['chat'];
  try{ window.localStorage.removeItem('chat'); }catch(e){}
  // 清空界面上的对话
  window.document.getElementById('chatLog').innerHTML = '';
  window.restoreChat();
  await wait(80);
  const logHtml = window.document.getElementById('chatLog').innerHTML;
  ok(/健康助手/.test(logHtml), '恢复出健康助手气泡（不再只剩问题）');
  ok(/轻松跑/.test(logHtml), '恢复出 AI 回复正文');
  ok((logHtml.match(/class="who"/g)||[]).length >= 2, '用户与助手都在');
  ok(/err/.test(logHtml), '失败记录也恢复');

  console.log('--- 同时写原生存储 ---');
  const pSrc = (src.match(/function persistChat\(\)\{[\s\S]*?\n\}/)||[''])[0];
  ok(/localStorage\.setItem/.test(pSrc), '写 localStorage');
  ok(/putPref\('chat'/.test(pSrc), '写原生 SharedPreferences');
  ok(/function persistChat/.test(src) && (src.match(/persistChat\(\)/g)||[]).length >= 4,
     '多处调用（用户/成功/失败/catch）');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
