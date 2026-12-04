/* 多选 + FIT 导出（zip）+ 导出确认 + 底部悬浮栏 */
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

const PREFS={};
const now=Date.now();
const mk=(offDays,dist,type)=>({startTime:now-offDays*86400e3,
  endTime:now-offDays*86400e3+1800e3,activityType:type||56,activeTime:1800000,
  activitySummary:{dataSummary:[
    {dataTypeName:'com.huawei.continuous.distance.total',value:[{fieldName:'distance',floatValue:dist}]},
    {dataTypeName:'com.huawei.continuous.heart_rate.statistics',value:[{fieldName:'avg',floatValue:140}]}]}});
const ACTS=[mk(0,5000),mk(1,6000),mk(3,7000),mk(10,8000),mk(40,9000)];

window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{sleep:[],acts:ACTS,heart:null,hrv:null,stress:null,weight:null,zones:null,perf:null,pb:null},at:Date.now()})),5),
 exportFit:(json,id)=>{ window.__LAST_SPEC=JSON.parse(json);
   setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,path:'/sdcard/Download/DSH-Go/tricy-fit.zip',count:window.__LAST_SPEC.activities.length})),5); }};

(async ()=>{
  for(let i=0;i<60 && typeof window.reloadAll!=='function';i++) await wait(50);
  window.reloadAll();
  await wait(300);

  console.log('--- FIT 导出基础 ---');
  ok(/function actToFitSpec/.test(src), '有 actToFitSpec');
  ok(/function exportFit/.test(src), '有 exportFit');
  ok(/TricyBridge\.exportFit/.test(src), '走原生导出通道');
  ok(/FitExport/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/FitExport.java'),'utf8')), 'Java 有 FitExport');

  console.log('--- 长按多选（底部悬浮栏）---');
  window.go('sport');
  await wait(60);
  const listHtml = window.document.getElementById('sportList').innerHTML;
  ok(/ontouchstart="actPressStart/.test(listHtml), '卡片绑定长按');
  ok(!/已选/.test(listHtml), '列表顶部没有工具条');

  window.enterSelect(window.actKey(ACTS[0]));
  await wait(60);
  const bar = window.document.getElementById('selBar');
  ok(bar && bar.className.indexOf('hidden')<0, '底部操作栏出现');
  ok(/已选 <b>1<\/b> 项/.test(bar.innerHTML), '已选 1 项');
  ok(/导出 FIT\(zip\)/.test(bar.innerHTML), '底部栏有导出按钮');
  ok(/全选/.test(bar.innerHTML) && /取消/.test(bar.innerHTML), '有全选/取消');
  ok(window.document.body.classList.contains('selbar-on'), '列表底部留白已启用');
  const cssFlat = fs.readFileSync(path.join(W,'style.css'),'utf8').replace(/\s+/g,'');
  ok(/\.selbar\{position:fixed/.test(cssFlat), '底部栏是 fixed 悬浮');
  ok(!/scrollTo\(0, 0\)/.test((src.match(/function enterSelect[\s\S]*?\n\}/)||[''])[0]), '长按不跳回顶部');

  window.toggleSelect(window.actKey(ACTS[1]));
  await wait(50);
  ok(/已选 <b>2<\/b> 项/.test(window.document.getElementById('selBar').innerHTML), '再选 1 项 → 2');
  window.selectAllActs();
  await wait(50);
  ok(/已选 <b>5<\/b> 项/.test(window.document.getElementById('selBar').innerHTML), '全选 → 5');

  console.log('--- 导出确认 ---');
  window.__LAST_SPEC=null;
  window.exportSelectedActs();
  await wait(50);
  const cf = window.document.getElementById('cfMask');
  ok(cf && cf.className.indexOf('hidden')<0, '导出前弹出确认框');
  ok(/5 条运动记录/.test(cf.innerHTML), '确认框写明条数');
  ok(/zip/.test(cf.innerHTML), '说明是 zip');
  ok(!window.__LAST_SPEC, '未确认前不导出');

  cf.querySelector('.cf-ok').click();
  await wait(120);
  ok(window.__LAST_SPEC && window.__LAST_SPEC.activities.length===5, '确认后导出 5 条');
  ok(/tricy-selected/.test(window.__LAST_SPEC.name), '文件名含 selected');
  const spec = window.__LAST_SPEC.activities[0];
  ok(spec.activityType===56 && spec.distance>0, '规格含类型与距离');
  ok(spec.startTime>0 && spec.endTime>0, '规格含起止时间');
  ok(/hidden/.test(window.document.getElementById('selBar').className), '导出后自动退出多选');

  console.log('--- 返回键：多选态先取消选中 ---');
  ok(typeof window.__onBack === 'function', '__onBack 存在');
  ok(/anyOverlayOpen/.test(src), '有弹层优先级判断');
  const backSrc = (src.match(/window\.__onBack = function\(\)\{[\s\S]*?\n\};/)||[''])[0];
  ok(/SELECT_MODE/.test(backSrc), '返回键处理多选态');
  ok(/exitSelect\(\)/.test(backSrc), '多选态时调用 exitSelect');
  // 多选态下按返回 → 应取消选中且仍在运动页
  window.enterSelect(window.actKey(ACTS[0]));
  await wait(60);
  ok(!/hidden/.test(window.document.getElementById('selBar').className), '已进入多选');
  let handled = window.__onBack();
  await wait(80);
  ok(handled === true, '返回被 App 消费（不退出）');
  ok(/hidden/.test(window.document.getElementById('selBar').className), '多选已取消');
  const sportPage = window.document.getElementById('page-sport');
  ok(!/hidden/.test(sportPage.className), '仍停在运动页（没跳别的页）');
  ok(window.__DATA && window.__DATA.acts.length > 0, '数据仍在');

  console.log('--- 我的：按范围导出（含确认）---');
  window.go('me');
  await wait(60);
  const meHtml = window.document.getElementById('meBody').innerHTML;
  ok(/导出运动数据/.test(meHtml), '我的页有导出区');
  ok(/今天/.test(meHtml) && /本周/.test(meHtml) && /本月/.test(meHtml) && /全部/.test(meHtml), '四个范围按钮');

  window.__LAST_SPEC=null;
  window.P.exportRange('all');
  await wait(50);
  const cf2 = window.document.getElementById('cfMask');
  ok(cf2 && cf2.className.indexOf('hidden')<0, '我的页导出也先确认');
  ok(/全部/.test(cf2.innerHTML), '确认框写明范围');
  ok(!window.__LAST_SPEC, '未确认前不导出');
  cf2.querySelector('.cf-ok').click();
  await wait(120);
  ok(window.__LAST_SPEC && window.__LAST_SPEC.activities.length===5, '确认后导出全部 5 条');

  window.__LAST_SPEC=null;
  window.P.exportRange('day');
  await wait(50);
  const cf3 = window.document.getElementById('cfMask');
  cf3.querySelector('.cf-ok').click();
  await wait(120);
  const n1 = window.__LAST_SPEC ? window.__LAST_SPEC.activities.length : 0;
  ok(n1>=1 && n1<5, '今天 → 部分记录（实际 '+n1+'）');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
