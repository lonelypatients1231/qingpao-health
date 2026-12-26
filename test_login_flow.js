/* 登录入口：先后台自动登录，失败才提示打开登录页 */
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
  const PREFS={};
  let bgResult={ok:true,reused:true}, bgCalls=0, loginCalls=0;
  window.TricyBridge={platform:()=>'android',getToken:()=>'t',getTokenAt:()=>Date.now(),setToken(){},clearToken(){},
   getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
   login(){ loginCalls++; },
   backgroundLogin(id){ bgCalls++; setTimeout(()=>window.__bridgeResult(id,JSON.stringify(bgResult)),5); },
   fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,data:{sleep:[],acts:[]},at:Date.now()})),5),
   weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5)};
  for(let i=0;i<80 && typeof window.P!=='object';i++) await wait(50);

  console.log('--- 1) 后台登录成功：不打开登录页 ---');
  bgResult={ok:true,reused:true}; bgCalls=0; loginCalls=0;
  window.P.login();
  await wait(150);
  ok(bgCalls===1, '先调用 backgroundLogin');
  ok(loginCalls===0, '成功后不打开登录页');
  ok(window.__loginBusy===false, '忙碌标志已释放');

  console.log('--- 2) 后台登录失败：提示用户，打开登录页需用户确认 ---');
  bgResult={ok:false,needManual:true}; bgCalls=0; loginCalls=0;
  // 清掉可能残留的确认框
  try{ window.closeConfirm(); }catch(e){}
  window.P.login();
  await wait(120);
  ok(bgCalls===1, '调用过后台登录');
  ok(loginCalls===0, '失败后不自动打开登录页（避免页面突然跳出）');
  const cf=window.document.getElementById('cfMask');
  ok(cf && !cf.classList.contains('hidden'), '出现「需要手动登录」提示框');
  ok(/打开登录页/.test(cf.textContent), '提示框有「打开登录页」按钮');
  cf.querySelector('.cf-ok').click();
  await wait(50);
  ok(loginCalls===1, '用户确认后才打开登录页');

  console.log('--- 3) 直接打开登录页入口仍保留 ---');
  loginCalls=0;
  window.P.openLoginPage();
  ok(loginCalls===1, 'P.openLoginPage() 直接进登录页');
  ok(/TricyBridge\.login\(\)/.test(window.openLoginPage.toString()), '入口调用原生 login()');

  console.log('--- 4) 没有 backgroundLogin 的旧原生：直接打开登录页 ---');
  delete window.TricyBridge.backgroundLogin;
  loginCalls=0;
  window.P.login();
  await wait(50);
  ok(loginCalls===1, '兼容旧原生');
  window.TricyBridge.backgroundLogin=function(id){ setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false,needManual:true})),5); };

  console.log('--- 5) 后台登录进行中不重复发起 ---');
  bgCalls=0;
  bgResult={ok:false,needManual:true};
  window.TricyBridge.backgroundLogin=function(id){ bgCalls++; setTimeout(()=>window.__bridgeResult(id,JSON.stringify(bgResult)),40); };
  try{ window.closeConfirm(); }catch(e){}
  window.P.login(); window.P.login();
  await wait(200);
  ok(bgCalls===1, '连点只发起一次（实际 '+bgCalls+' 次）');
  ok(window.__loginBusy===false, '结束后释放忙碌标志');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
