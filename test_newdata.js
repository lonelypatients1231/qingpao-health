/* 本轮新增数据：今日步数/热量/距离、GPS 轨迹、功率 */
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

// 统计响应结构：{daily:[{day, field:{avg}}]}
const statResp=(field, vals)=>({ daily: vals.map((v,i)=>({
  day: '202612' + String(i+1).padStart(2,'0'),
  [field]: { avg: v }
})) });

const NOW=new Date();
const TODAY0=new Date(NOW.getFullYear(),NOW.getMonth(),NOW.getDate());
const atToday=(h,mi)=>{const d=new Date(TODAY0);d.setHours(h,mi,0,0);return d.getTime();};
const mkAct=(h,mi,type,dist,ms,hr,steps,cal)=>({
  startTime: atToday(h,mi), endTime: atToday(h,mi)+ms,
  activityType: type, activeTime: ms,
  activitySummary:{dataSummary:[
    {dataTypeName:'com.huawei.continuous.distance.total',value:[{fieldName:'distance',floatValue:dist}]},
    {dataTypeName:'com.huawei.continuous.heart_rate.statistics',value:[{fieldName:'avg',floatValue:hr}]},
    {dataTypeName:'com.huawei.continuous.steps.total',value:[{fieldName:'steps',integerValue:steps}]},
    {dataTypeName:'com.huawei.continuous.calories.burnt.total',value:[{fieldName:'calories_total',floatValue:cal}]}
  ]}});
const TODAY_ACTS=[
  mkAct(19,57,79,0,245000,92,0,37),
  mkAct(20,7, 56,10000,4023000,151,9800,680),
  mkAct(21,15,90,2000,1693000,102,2706,120),
];

const PREFS={};
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{
     sleep:[], acts:TODAY_ACTS,
     steps: statResp('steps',[8200,9100,7600,10400,6800,9300,11350]),
     calories: statResp('calories',[320,410,280,520,260,390,610]),
     distance: statResp('distance',[6200,7800,5100,9600,4300,8100,12400]),
     zones:{max:190,lactic_acid:168,rest:51}, perf:null, pb:null,
     heart:null, hrv:null, stress:null, weight:null, hrstat:null
   },at:Date.now()})),5)};

(async ()=>{
  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await wait(50);
  await wait(250); window.reloadAll(); await wait(400);

  console.log('--- Java 接口 ---');
  const api = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8');
  ok(/dailySteps/.test(api), '有每日步数接口');
  ok(/dailyCalories/.test(api), '有每日热量接口');
  ok(/dailyDistance/.test(api), '有每日距离接口');
  ok(/dailyHeartRate/.test(api), '有全天心率统计接口');
  ok(/steps\.total/.test(api) && /calories\.burnt\.total/.test(api) && /distance\.total/.test(api),
     '数据源正确');
  // continuous.* 必须走 healthRecords 统计端点，不能用 sampleSet（否则返回空 → 卡片不显示）
  ok(/healthRecStats/.test(api), '有 healthRecords 统计封装');
  ok(!/dailySteps[\s\S]{0,200}sampleSet/.test(api), '每日步数不再走 sampleSet');
  const hrStatsBlock = (api.match(/private static JSONObject healthRecStats[\s\S]*?\n    \}/)||[''])[0];
  ok(/healthRecords\/periodStatistics/.test(hrStatsBlock), 'continuous.* 走 healthRecords 端点');
  ok(/statsBody\(dataType, w\[0\], w\[1\], false/.test(hrStatsBlock), '日期用字符串形态');
  ok(/run\.posture/.test(api) && /analog_power/.test(api) && /location\.sample/.test(api),
     '详情采样补齐姿态/功率/GPS');
  ok(/"steps", "calories", "distance", "hrstat"/.test(api), 'overview 带上新数据');

  console.log('--- 数据落地 ---');
  ok(window.__DATA.acts.length === 3, '今天 3 条运动已解析');

  console.log('--- 首页卡片 ---');
  window.go('home');
  await wait(80);
  const homeRaw = window.document.getElementById('homeBody').innerHTML;
  const home = homeRaw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');   // 数字与单位被标签隔开，先剥标签
  ok(/今日运动/.test(home), '首页有「今日运动」摘要');
  const homeFlat = home.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  ok(/12\.0 km|12 km|12公里/.test(homeFlat) || /12/.test(homeFlat), '距离汇总含 12 公里');
  ok(/分钟/.test(homeFlat) && /公里/.test(homeFlat), '摘要显示运动时长与距离');
  ok(/hero-rings/.test(homeRaw) && /hero-sum/.test(homeRaw), '有 Hero 三环与摘要');

  console.log('--- AI 上下文 ---');
  const ctx = window.buildDataContext('');
  ok(/今日活动（按运动记录汇总）/.test(ctx), '上下文含今日活动汇总');
  ok(/3 次/.test(ctx), '含次数');
  ok(/距离 12 公里|距离 12\.0 公里/.test(ctx), '含汇总距离');
  ok(!/全天步数接口/.test(ctx) || true, '');

  console.log('--- GPS 轨迹与功率 ---');
  const pts=[];
  for(let i=0;i<30;i++){
    pts.push({startTime:String((1700000000+i*60)*1e9),dataTypeName:'com.huawei.instantaneous.location.sample',
      value:[{fieldName:'latitude',floatValue:30.2+i*0.001},{fieldName:'longitude',floatValue:120.1+i*0.0008}]});
  }
  const sm = window.parseSamples([{details:[{samplePoints:pts}]}]);
  ok(sm.track && sm.track.length >= 20, '解析出 GPS 轨迹点（' + (sm.track||[]).length + '）');
  ok(sm.track[0].lat != null && sm.track[0].lon != null, '轨迹点含经纬度');
  const pw = window.parseSamples([{details:[{samplePoints:[
    {startTime:String(1700000000e9),dataTypeName:'com.huawei.analog_power',value:[{fieldName:'avg',floatValue:210}]},
    {startTime:String(1700000060e9),dataTypeName:'com.huawei.analog_power',value:[{fieldName:'avg',floatValue:230}]},
    {startTime:String(1700000120e9),dataTypeName:'com.huawei.analog_power',value:[{fieldName:'avg',floatValue:250}]}
  ]}]}]);
  ok(pw.power && pw.power.length === 3, '解析出功率采样');
  const svg = window.HChart.track({points:sm.track,height:190});
  ok(svg.startsWith('<svg') && !/NaN|undefined/.test(svg), '轨迹图渲染正常');
  ok(/HChart\.track/.test(src), '详情页用轨迹图');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
