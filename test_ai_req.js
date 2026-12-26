/* AI 提问请求：思考开关真的传给原生、当前问题不重复、历史只带6条；设置面板入口 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms||30));

(async()=>{
  const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
   {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
    resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
  const window=dom.window;
  const PREFS={}; let reqs=[]; let reply='好的'; let aiDelay=5;
  window.TricyBridge={platform:()=>'android',getToken:()=>'t',getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
   getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
   aiAsync:(cfg,req,id)=>{ reqs.push({cfg:JSON.parse(cfg),req:JSON.parse(req)});
     setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,text:reply})),aiDelay); },
   fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5)};

  for(let i=0;i<80 && typeof window.sendChat!=='function';i++) await wait(50);
  window.ss('aiBase','https://api.test/v1'); window.ss('aiKey','sk-x'); window.ss('aiModel','m');
  window.ss('aiThinking','0');

  console.log('--- 思考关闭真正传到原生 ---');
  window.sendChat('问题一');
  await wait(120);
  ok(reqs.length===1, '发出一次请求');
  ok(reqs[0].cfg.thinking===false, 'cfg.thinking=false（关闭）');
  window.ss('aiThinking','1');
  window.sendChat('问题二');
  await wait(120);
  ok(reqs.length===2 && reqs[1].cfg.thinking===true, '开启时 cfg.thinking=true');

  console.log('--- 当前问题不重复，历史正确 ---');
  const m2=reqs[1].req.messages;
  ok(m2[m2.length-1].content==='问题二', '最后一条是当前问题');
  ok(m2.filter(m=>m.role==='user' && m.content==='问题二').length===1, '当前问题只出现一次');
  ok(m2.some(m=>m.role==='user' && m.content==='问题一'), '历史含上一个问题');
  ok(m2.some(m=>m.role==='assistant' && m.content==='好的'), '历史含上一个回答');
  ok(m2[0].role==='system', 'system 在首条');

  console.log('--- 等待文案不能说“正在思考” ---');
  window.ss('aiThinking','0');
  reply='第二条';
  aiDelay=200;
  window.sendChat('问题三');
  await wait(40);
  const bubbles=window.document.querySelectorAll('#chatLog .msg');
  const pendingText=bubbles[bubbles.length-1].textContent;
  ok(/正在请求模型/.test(pendingText), '等待文案为“正在请求模型”（'+pendingText+'）');
  ok(!/正在思考/.test(pendingText), '思考关闭时不再说“正在思考”');
  await wait(250);
  aiDelay=5;

  console.log('--- 设置里的“查看 AI 能看到的数据”按最近提问展示 ---');
  window.ss('aiThinking','0');
  window.ss('aiModel','m');
  reply='好的';
  await wait(150);
  window.sendChat('我上次跑步是什么时候');
  await wait(120);
  window.showAiData();
  await wait(40);
  const viewer=window.document.getElementById('viewMask');
  ok(viewer && !viewer.classList.contains('hidden'), '数据查看器打开');
  const txt=viewer.querySelector('pre').textContent;
  ok(/提问：我上次跑步是什么时候/.test(txt), '查看器标明最近一次提问');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
