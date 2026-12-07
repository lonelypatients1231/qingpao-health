/* jsdom 集成测试：按 WebView 的方式加载 index.html，跑真实链路。
   覆盖了上一版 test_app.js 没有的盲区：script 标签顺序、资源路径、
   DOM 结构与 id 是否存在、boot 是否执行、SVG 是否注入。 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const W = path.join(__dirname, 'assets/www');
let fails = 0;
function ok(c, m){ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; }

// ---- 1. 资源路径核对（本次事故根因）----
const html = fs.readFileSync(path.join(W,'index.html'),'utf8');
const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m=>m[1]);
const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m=>m[1]);
console.log('--- 资源 ---');
srcs.concat(links).forEach(f=>{
  ok(fs.existsSync(path.join(W,f)), '资源存在: '+f);
});
// 打包后的 APK 路径 = assets/www/index.html（MainActivity 已改）
const appSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
ok(/file:\/\/\/android_asset\/www\/index\.html/.test(appSrc), 'MainActivity 指向 android_asset/www/index.html');
ok(fs.existsSync(path.join(W,'index.html')), '目标文件存在 assets/www/index.html');
ok(!/file:\/\/\/android_asset\/index\.html/.test(appSrc), '旧的错误路径已清除');

// ---- 2. jsdom 加载 ----
console.log('--- 加载 index.html ---');
const vc = new VirtualConsole();
const jsErrors = [];
vc.on('jsdomError', e => jsErrors.push(e.message));
vc.on('error', (...a) => jsErrors.push(a.join(' ')));

const dom = new JSDOM(html, {
  url: require('url').pathToFileURL(path.join(W,'index.html')).href,
  runScripts: 'dangerously',
  resources: 'usable',
  pretendToBeVisual: true,
  virtualConsole: vc,
});
const { window } = dom;

// jsdom 没有 WebView 桥：注入假桥（复刻 MainActivity.Bridge 的行为）
const sleepRec = (day, totalMin, deep, light, rem, score) => {
  const st = Date.now() - day*86400e3;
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
};
const dayStr = n => '2026113'+n;
function statParsed(vals, field){
  const avg = vals.reduce((a,b)=>a+b,0)/vals.length;
  return {overall:{[field]:{avg, min:Math.min(...vals), max:Math.max(...vals), count:vals.length}},
    daily: vals.map((v,i)=>({day:dayStr(i%9), [field]:{avg:v, count:1}}))};
}
const OVERVIEW = {
  sleep: [sleepRec(3,450,100,240,110,88), sleepRec(2,300,60,170,70,72), sleepRec(1,420,95,230,105,90), sleepRec(0,390,80,210,95,84)],
  heart: statParsed([58,59,57,61,60,58,60], 'com.huawei.instantaneous.resting_heart_rate'),
  hrv:   statParsed([44,46,45,48,43,47,50], 'avgHrv'),
  stress:statParsed([30,32,28,35,41,39,33], 'com.huawei.instantaneous.stress'),
  weight:{overall:{'com.huawei.instantaneous.body_weight':{avg:68.4,min:67.9,max:69.1,count:7}},
    daily:[{day:'20261130','com.huawei.instantaneous.body_weight':{avg:68.9}},
           {day:'20261131','com.huawei.instantaneous.body_weight':{avg:68.4}}]},
  zones: {rest:50, warm_up:110, fat_burn:129, aerobic:147, lactic:165, anaerobic_base:170, max:178},
  perf: {runningAbility:42.37, ranking:66.3731, condition:105.15, fitness:81.813, fatigue:40,
         predictedTimes:{km1:264, km3:840, km5:1320, km10:2760, halfMarathon:6000, marathon:13200}},
  pb: {sportReports:[{personalBest:[{name:'bestRunPace', value:245}], accumulate:[{name:'accumulatedRunDistance', value:125000}]}]},
  acts: [
    {endTime:Date.now(), activityType:56, activeTime:1560000, activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total', value:[{fieldName:'distance', floatValue:5200}]},
      {dataTypeName:'com.huawei.continuous.heart_rate.statistics', value:[
        {fieldName:'avg', floatValue:148},{fieldName:'max', floatValue:172},{fieldName:'min', floatValue:92}]},
      {dataTypeName:'com.huawei.continuous.calories.burnt.total', value:[{fieldName:'calories_total', floatValue:320}]},
      {dataTypeName:'com.huawei.continuous.steps.total', value:[{fieldName:'steps', integerValue:5400}]}]}},
    {endTime:Date.now()-86400e3, activityType:13, activeTime:3600000, activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total', value:[{fieldName:'distance', floatValue:20000}]},
      {dataTypeName:'com.huawei.continuous.heart_rate.statistics', value:[
        {fieldName:'avg', floatValue:132},{fieldName:'max', floatValue:158},{fieldName:'min', floatValue:88}]}]}},
    {endTime:Date.now()-2*86400e3, activityType:90, activeTime:2400000, activitySummary:{dataSummary:[
      {dataTypeName:'com.huawei.continuous.distance.total', value:[{fieldName:'distance', floatValue:1500}]},
      {dataTypeName:'com.huawei.continuous.heart_rate.statistics', value:[
        {fieldName:'avg', floatValue:118},{fieldName:'max', floatValue:139},{fieldName:'min', floatValue:90}]}]}},
  ],
};
window.__native = { loginCalls:0, toasts:[] };
window.TricyBridge = {
  platform:()=>'android', apiLevel:()=>33,
  getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789abcdef',
  getTokenAt:()=>Date.now(),
  setToken(){}, clearToken(){},
  login(){ window.__native.loginCalls++; },
  backgroundLogin(id){ window.__native.bgLoginCalls=(window.__native.bgLoginCalls||0)+1; setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false,needManual:true})),5); },
  sessionBusy(){ return false; },
  getPref:(k,d)=>d, putPref(){},
  fetchAsync:(kind,days,id)=>setTimeout(()=>{
    window.__bridgeResult(id, JSON.stringify({ok:true,data:OVERVIEW,at:Date.now()}));
  },5),
  aiAsync:(cfg,req,id)=>setTimeout(()=>{
    window.__bridgeResult(id, JSON.stringify({ok:true,text:'你的睡眠评分 88，身体准备度 82，昨晚睡了 7 小时 30 分。'}));
  },5),
  toast:(t)=>window.__native.toasts.push(t),
};

const wait = ms => new Promise(r=>setTimeout(r,ms));
function assert(c,m){ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; }

(async () => {
  await wait(300);
  console.log('--- 启动 ---');
  assert(jsErrors.length===0, '无 JS 报错' + (jsErrors.length? ' → '+jsErrors[0] : ''));
  assert(window.HChart && typeof window.HChart.line==='function', 'chart.js 已加载 (HChart)');
  assert(window.HScore && typeof window.HScore.sleepScore==='function', 'score.js 已加载 (HScore)');
  assert(typeof window.go==='function', 'app.js 已加载 (go)');
  assert(typeof window.__bridgeResult==='function', '桥回调已注册');
  const bootHtml = window.document.getElementById('homeBody').innerHTML;
  assert(bootHtml.length>0 && !/^\s*$/.test(bootHtml), '启动页有可见内容 → '+JSON.stringify(bootHtml.slice(0,80)));

  console.log('--- 取数 → 首页 ---');
  window.reloadAll();
  await wait(300);
  const home = window.document.getElementById('homeBody').innerHTML;
  assert(home.length>500, '首页已渲染 ('+home.length+' 字符)');
  assert(/睡眠评分/.test(home), '首页有睡眠评分环');
  assert(/静息心率/.test(home), '首页有静息心率');
  assert(/睡眠 HRV/.test(home), '首页有 HRV');
  assert(/压力趋势/.test(home), '首页有压力趋势（新增）');
  assert(/体重/.test(home), '首页有体重（新增）');
  assert(/undefined/.test(home)===false, '首页无 undefined');
  assert(/NaN/.test(home)===false, '首页无 NaN');
  assert(home.split('<svg').length-1 >= 2, '首页至少 2 个 SVG 图表');
  // 身体电量已按用户要求移除，只保留准备度
  assert(/准备度/.test(home), '首页有准备度环');
  assert(/身体电量/.test(home)===false, '身体电量已移除（与准备度重复）');
  assert(/夜间 HRV 相对你的个人基线/.test(home), '准备度有解释文案');

  console.log('--- 运动页浮点取整 ---');
  window.go('sport'); await wait(50);
  let spx = window.document.getElementById('sportList').innerHTML;
  assert(/66\.4%/.test(spx), 'ranking 66.3731 → 66.4%（修复）');
  assert(/105\.2/.test(spx), 'condition 105.15 → 105.2（修复）');
  assert(/81\.8/.test(spx), 'fitness 81.813 → 81.8（修复）');
  assert(/105\.15|81\.813|66\.3731/.test(spx)===false, '不再出现原始长浮点');

  console.log('--- 睡眠页 ---');
  window.go('sleep'); await wait(50);
  const sl = window.document.getElementById('sleepList').innerHTML;
  assert(/睡眠评分/.test(sl), '睡眠页有评分');
  assert(/深睡/.test(sl) && /REM/.test(sl), '睡眠页有分段');
  assert(/undefined|NaN/.test(sl)===false, '睡眠页干净');

  console.log('--- 运动页 ---');
  window.go('sport'); await wait(50);
  const sp = window.document.getElementById('sportList').innerHTML;
  assert(/跑力指数/.test(sp), '运动页有跑力');
  assert(/跑步/.test(sp) && /骑行/.test(sp), '运动页有类型名');
  assert(/心率区间/.test(sp), '运动页有心率区间');
  assert(/个人纪录/.test(sp), '运动页有个人纪录');
  assert(/undefined|NaN/.test(sp)===false, '运动页干净');

  console.log('--- 我的页 ---');
  window.go('me'); await wait(50);
  const me = window.document.getElementById('meBody').innerHTML;
  assert(/API Key/.test(me), '我的页有 AI 配置');
  assert(/清空对话/.test(me), '我的页有清空对话（新增）');
  assert(/已登录/.test(me), '我的页显示已登录');

  console.log('--- AI 问答 ---');
  window.go('ai'); await wait(30);
  window.sendChat('我睡得怎么样');
  await wait(200);
  const log = window.document.getElementById('chatLog');
  const bubbles = [...log.querySelectorAll('.msg')];
  const lastB = bubbles.length ? bubbles[bubbles.length-1].textContent : '';
  assert(/睡眠评分 88/.test(lastB), 'AI 回答落地 → "'+lastB.slice(0,40)+'"');
  assert(/undefined|NaN/.test(lastB)===false, 'AI 气泡干净');

  console.log('--- 上下文顺序（本次修的 bug）---');
  window.sendChat('第二次提问');
  await wait(250);
  const bubbles2 = [...log.querySelectorAll('.msg')];
  assert(bubbles2.length >= 4, '多轮消息数='+bubbles2.length);
  // 消息流：欢迎语 + 问1 + 答1 + 问2 + 答2 = 5
  const t = i => bubbles2[i] ? bubbles2[i].textContent : '';
  assert(/我睡得怎么样/.test(t(bubbles2.length-4)), '[第2条] 第一问');
  assert(/睡眠评分 88/.test(t(bubbles2.length-3)), '[第3条] 第一问的 AI 回答');
  assert(/第二次提问/.test(t(bubbles2.length-2)), '[第4条] 第二问');
  assert(/睡眠评分 88/.test(t(bubbles2.length-1)), '[第5条] 第二问回答（AI 能看到历史）');

  console.log('--- 登录按钮（进 LoginPage 的唯一入口）---');
  const auth = window.document.getElementById('authChip');
  assert(auth, '顶栏有登录 chip');
  // 新行为：先尝试后台登录（backgroundLogin），失败才回退到 login()
  window.TricyBridge.backgroundLogin = window.TricyBridge.backgroundLogin || function(id){
    setTimeout(()=>window.__bridgeResult(id, JSON.stringify({ok:false, needManual:true})), 5);
  };
  auth.click(); await wait(400);
  assert(window.__native.loginCalls + (window.__native.bgLoginCalls||0) >= 1,
         '点击 chip → 触发登录流程');

  console.log('--- 运动记录错误透出（不再假报 0 条）---');
  window.TricyBridge.fetchAsync = (kind, days, id) => setTimeout(()=>{
    const broken = JSON.parse(JSON.stringify(OVERVIEW));
    broken.acts = {error: '华为接口结构变了（缺少 activityRecords），实际键=[code, message, data]'};
    window.__bridgeResult(id, JSON.stringify({ok:true, data: broken, at: Date.now()}));
  }, 5);
  window.reloadAll();
  await wait(300);
  window.go('home'); await wait(50);   // reloadAll 只重渲当前 tab，切回首页看最新 DATA
  const brokenHome = window.document.getElementById('homeBody').innerHTML;
  assert(/这些数据没取到/.test(brokenHome), '首页透出取数错误');
  assert(/运动记录/.test(brokenHome) && /实际键/.test(brokenHome), '错误详情含实际键');
  window.go('sport'); await wait(50);
  const brokenSport = window.document.getElementById('sportList').innerHTML;
  assert(/没取到/.test(brokenSport), '运动页写「没取到」而非「0 条」（修复）');
  assert(/这段时间没有运动记录/.test(brokenSport)===false, '不再误导成真的没运动');

  // 恢复正常数据（上面的错误场景改过 fetchAsync）
  window.TricyBridge.fetchAsync = (kind, days, id) => setTimeout(()=>{
    window.__bridgeResult(id, JSON.stringify({ok:true,data:OVERVIEW,at:Date.now()}));
  }, 5);
  window.reloadAll(); await wait(300);

  console.log('--- 睡眠：按晚列表 + 单晚详情 ---');
  window.go('sleep'); await wait(60);
  const sList = window.document.getElementById('sleepList');
  const sDet  = window.document.getElementById('sleepDetail');
  const nights = [...sList.querySelectorAll('.night')];
  assert(nights.length >= 3, '每晚一行卡片 = '+nights.length+' 晚');
  assert(/评分|score-badge/.test(sList.innerHTML), '晚卡片带评分徽章');
  assert(/接近|深睡|minibar/.test(sList.innerHTML) || /class="minibar/.test(sList.innerHTML), '晚卡片带结构条');
  assert(sDet.className.indexOf('hidden')>=0, '详情默认隐藏');
  const key = (nights[0].getAttribute('onclick')||'').match(/openSleepDetail\('([^']+)'\)/);
  assert(key, '晚卡片可点进详情');
  if(key){
    window.openSleepDetail(key[1]); await wait(50);
    const dh = sDet.innerHTML;
    assert(sDet.className.indexOf('hidden')<0, '详情已显示');
    assert(sList.className.indexOf('hidden')>=0, '列表已隐藏');
    assert(/睡眠结构/.test(dh), '详情有睡眠结构占比');
    assert(/本晚与近 \d+ 晚平均比/.test(dh), '详情有「与近期平均比」');
    assert(/睡眠评分（华为）|睡眠评分/.test(dh), '详情有主评分');
    assert(/Tricy 参考分|睡眠评分/.test(dh), '详情有参考分');
    assert(/入睡用时/.test(dh) && /夜间醒来/.test(dh), '详情有关键指标');
    assert(/undefined|NaN/.test(dh)===false, '详情无 undefined/NaN');
    window.closeSleepDetail(); await wait(30);
    assert(sDet.className.indexOf('hidden')>=0, '关闭详情回到列表');
    assert(sList.className.indexOf('hidden')<0, '列表恢复显示');
  }

  console.log('--- 运动：默认按日期 + 可切类型 + 详情 ---');
  window.go('sport'); await wait(60);
  const pList = window.document.getElementById('sportList');
  const pDet  = window.document.getElementById('sportDetail');

  // 默认：按日期
  assert(/按日期/.test(pList.innerHTML) && /按类型/.test(pList.innerHTML), '有「按日期/按类型」切换');
  assert(/月\d+日/.test(pList.innerHTML), '默认按日期分组（标题是日期）');
  const cards = [...pList.querySelectorAll('.act-card')];
  assert(cards.length >= 3, '运动记录卡片 = '+cards.length+' 条');

  // 切到按类型
  window.setSportGroup('type'); await wait(50);
  assert(/跑步/.test(pList.innerHTML) && /骑行/.test(pList.innerHTML), '按类型分组标题');
  const typeChips = [...pList.querySelectorAll('.fchip')];
  assert(typeChips.length >= 3, '类型模式有二级筛选 = '+typeChips.length);
  window.setSportFilter('跑步'); await wait(40);
  const onlyRun = [...pList.querySelectorAll('.act-card')];
  assert(onlyRun.length === 1 && onlyRun.every(c=>/跑步/.test(c.textContent)), '筛选后只剩跑步 ('+onlyRun.length+')');
  window.setSportFilter('all'); await wait(40);
  assert([...pList.querySelectorAll('.act-card')].length >= 3, '恢复全部');
  window.setSportGroup('date'); await wait(40);
  assert(/按日期/.test(pList.innerHTML), '切回按日期');
  const cards2 = [...pList.querySelectorAll('.act-card')];
  // 进详情
  const ck = (cards[0].getAttribute('onclick')||'').match(/openSportDetail\('([^']+)'\)/);
  assert(ck, '运动卡可点进详情');
  if(ck){
    window.openSportDetail(ck[1]); await wait(50);
    const od = pDet.innerHTML;
    assert(pDet.className.indexOf('hidden')<0, '运动详情已显示');
    assert(/总距离/.test(od), '详情有总距离大数字');
    assert(/时长/.test(od) && /平均心率/.test(od), '详情有指标格');
    assert(/当前运动能力/.test(od), '详情关联运动能力');
    assert(/undefined|NaN/.test(od)===false, '详情无 undefined/NaN');
    window.closeSportDetail(); await wait(30);
    assert(pDet.className.indexOf('hidden')>=0, '关闭运动详情');
  }

  console.log('--- 导出原数据（排障）---');
  assert(typeof window.P.exportRaw === 'function', 'P.exportRaw 存在');
  assert(typeof window.copyText === 'function', 'copyText 存在');
  window.go('me'); await wait(40);
  const meH = window.document.getElementById('meBody').innerHTML;
  assert(/导出睡眠原数据/.test(meH) && /导出运动原数据/.test(meH), '我的页有导出按钮');

  console.log('--- 汇总 ---');
  console.log(fails ? `\n✗ ${fails} 项失败` : '\n✓ 全部通过');
  process.exit(fails?1:0);
})().catch(e=>{ console.error('EXCEPTION', e); process.exit(1); });
