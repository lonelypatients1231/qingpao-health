// 伪造 DOM + 桥，验证 app.js 取数→打分→渲染链路
function El(id){ this.id=id; this.innerHTML=''; this.textContent=''; this.className=''; this.style={};
  this.disabled=false; this.value=''; this.children=[]; this.classList={toggle(){},add(){},remove(){},contains(){return false}};
}
El.prototype.setAttribute=function(){}; El.prototype.getAttribute=function(){return 'home'};
El.prototype.appendChild=function(c){ this._kids=this._kids||[]; this._kids.push(c); this.innerHTML += (c.innerHTML||''); }; El.prototype.addEventListener=function(){};
El.prototype.querySelector=function(sel){
  var self=this;
  if(sel==='.bubble'){
    var o={};
    // AI 回复现在用 innerHTML（Markdown 渲染），两种赋值都要能落到宿主上
    Object.defineProperty(o,'textContent',{
      set:function(v){ self.innerHTML=String(v); }, get:function(){ return self._text||''; }});
    Object.defineProperty(o,'innerHTML',{
      set:function(v){ self.innerHTML=String(v); self._text=String(v).replace(/<[^>]*>/g,''); },
      get:function(){ return self.innerHTML; }});
    return o;
  }
  return new El('q');
};
const els = {};
function getEl(id){ return els[id] || (els[id]=new El(id)); }
global.document = {
  readyState:'complete',
  querySelector:(s)=>getEl(s.replace('#','')),
  getElementById:(id)=>getEl(id),
  querySelectorAll:(s)=>[getEl('tab-home')],
  createElement:(t)=>new El(t),
  addEventListener(){}
};
global.alert=function(m){ console.log('ALERT:',m) };

// 样例华为数据
const now = Date.now();
const iso = (offH)=> new Date(now-offH*3600e3).toISOString();
function sleepRec(day, totalMin, deep, light, rem, score){
  const st = now - day*86400e3;
  return {startTime: String(st*1e6), endTime: String((st+totalMin*60e3)*1e6), value:[
    {fieldName:'all_sleep_time', integerValue:totalMin},
    {fieldName:'deep_sleep_time', integerValue:deep},
    {fieldName:'light_sleep_time', integerValue:light},
    {fieldName:'dream_time', integerValue:rem},
    {fieldName:'awake_time', integerValue:20},
    {fieldName:'sleep_latency', integerValue:15},
    {fieldName:'wakeup_count', integerValue:1},
    {fieldName:'sleep_score', integerValue:score},
  ]};
}
const day = (n)=> '2026120'+n;
function statParsed(vals, field){
  const avg = vals.reduce((a,b)=>a+b,0)/vals.length;
  return {overall:{[field]:{avg:avg, min:Math.min(...vals), max:Math.max(...vals), count:vals.length}},
    daily: vals.map((v,i)=>({day:day(i+1), [field]:{avg:v, count:1}}))};
}
const OVERVIEW = {
  sleep: [sleepRec(2, 450, 100, 240, 110, 88), sleepRec(1, 300, 60, 170, 70, 72), sleepRec(0, 420, 95, 230, 105, 90)],
  heart: statParsed([58,59,57,61,60,58,60], 'com.huawei.instantaneous.resting_heart_rate'),
  hrv:   statParsed([44,46,45,48,43,47,50], 'avgHrv'),
  stress: statParsed([30,32,28,35,31,29,33], 'com.huawei.instantaneous.stress'),
  weight:{overall:{},daily:[]},
  zones: {rest:50, warm_up:110, fat_burn:129, aerobic:147, lactic:165, max:178},
  perf: {runningAbility:42.3, ranking:76.5, condition:85, fitness:80, fatigue:40,
         predictedTimes:{km5:1320, km10:2760, halfMarathon:6000, marathon:13200}},
  pb: {sportReports:[{personalBest:[{name:'bestRunPace', value:245}], accumulate:[]}]},
  acts: [
    {endTime:now, activityType:56, activeTime:1560000, activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total', value:[{fieldName:'distance', floatValue:5200}]},
      {dataTypeName:'com.huawei.continuous.heart_rate.statistics', value:[{fieldName:'avg', floatValue:148}]}]}},
    {endTime:now-86400e3, activityType:13, activeTime:3600000, activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total', value:[{fieldName:'distance', floatValue:20000}]},
      {dataTypeName:'com.huawei.continuous.heart_rate.statistics', value:[{fieldName:'avg', floatValue:132}]}]}},
  ],
};

