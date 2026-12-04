/* AI 数据摘要：即使本地仓库的写入顺序是旧的在前，也必须正确列出今天的运动 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
 {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
  resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms||40));

const now = new Date();
const TODAY = new Date(now.getFullYear(), now.getMonth(), now.getDate());
const mkAct = (dayOffset, hh, mm, type, dist, ms, hr) => {
  const d = new Date(TODAY);
  d.setDate(d.getDate() - dayOffset);
  d.setHours(hh, mm, 0, 0);
  return {
    startTime: d.getTime(), endTime: d.getTime() + ms,
    activityType: type, activeTime: ms,
    activitySummary: { dataSummary: [
      { dataTypeName:'com.huawei.continuous.distance.total',
        value:[{ fieldName:'distance', floatValue: dist }] },
      { dataTypeName:'com.huawei.continuous.heart_rate.statistics',
        value:[{ fieldName:'avg', floatValue: hr }] }
    ]}
  };
};

// 关键：故意按「旧 → 新」顺序塞进去（模拟本地仓库的键顺序）
const ACTS = [
  mkAct(30, 19, 0, 56, 8000, 3600000, 150),   // 一个月前
  mkAct(10, 20, 0, 56, 9000, 3900000, 152),
  mkAct(1,  21, 31, 79, 0,    1171000, 84),   // 昨天
  mkAct(0,  19, 57, 79, 0,    245000,  92),   // 今天 力量
  mkAct(0,  20, 7,  56, 10000, 4023000, 151), // 今天 跑步
  mkAct(0,  21, 15, 90, 2000,  1693000, 102), // 今天 步行
];

const PREFS = {};
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{sleep:[],acts:ACTS,heart:null,hrv:null,stress:null,weight:null,zones:null,perf:null,pb:null},at:Date.now()})),5)};

(async ()=>{
  await wait(250);
  window.reloadAll();
  await wait(400);

  console.log('--- 排序 ---');
  const acts = window.__DATA.acts;
  ok(acts.length === 6, '读到 6 条运动');
  const first = window.normAct(acts[0]);
  ok(first.start.getDate() === TODAY.getDate(), '第 1 条是今天的记录（不是一个月前）');

  console.log('--- 摘要内容 ---');
  const src = fs.readFileSync(path.join(W,'app.js'),'utf8');
  ok(/今天已有运动/.test(src), '摘要含「今天已有运动」');
  ok(/今天还没有运动记录/.test(src), '无运动时明确说没有');

  // 直接看渲染后的数据能否被 digest 读到
  const digest = window.healthDigest ? window.healthDigest() : '';
  ok(digest.length > 0, '摘要非空');
  const hasToday = /今天已有运动\s*3\s*次/.test(digest);
  ok(hasToday, '摘要写明今天 3 次（实际片段：' +
     (digest.match(/今天[^\n]*/)||[''])[0] + '）');
  ok(/步行/.test(digest) && /跑步/.test(digest) && /力量训练/.test(digest), '今天三种运动都列出');
  ok(/10\s*公里|10\.0 公里/.test(digest), '含今天 10 公里跑步');
  ok(!/今天还没有运动记录/.test(digest), '不会误报今天没运动');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
