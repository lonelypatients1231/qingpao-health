const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W='/root/workspace/tricy-health-app/assets/www';
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
  {url:require('url').pathToFileURL(path.join(W,'index.html')).href,
   runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;

// 11-29: 23:46→04:44 夜睡(276min)，06:23→07:35 回笼觉(72min)，13:11→13:29 午睡(18min)
function rec(sMs,eMs,vals){
  return {startTime:String(sMs*1e6),endTime:String(eMs*1e6),
    value:Object.keys(vals).map(k=>({fieldName:k,integerValue:vals[k]}))};
}
const D=Date.UTC(2025,10,29); // 2025-11-29 UTC
const base=Date.UTC(2025,10,29,15,46); // 本地 23:46 (+8)
const night=rec(base, base+276*60000, {all_sleep_time:276,deep_sleep_time:50,light_sleep_time:207,
  dream_time:19,awake_time:22,wakeup_count:1,sleep_score:64,sleep_latency:7,sleep_efficiency:89,sleep_type:1});
const doze =rec(Date.UTC(2025,10,29,22,23), Date.UTC(2025,10,29,23,35), {all_sleep_time:72,sleep_type:3});
const nap  =rec(Date.UTC(2025,10,30,5,11), Date.UTC(2025,10,30,5,29), {all_sleep_time:18,sleep_type:3});

window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},getPref:(k,d)=>d,putPref(){},toast(){},
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{sleep:[night,doze,nap],acts:[],heart:null,hrv:null,stress:null,weight:null,zones:null,perf:null,pb:null},at:Date.now()})),5)};
const out = (...a)=>console.log(...a);
out('start');
setTimeout(()=>{
  window.reloadAll();
  setTimeout(()=>{
    // 通过渲染结果验证（DATA 是模块内变量）
    window.go('sleep');
    setTimeout(()=>{
      const html = window.document.getElementById('sleepList').innerHTML;
      const m = html.match(/夜睡 <b>(\d+)h(\d+)m<\/b>/);
      out('列表显示夜睡:', m ? m[1]+'h'+m[2]+'m' : '(未匹配)');
      const merged = /含续睡/.test(html);
      out(merged ? '✅ 已标注「含续睡」' : '❌ 未标注续睡');
      const has348 = m && (parseInt(m[1])*60 + parseInt(m[2])) === 348;
      out(has348 ? '✅ 时长正确：276+72=348 分 = 5h48m' : '❌ 时长不对');
      out(/午睡/.test(html) ? '✅ 午后小睡仍单列显示' : '⚠️ 无午睡标记');
      process.exit(has348 && merged ? 0 : 1);
    }, 120);
  },300);
},150);