global.window = global;
global.TricyBridge = {
  platform:()=>'android', apiLevel:()=>33,
  getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
  getTokenAt:()=>Date.now(),
  setToken(){}, clearToken(){},
  login(){ global.__loginCalled=true; console.log('login() 被调用') },
  getPref:(k,d)=>d, putPref(){},
  fetchAsync:(kind,days,id)=>{
    setTimeout(()=>{ global.__bridgeResult(id, JSON.stringify({ok:true,data:OVERVIEW,at:Date.now()})); },10);
  },
  aiAsync:(cfg,req,id)=>{
    const r=JSON.parse(req);
    setTimeout(()=>{ global.__bridgeResult(id, JSON.stringify({ok:true,text:'你的睡眠评分 88，准备度良好。'})); },10);
  },
  toast:(t)=>console.log('toast:',t),
};
// 覆盖 preload 的 document.createElement 等
global.__bridgeResult = null;

require('./assets/www/score.js');
require('./assets/www/chart.js');
require('./assets/www/app.js');
// app.js 定义了 window.__bridgeResult（覆盖我们的 null）
if(typeof global.__bridgeResult !== 'function') throw new Error('__bridgeResult 未注册');

function assert(c,m){ console.log((c?'ok: ':'FAIL: ')+m); if(!c) process.exitCode=1; }

// 1) 启动后应在拉数据
assert(/登录|取数|刷新/.test(els['homeBody'].innerHTML) || els['homeBody'].innerHTML.length>0, '启动渲染有内容');

// 2) 触发 reload
global.go('home');
global.reloadAll();

setTimeout(()=>{
  const html = els['homeBody'].innerHTML;
  assert(html.indexOf('睡眠评分')>=0 || /ringbox/.test(html), '首页有睡眠评分环');
  assert(html.indexOf('undefined')<0, '首页无 undefined');
  assert(html.indexOf('NaN')<0, '首页无 NaN');
  assert(html.indexOf('[object')<0, '首页无 [object');
  assert(/<svg/.test(html), '首页有 SVG 图表');
  console.log('--- 首页片段 ---');
  console.log(html.replace(/<svg[\s\S]*?<\/svg>/g,'[SVG]').slice(0,700));

  // 3) 睡眠页
  global.go('sleep');
  const sl = els['sleepList'].innerHTML;
  assert(sl.indexOf('睡眠评分')>=0, '睡眠页有评分');
  assert(sl.indexOf('undefined')<0, '睡眠页无 undefined');
  assert(sl.indexOf('NaN')<0, '睡眠页无 NaN');
  console.log('--- 睡眠页片段 ---');
  console.log(sl.replace(/<svg[\s\S]*?<\/svg>/g,'[SVG]').slice(0,600));

  // 4) 运动页
  global.go('sport');
  const sp = els['sportList'].innerHTML;
  assert(sp.indexOf('跑力')>=0, '运动页有跑力');
  assert(sp.indexOf('跑步')>=0, '运动页有运动记录');
  assert(sp.indexOf('undefined')<0, '运动页无 undefined');
  assert(sp.indexOf('NaN')<0, '运动页无 NaN');
  console.log('--- 运动页片段 ---');
  console.log(sp.replace(/<svg[\s\S]*?<\/svg>/g,'[SVG]').slice(0,500));

  // 5) 我的页
  global.go('me');
  const me = els['meBody'].innerHTML;
  assert(me.indexOf('API Key')>=0, '我的页有 AI 设置');
  assert(me.indexOf('undefined')<0, '我的页无 undefined');

  // 6) AI 问答
  global.go('ai');
  global.sendChat('我睡得怎么样');
  setTimeout(()=>{
    const kids = (els['chatLog']._kids)||[];
    const last = kids.length ? kids[kids.length-1].innerHTML : '';
    assert(last.indexOf('睡眠评分 88')>=0, 'AI 回答落到气泡（最后一条: '+last.replace(/<[^>]*>/g,'').slice(0,40)+'）');
    const log = els['chatLog'].innerHTML;
    assert(log.indexOf('undefined')<0, 'AI 页无 undefined');
    console.log('--- AI 页 ---');
    console.log(log.replace(/<div class="who">[\s\S]*?<\/div>/g,'').slice(0,300));
    console.log(process.exitCode ? '\n有失败项' : '\n全部通过'); process.exit(process.exitCode||0);
  }, 60);
}, 80);
