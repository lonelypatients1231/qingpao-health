/* 刷新策略：先显示本地数据 → 后台静默刷新 → 失败不清屏 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const src=fs.readFileSync(path.join(W,'app.js'),'utf8');
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};

function makeDom(){
  const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
   {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
    resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
  return dom.window;
}

(async()=>{
  const window = makeDom();
  const PREFS={}; let netFail=false, fetchCount=0;
  const ACT=(()=>{const d=new Date();d.setHours(20,0,0,0);return {
    startTime:d.getTime(),endTime:d.getTime()+1800000,activityType:56,activeTime:1800000,
    activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total',value:[{fieldName:'distance',floatValue:5000}]},
      {dataTypeName:'com.huawei.continuous.calories.burnt.total',value:[{fieldName:'calories_total',floatValue:320}]}]}};})();

  window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
   getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
   getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
   locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   fetchAsync:(k,d,id)=>{ fetchCount++;
     setTimeout(()=>window.__bridgeResult(id, netFail
       ? JSON.stringify({ok:false,error:'模拟网络错误'})
       : JSON.stringify({ok:true,data:{sleep:[],acts:[ACT],heart:null,hrv:null,stress:null,
           weight:null,zones:null,perf:null,pb:null},at:Date.now()})),5); }};

  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await new Promise(r=>setTimeout(r,50));
  ok(typeof window.reloadAll==='function', '脚本已加载');

  console.log('--- 首次加载 ---');
  await window.reloadAll(true);
  await new Promise(r=>setTimeout(r,320));
  const h1 = window.document.getElementById('homeBody').innerHTML;
  ok(h1.length > 300, '首次有内容（' + h1.length + ' 字符）');
  ok((window.__DATA.acts||[]).length >= 1, '数据已落地');
  ok(!!window.TricyBridge.getPref('lastRefresh',''), '记录刷新时间');

  console.log('--- 刷新失败不清屏 ---');
  const before = window.document.getElementById('homeBody').innerHTML;
  netFail = true;
  await window.reloadAll(true);
  await new Promise(r=>setTimeout(r,320));
  const after = window.document.getElementById('homeBody').innerHTML;
  ok(after.length >= before.length * 0.8, '页面内容保留（' + after.length + ' 字符）');
  ok(!/取数失败/.test(after), '不显示整页错误');
  const tip = window.document.getElementById('refreshTip');
  ok(!!tip && /刷新失败/.test(tip.textContent || ''), '顶部提示刷新失败');
  ok(/本地数据/.test(tip.textContent || ''), '提示仍显示本地数据');
  ok((window.__DATA.acts||[]).length >= 1, '本地数据未被清掉');

  console.log('--- 后台静默刷新 ---');
  netFail = false;
  ok(/var REFRESHING = false/.test(src), '有刷新中标记');
  ok(/if\(REFRESHING\) return/.test(src), '防止重复刷新');
  ok(!/innerHTML = '<div class="empty"><div class="big">⏳<\/div>/.test(
       (src.match(/function reloadAll\(force\)\{[\s\S]*?\n\}/)||[''])[0].replace(/if\(!hasContent\)\{[\s\S]*?\n  \}/, '')),
     '有数据时不再清屏显示加载');
  ok(/hasContent/.test(src), '按「有无本地数据」决定表现');
  ok(/function startAutoRefresh/.test(src), '有定时自动刷新');
  ok(/AUTO_REFRESH_MS/.test(src), '有刷新间隔配置');
  ok(/document\.hidden/.test(src), '后台不刷新（省电）');
  ok(/startAutoRefresh\(\)/.test(src), 'boot 时启动');

  console.log('--- 下拉/顶栏手动刷新 ---');
  ok(/reloadAll\(true\)/.test(src), '手动刷新用 force');
  const pull = (src.match(/function bindPullRefresh[\s\S]*?\n\}/)||[''])[0];
  ok(/reloadAll\(true\)/.test(pull), '下拉刷新触发后台刷新');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
