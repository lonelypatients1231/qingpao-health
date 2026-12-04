/* 本地存储增量合并验证：两次刷新，第 2 次只应新增 1 条 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
  {url:require('url').pathToFileURL(path.join(W,'index.html')).href,
   runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,
   virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0;
const ok=(c,m)=>{ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; };

const BASE = Date.UTC(2025,11,1,0,0,0);   // 固定基准，保证两次刷新 key 一致
const sleepRec=(off,min)=>({startTime:String((BASE-off*86400e3)*1e6),
  endTime:String((BASE-off*86400e3+min*60e3)*1e6),
  value:[{fieldName:'all_sleep_time',integerValue:min},
         {fieldName:'sleep_score',integerValue:80},
         {fieldName:'sleep_type',integerValue:1}]});
const actRec=(off)=>({startTime:BASE-off*86400e3,endTime:BASE-off*86400e3+1800e3,
  activityType:56,activeTime:1800000,activitySummary:{dataSummary:[
   {dataTypeName:'com.huawei.continuous.distance.total',value:[{fieldName:'distance',floatValue:5000}]}]}});

let round = 1;
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},getPref:(k,d)=>d,putPref(){},toast(){},
 fetchAsync:(k,d,id)=>{
   // 第 1 次：2 晚睡眠 + 1 次运动；第 2 次：3 晚睡眠（多 1 晚）+ 2 次运动（多 1 次）
   const n = (round===1)?2:3, m = (round===1)?1:2;
   const data={sleep:[],acts:[],heart:null,hrv:null,stress:null,weight:null,zones:null,perf:null,pb:null};
   for(let i=0;i<n;i++) data.sleep.push(sleepRec(i,420));
   for(let i=0;i<m;i++) data.acts.push(actRec(i));
   setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,data,at:Date.now()})),5);
 }};

// 等 app.js 就绪（外部脚本异步加载，套件连跑时可能还没到）
(function waitReady(n){
  if(typeof window.reloadAll === 'function' || n <= 0) return go();
  setTimeout(()=>waitReady(n-1), 50);
})(100);

function go(){
setTimeout(()=>{
  window.reloadAll();
  setTimeout(()=>{
    // 启动时会自动刷新一次，这里看仓库累计
    const st1 = window.loadStore();
    const n1 = Object.keys(st1.sleep).length, m1 = Object.keys(st1.acts).length;
    ok(n1===2 && m1===1, '第1轮后仓库：2 晚 + 1 次（实际 '+n1+'/'+m1+'）');
    round=2;
    window.reloadAll();
    setTimeout(()=>{
      const a2 = window.__DATA.lastAdded;
      ok(a2.addedSleep===1, '第2次：只新增 1 晚（实际 '+a2.addedSleep+'）');
      ok(a2.addedActs===1, '第2次：只新增 1 次运动（实际 '+a2.addedActs+'）');
      ok(a2.totalSleep===3, '仓库累计 3 晚（实际 '+a2.totalSleep+'）');
      ok(a2.totalActs===2, '仓库累计 2 次（实际 '+a2.totalActs+'）');
      console.log(fails?('\\n✗ '+fails+' 失败'):'\\n✓ 全部通过');
      process.exit(fails?1:0);
    },300);
  },300);
},150);}
