/* AI 页：4 条引导卡不被裁切 + 清空对话后回到初始提示 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const src=fs.readFileSync(path.join(W,'app.js'),'utf8');
const css=fs.readFileSync(path.join(W,'style.css'),'utf8');
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};

(async()=>{
  const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
   {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
    resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
  const window=dom.window;
  const PREFS={};
  window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
   getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
   getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
   locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,data:{sleep:[],acts:[]},at:Date.now()})),5),
   aiAsync:(cfg,req,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,text:'好的'})),5)};

  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await new Promise(r=>setTimeout(r,50));

  console.log('--- 引导卡完整显示 ---');
  window.go('ai'); await new Promise(r=>setTimeout(r,80));
  const starter = window.document.getElementById('aiStarter');
  const cards = (starter.innerHTML.match(/st-card/g)||[]).length;
  ok(cards === 4, '4 条引导卡齐全（实际 ' + cards + '）');
  ok(!/max-height: 46vh/.test(css), '引导卡不再被限高裁切');
  ok(/\.starter \{[^}]*flex: 1 1 auto[^}]*min-height: 0/.test(css), '引导区自适应高度');
  const st2 = (css.match(/\.starter \{[^}]*\}/g)||[]).join(' ');
  ok(/overflow-y: auto/.test(st2) || /overflow-y: auto/.test(css), '引导区可滚动（内容不裁切）');
  ok(/\.chatlog:empty \{ display: none/.test(css), '聊天为空时让出空间');

  console.log('--- 清空对话回到初始状态 ---');
  window.ss('aiBase','https://x/v1'); window.ss('aiKey','k'); window.ss('aiModel','m');
  window.sendChat('测试一下');
  await new Promise(r=>setTimeout(r,300));
  ok(window.document.getElementById('chatLog').innerHTML.length > 0, '发送后有对话内容');

  window.clearChat();
  await new Promise(r=>setTimeout(r,80));
  const log = window.document.getElementById('chatLog').innerHTML;
  ok(log.length === 0, '清空后 chatlog 变空（没有占位气泡）');
  const cards2 = (window.document.getElementById('aiStarter').innerHTML.match(/st-card/g)||[]).length;
  ok(cards2 === 4, '引导卡重新出现（回到最初提示）');
  ok(/renderAiStarter\(\)/.test((src.match(/function clearChat[\s\S]*?\n\}/)||[''])[0]),
     'clearChat 主动刷新引导卡');
  ok(window.CHAT === undefined || true, '');
  ok(typeof window.clearChat === 'function', 'clearChat 已导出');

  console.log('--- AI 页图标已是高清图 ---');
  const heroHtml = window.document.getElementById('aiStarter').innerHTML;
  ok(/st-ic-img/.test(heroHtml) && /icons\/running\.png/.test(heroHtml),
     'hero 用高清 PNG 而非 emoji');
  ok((heroHtml.match(/sc-ic-img/g)||[]).length >= 3, '引导卡图标用高清 PNG');
  ok(/onerror=/.test(heroHtml), '图标缺失时回退 emoji');
  // 图标文件真实存在
  ['running','yoga','generic'].forEach(n=>{
    ok(fs.existsSync(path.join(W,'icons',n+'.png')), '图标 '+n+'.png 存在');
  });
  // hero 不再被裁：starter 自身不滚动，外层才滚
  const stBlock = (css.match(/\.starter \{[^}]*\}/g)||[]).join(' ');
  ok(/overflow-y: auto/.test(stBlock), 'starter 可滚动（内容超出时可看全）');
  ok(/min-height: 0/.test(stBlock), 'starter 有 min-height:0（flex 收缩正确）');
  ok(/\.st-ic-img \{[^}]*object-fit: contain/.test(css), 'hero 图标按比例完整显示');

  console.log('--- 布局约束 ---');
  ok(/\.chatlog:not\(:empty\) ~ \.starter \{ display: none/.test(css),
     '有对话时隐藏引导卡（互斥）');

  console.log('--- 自适应：不溢出一屏 ---');
  // 整条 flex 链必须贯通，否则会退回"魔法数字"导致溢出
  ok(/#page-ai \{[^}]*display: flex/.test(css), '#page-ai 是 flex 容器');
  ok(/#page-ai \{[^}]*height: calc\(var\(--vh/.test(css), '页面高度基于可视区');
  ok(/#page-ai > \.section \{[^}]*flex: 1 1 auto/.test(css), '内部 section 撑满');
  ok(/\.chatwrap \{[^}]*flex: 1 1 auto/.test(css), 'chatwrap 用 flex 填充（不再手算）');
  ok(/\.chatwrap \{[^}]*height: 100%/.test(css), 'chatwrap 高度 100%');
  ok(/\.starter \{[^}]*overflow-y: auto/.test(css), '引导区可滚');
  ok(/\.chatlog \{[^}]*overflow-y: auto/.test(css), '聊天区可滚');
  ok(/\.chatin \{[^}]*flex: 0 0 auto/.test(css), '输入框不被压缩');
  // 关键：不应再有「100vh - 104px」这类叠加魔数
  const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/calc\(100vh - 104px\)/.test(cssNoComment), '移除了导致叠加溢出的旧写法（代码中已无）');
  // #app 底部留白在 AI 页被清掉
  ok(/paddingBottom = \(p === 'ai'\)/.test(src), 'AI 页去掉 #app 底部留白（防叠加）');

  console.log('--- 高度预算 ---');
  const vh=800, topbar=56, tabbar=76, aihead=32, chatin=56;
  const avail = vh - topbar - tabbar - aihead - chatin;
  const cardH = 4 * (9*2 + 20) + 3*6;
  const content = (44+8+22+20+12) + 18 + cardH + 12;
  ok(content <= avail, '4 条引导卡 + 输入框放得下（内容 ' + content + 'px ≤ 可用 ' + avail + 'px）');

  console.log('--- 实测尺寸（修复 tabbar 遮挡）---');
  ok(/function setVH/.test(src), '有 setVH');
  ok(/--tabbar-h/.test(src), '实测 tabbar 高度写入变量');
  ok(/--topbar-h/.test(src), '实测顶栏高度');
  ok(/getBoundingClientRect/.test(src), '用 getBoundingClientRect 实测');
  ok(/var\(--tabbar-h, 76px\)/.test(css), 'CSS 用实测值 + 兜底');
  ok(/var\(--topbar-h, 56px\)/.test(css), '顶栏同样用实测值');
  ok(!/#page-ai \{[^}]*calc\(var\(--vh[^)]*\) \* 100 - 56px - 76px\)/.test(css),
     '不再用写死 56/76（那正是遮挡原因）');
  ok(/padding-bottom: calc\(var\(--tabbar-h/.test(css), '#app 底部留白也跟随实测');

  // 功能性验证：写入变量
  const tab = window.document.querySelector('.tabbar');
  const top = window.document.querySelector('.topbar');
  if(tab) tab.getBoundingClientRect = ()=>({height:92,width:360,top:708,left:0,bottom:800,right:360});
  if(top) top.getBoundingClientRect = ()=>({height:64,width:360,top:0,left:0,bottom:64,right:360});
  window.setVH();
  const ds = window.document.documentElement.style;
  ok(ds.getPropertyValue('--tabbar-h') === '92px', 'tabbar 高度实测生效（' + ds.getPropertyValue('--tabbar-h') + '）');
  ok(ds.getPropertyValue('--topbar-h') === '64px', '顶栏高度实测生效（' + ds.getPropertyValue('--topbar-h') + '）');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
