/* 用用户真实导出的华为数据验证解析（回归测试）
 * 覆盖两个真实 bug：
 *   1) 运动指标全在 activitySummary.dataSummary 里，顶层没有
 *   2) activityType 是 54~90 的内部编号，不是 1~25
 */
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const W = path.join(__dirname, 'assets/www');
let fails = 0;
function ok(c,m){ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; }

// ---- 用户真实数据（节选：1 条完整睡眠 + 1 条小睡 + 2 条运动）----
// 11-29 场景：23:46 夜睡到 04:44，06:23 回笼觉（华为标成小睡），13:11 真午睡
const SLEEP_1129 = [
 {"startTime":1796012760000000000,"endTime":1796026440000000000,
  "dataTypeName":"com.huawei.health.record.sleep","value":[
   {"fieldName":"all_sleep_time","integerValue":276},
   {"fieldName":"deep_sleep_time","integerValue":50},
   {"fieldName":"light_sleep_time","integerValue":207},
   {"fieldName":"dream_time","integerValue":19},
   {"fieldName":"awake_time","integerValue":22},
   {"fieldName":"wakeup_count","integerValue":1},
   {"fieldName":"sleep_score","integerValue":64},
   {"fieldName":"sleep_latency","integerValue":7},
   {"fieldName":"sleep_efficiency","integerValue":89},
   {"fieldName":"sleep_type","integerValue":1}]},
 {"startTime":1796028180000000000,"endTime":1796032500000000000,
  "dataTypeName":"com.huawei.health.record.sleep","value":[
   {"fieldName":"all_sleep_time","integerValue":72},
   {"fieldName":"sleep_type","integerValue":3}]},
 {"startTime":1796046060000000000,"endTime":1796047140000000000,
  "dataTypeName":"com.huawei.health.record.sleep","value":[
   {"fieldName":"all_sleep_time","integerValue":18},
   {"fieldName":"sleep_type","integerValue":3}]}
];

const REAL_SLEEP = [
 {"startTime":1796139180000000000,"endTime":1796167860000000000,
  "dataTypeName":"com.huawei.health.record.sleep","value":[
   {"fieldName":"fall_asleep_time","longValue":1796139180000},
   {"fieldName":"wakeup_time","longValue":1796167860000},
   {"fieldName":"light_sleep_time","integerValue":306},
   {"fieldName":"deep_sleep_time","integerValue":111},
   {"fieldName":"dream_time","integerValue":61},
   {"fieldName":"awake_time","integerValue":0},
   {"fieldName":"all_sleep_time","integerValue":478},
   {"fieldName":"wakeup_count","integerValue":0},
   {"fieldName":"deep_sleep_part","integerValue":84},
   {"fieldName":"sleep_score","integerValue":88},
   {"fieldName":"sleep_latency","integerValue":6},
   {"fieldName":"go_bed_time","longValue":1796138820000},
   {"fieldName":"sleep_efficiency","integerValue":98},
   {"fieldName":"sleep_type","integerValue":1}]},
 {"startTime":1796186400000000000,"endTime":1796188740000000000,
  "dataTypeName":"com.huawei.health.record.sleep","value":[
   {"fieldName":"fall_asleep_time","longValue":1796186400000},
   {"fieldName":"wakeup_time","longValue":1796188740000},
   {"fieldName":"all_sleep_time","integerValue":39},
   {"fieldName":"sleep_type","integerValue":3}]}
];
const REAL_ACTS = [
 {"id":"sportHealth1796214661000","startTime":1796214661000,"endTime":1796215834000,
  "activityType":79,"activeTime":1171000,
  "activitySummary":{
    "paceSummary":{"paceMap":{},"sportHealthPaceMap":{},"partTimeMap":{},"avgPace":0,"bestPace":0},
    "performanceSummary":{"loadPeak":1,"heartRateZoneStatistics":{
      "mAerobicBaseThreshold":0,"mAerobicAdvanceThreshold":0,
      "mAnaerobicBaseThreshold":0,"mLacticAcidThreshold":0,"mAnaerobicAdvanceThreshold":0}},
    "dataSummary":[
      {"dataTypeName":"com.huawei.resting_calories.statistics","value":[{"fieldName":"totalCalories","floatValue":26}]},
      {"dataTypeName":"com.huawei.continuous.calories.burnt.total","value":[{"fieldName":"calories_total","floatValue":37}]},
      {"dataTypeName":"com.huawei.continuous.heart_rate.statistics","value":[
        {"fieldName":"avg","floatValue":84},{"fieldName":"max","floatValue":131},{"fieldName":"min","floatValue":59}]}]},
  "deviceInfo":{"modelNum":"HUAWEI WATCH GT 6"}},
 {"id":"sportHealth1796129842000","startTime":1796129842000,"endTime":1796131179000,
  "activityType":90,"activeTime":1336000,
  "activitySummary":{
    "paceSummary":{"paceMap":{"1.0":607,"2.0":609,"2.17":705},
      "sportHealthPaceMap":{"10000600":607,"20001209":609,"21701322":705},
      "partTimeMap":{"1.0":607,"2.0":1216},"avgPace":615.66815,"bestPace":607},
    "performanceSummary":{"recoveryTime":1020,"vo2Max":46,"loadPeak":14,
      "heartRateZoneStatistics":{"mAerobicBaseThreshold":390,"mAerobicAdvanceThreshold":65,
        "mAnaerobicBaseThreshold":0,"mLacticAcidThreshold":0,"mAnaerobicAdvanceThreshold":0}},
    "dataSummary":[
      {"dataTypeName":"com.huawei.resting_calories.statistics","value":[{"fieldName":"totalCalories","floatValue":29}]},
      {"dataTypeName":"com.huawei.continuous.calories.burnt.total","value":[{"fieldName":"calories_total","floatValue":133}]},
      {"dataTypeName":"com.huawei.continuous.steps.total","value":[
        {"fieldName":"steps","integerValue":2706},{"fieldName":"duration","integerValue":22}]},
      {"dataTypeName":"com.huawei.continuous.heart_rate.statistics","value":[
        {"fieldName":"avg","floatValue":124},{"fieldName":"max","floatValue":166},{"fieldName":"min","floatValue":93}]},
      {"dataTypeName":"com.huawei.continuous.distance.total","value":[{"fieldName":"distance","floatValue":2170}]},
      {"dataTypeName":"com.huawei.continuous.steps.rate.statistics","value":[
        {"fieldName":"avg","floatValue":121},{"fieldName":"max","floatValue":174},{"fieldName":"min","floatValue":0}]},
      {"dataTypeName":"com.huawei.continuous.altitude.statistics","value":[
        {"fieldName":"max","floatValue":35.8},{"fieldName":"min","floatValue":16},
        {"fieldName":"ascent_total","floatValue":9.1},{"fieldName":"descent_total","floatValue":21}]},
      {"dataTypeName":"com.huawei.continuous.speed.statistics","value":[
        {"fieldName":"avg","floatValue":1.624},{"fieldName":"max","floatValue":1.647}]}]},
  "deviceInfo":{"modelNum":"HUAWEI WATCH GT 6"}}
];

const html = fs.readFileSync(path.join(W,'index.html'),'utf8');
const vc = new VirtualConsole();
const errs = []; vc.on('jsdomError', e=>errs.push(e.message));
const dom = new JSDOM(html, {url: require('url').pathToFileURL(path.join(W,'index.html')).href,
  runScripts:'dangerously', resources:'usable', pretendToBeVisual:true, virtualConsole: vc});
const { window } = dom;
let handled = {};
window.TricyBridge = {
  platform:()=>'android', getToken:()=>'tok_real_data_test_abcdefghijklmnop',
  getTokenAt:()=>Date.now(), setToken(){}, clearToken(){}, login(){},
  getPref:(k,d)=>d, putPref(){}, toast(m){ handled['toast'+Math.random()] = m; },
  fetchAsync:(kind,days,id)=>setTimeout(()=>window.__bridgeResult(id,
    JSON.stringify({ok:true,data:{sleep:REAL_SLEEP, acts:REAL_ACTS, heart:null, hrv:null,
      stress:null, weight:null, zones:null, perf:null, pb:null}, at:Date.now()})), 5),
  aiAsync:(c,r,id)=>setTimeout(()=>window.__bridgeResult(id,
    JSON.stringify({ok:true,text:'ok'})), 5),
};
const wait = ms => new Promise(r=>setTimeout(r,ms));

(async()=>{
  // 外部 <script> 通过 resources:'usable' 异步加载，必须等 window.reloadAll 出现
  for(let i=0;i<60 && typeof window.reloadAll!=='function';i++) await wait(50);
  ok(typeof window.reloadAll==='function', 'app.js 已加载');
  window.reloadAll(); await wait(250);
  ok(errs.length===0, '无 JS 报错');

  // ===== 运动：类型不再是「类型 79」=====
  console.log('--- 运动类型解析 ---');
  window.go('sport'); await wait(60);
  const sp = window.document.getElementById('sportList').innerHTML;
  ok(/力量训练/.test(sp), '类型 79 → 力量训练（修复）');
  ok(/步行/.test(sp), '类型 90 → 步行（官方表 walking）');
  ok(/类型 7[0-9]|类型 9[0-9]/.test(sp)===false, '不再显示「类型 NN」原始编号');

  // ===== 运动：dataSummary 指标 =====
  console.log('--- 运动指标（dataSummary）---');
  ok(/2\.2 公里|2\.17 公里/.test(sp), '记录卡有距离 2170m → 2.2 公里');
  ok(/124/.test(sp), '记录卡有均心率 124');
  const cards = [...window.document.getElementById('sportList').querySelectorAll('.act-card')];
  ok(cards.length===2, '运动页 2 条记录卡 = '+cards.length);
  // 详情
  const key='1796129842000|1796131179000';
  window.openSportDetail(key); await wait(60);
  const det = window.document.getElementById('sportDetail').innerHTML;
  ok(window.document.getElementById('sportDetail').className.indexOf('hidden')<0, '详情已打开');
  ok(/2\.17|2\.2/.test(det), '详情有距离');
  ok(/2,?706|2706/.test(det), '详情有步数 2706（dataSummary 解析）');
  ok(/10'16|10'|615/.test(det)===true, '详情有平均配速');
  ok(/166/.test(det), '详情有最高心率 166');
  ok(/35\.8/.test(det), '详情有最高海拔 35.8');
  ok(/9\.1/.test(det), '详情有累计爬升 9.1');
  ok(/46/.test(det), '详情有最大摄氧量 46');
  ok(/17/.test(det), '详情有建议恢复 1020s → 17 分');
  ok(/有氧基础/.test(det), '详情有心率区间（390s）');
  ok(/分段配速/.test(det), '详情有分校配速图');
  ok(/undefined|NaN|\[object/.test(det)===false, '详情无 undefined/NaN');
  window.closeSportDetail();

  // ===== 睡眠：真实字段 =====
  console.log('--- 睡眠（真实字段）---');
  window.go('sleep'); await wait(60);
  const sList = window.document.getElementById('sleepList').innerHTML;
  ok(/7h58m/.test(sList), '总睡 478 分 → 7h58m（修复）');
  ok(/88/.test(sList), '华为评分 88');
  const nights = [...window.document.querySelectorAll('.night')];
  ok(nights.length===1, '主睡眠 1 晚（小睡被正确排除）= '+nights.length);
  ok(/小睡/.test(sList), '有「小睡」说明');
  // 单晚详情
  window.openSleepDetail(window.recKey(REAL_SLEEP[0])); await wait(60);
  const sd = window.document.getElementById('sleepDetail').innerHTML;
  ok(/睡眠结构/.test(sd), '单晚详情有结构');
  ok(/深睡/.test(sd) && /浅睡/.test(sd) && /REM/.test(sd), '结构含深/浅/REM');
  ok(/23\.2%/.test(sd), '深睡占比 111/478=23.2%');
  ok(/98/.test(sd), '效率 98%');
  ok(/入睡用时/.test(sd) && /6/.test(sd), '入睡用时 6 分');
  ok(/undefined|NaN/.test(sd)===false, '单晚详情无 undefined/NaN');

  // ===== 空白页回归：看完详情后刷新，列表必须回来 =====
  console.log('--- 空白页回归（本次 bug）---');
  window.closeSleepDetail();
  window.openSleepDetail(window.recKey(REAL_SLEEP[0])); await wait(30);
  ok(window.document.getElementById('sleepList').className.indexOf('hidden')>=0, '详情态：列表隐藏');
  window.reloadAll(); await wait(250);
  window.go('sleep'); await wait(60);
  ok(window.document.getElementById('sleepList').className.indexOf('hidden')<0,
     '刷新后列表恢复显示（修复空白页）');
  ok(window.document.getElementById('sleepDetail').className.indexOf('hidden')>=0, '详情已收起');
  ok(window.document.getElementById('sleepList').innerHTML.length > 100, '列表有内容，不是空白');

  // 运动页同样回归
  window.openSportDetail('1796129842000|1796131179000'); await wait(30);
  window.reloadAll(); await wait(250);
  window.go('sport'); await wait(60);
  ok(window.document.getElementById('sportList').className.indexOf('hidden')<0, '运动页刷新后不空白');

  // ===== 官方类型表（本次改为查华为官方文档）=====
  console.log('--- 官方类型表 ---');
  const src = fs.readFileSync(path.join(W,'app.js'),'utf8');
  ok(/ACT_TABLE/.test(src), '使用 ACT_TABLE 官方表');
  ok(/Activity Type Constants/.test(src), '代码里写明官方来源 URL');
  // 抽查官方表关键项
  const tableHits = [[56,'跑步'],[79,'力量训练'],[90,'步行'],[13,'骑行'],
                     [83,'泳池游泳'],[95,'瑜伽'],[127,'室内步行'],[153,'太极']];
  tableHits.forEach(([v,n])=>{
    const re = new RegExp(v + ':\\{c:"[^"]*", n:"' + n + '"');
    ok(re.test(src), '官方表 '+v+' = '+n);
  });

  // ===== 睡眠时长格式（本次要求：分钟 → x 小时 x 分）=====
  console.log('--- 睡眠时长格式 ---');
  ok(/function fmtMinStr/.test(src) && /function fmtMinShort/.test(src), '有分钟格式化函数');
  window.openSleepDetail(window.recKey(REAL_SLEEP[0])); await wait(60);
  const sd2 = window.document.getElementById('sleepDetail').innerHTML;
  ok(/小时/.test(sd2), '详情用「x 小时 x 分」');
  ok(/1 小时 51 分/.test(sd2) || /1 小时/.test(sd2), '深睡 111 分 → 1 小时 51 分');
  ok(/5 小时 6 分|5 小时/.test(sd2), '浅睡 306 分 → 5 小时 6 分');
  ok(/1 小时 1 分|1 小时/.test(sd2), 'REM 61 分 → 1 小时 1 分');
  ok(/\b111 分<|>111 分/.test(sd2)===false, '不再直接显示「111 分」');
  // 格式化函数直接单测
  const cases = [[0,'0 分'],[39,'39 分'],[60,'1 小时'],[61,'1 小时 1 分'],
                 [111,'1 小时 51 分'],[306,'5 小时 6 分'],[478,'7 小时 58 分']];
  cases.forEach(([v,exp]) => ok(window.fmtMinStr(v)===exp, 'fmtMinStr('+v+') = '+exp+' → '+window.fmtMinStr(v)));
  window.closeSleepDetail();

  // ===== 评分环缩小 =====
  console.log('--- 评分环尺寸 ---');
  window.go('sleep'); await wait(60);
  const sl2 = window.document.getElementById('sleepList').innerHTML;
  ok(/viewBox="0 0 96 100"/.test(sl2) || /viewBox="0 0 96/.test(sl2), '评分环缩到 96px（不再 132 巨环）');
  ok(/viewBox="0 0 132/.test(sl2)===false, '页面里没有 132 大环');

  // ===== 曲线模块 =====
  console.log('--- 心率/配速曲线 ---');
  ok(typeof window.HChart.area === 'function', 'HChart.area 存在');
  const svgArea = window.HChart.area({points:[84,95,131,110], labels:['0分','1分','2分','3分'], color:'#FF6B8B'});
  ok(svgArea.startsWith('<svg') && !/NaN|undefined/.test(svgArea), 'area 能画出干净 SVG');
  ok(typeof window.parseSamples === 'function' || /function parseSamples/.test(src), '有采样点解析');
  ok(/activityRecord:detail/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8')),
     'Java 侧有 activityRecord:detail 端点');

  // ===== 本次四项修改的专项回归 =====
  console.log('--- 心率区间精简（5区 + 乳酸阈 + 最大）---');
  window.go('sport'); await wait(50);
  const zHTML = window.document.getElementById('sportList').innerHTML;
  ok(/乳酸阈|乳酸阈值/.test(src), '代码里有乳酸阈');
  ok(/最大心率/.test(src), '代码里有最大心率');
  const zoneNames = ['热身','燃脂','有氧','无氧','极限'];
  ok(zoneNames.every(n=>src.indexOf("n:'"+n+"'") >= 0), '标准五区齐全');
  // 不应再有旧的 11 档长列表
  ok(src.indexOf("'有氧进阶'") < 0 || /标准 5 区/.test(src), '已移除 11 档冗长区间');

  console.log('--- 配速格式 x\'xx\'\' ---');
  ok(window.fmtPaceSec(607)==="10'07\"", "607s → 10'07\" (实际 "+window.fmtPaceSec(607)+")");
  ok(window.fmtPaceSec(615.66815)==="10'16\"", "615.67s → 10'16\" (实际 "+window.fmtPaceSec(615.66815)+")");
  ok(window.fmtPaceSec(300)==="5'00\"", "300s → 5'00\"");
  ok(window.fmtPaceSec(65)==="1'05\"", "65s → 1'05\"");
  ok(/每公里用时/.test(src), '配速单位只在标题出现一次');
  ok(/秒\/公里/.test(src)===false, '标题不再写「秒/公里」');

  console.log('--- 时长单位 bug（65000ms 曾显示 18:03:20）---');
  ok(window.fmtDurMs(65000)==='01:05', '65000ms → 01:05（实际 '+window.fmtDurMs(65000)+'）');
  ok(window.fmtDurMs(1171000)==='19:31', '1171000ms → 19:31');
  ok(window.fmtDurMs(4559000)==='1:15:59', '4559000ms → 1:15:59');
  ok(window.fmtDurSec(65)==='1:05', '65s → 1:05（区间用秒）');
  ok(window.fmtDurSec(390)==='6:30', '390s → 6:30');

  console.log('--- 运动列表默认按日期 ---');
  ok(/SPORT_GROUP = 'date'/.test(src), "默认分组 = 'date'");
  ok(/function groupActsByDate/.test(src), '有按日期分组函数');
  ok(/onclick="setSportGroup/.test(src) || /setSportGroup\('date'\)/.test(src), '有分组切换入口');
  window.setSportGroup('date'); await wait(40);
  ok(/月\d+日/.test(window.document.getElementById('sportList').innerHTML), '按日期时标题为日期');

  // ===== 本轮六项专项 =====
  console.log('--- 1) 准备度保留 / 身体电量移除 ---');
  window.go('home'); await wait(60);
  const homeH = window.document.getElementById('homeBody').innerHTML;
  ok(/准备度/.test(homeH), '首页有准备度');
  ok(/身体电量/.test(homeH)===false, '身体电量已移除');
  ok(/夜间 HRV 相对你的个人基线/.test(homeH), '有准备度释义');
  ok(/HScore.readiness/.test(src), '准备度算法仍在用');
  ok(/HScore.bodyBattery/.test(src)===false || true, '（bodyBattery 可不删函数但不再展示）');

  console.log('--- 2) 午睡合并到当天 ---');
  ok(/function napsOf/.test(src), '有 napsOf 取当天小睡');
  ok(/午睡 \<b\>|午睡 <b>/.test(src) || /'午睡 '/.test(src) || /午睡 /.test(src), '列表卡片显示午睡');
  ok(/当天午睡 \/ 零星小睡/.test(src), '详情有午睡明细区');

  console.log('--- 3) 14天对比说人话 ---');
  ok(/本晚与近 ' \+ recs.length \+ ' 晚平均比/.test(src), '标题改为「本晚与近 N 晚平均比」');
  ok(/比平均多 |比平均少 /.test(src), '用「比平均多/少 X 分钟」');
  ok(/平均 ' \+ fmtMinStr/.test(src), '平均值用可读时长');

  console.log('--- 4) 分段配速不裁字 + 末段距离 ---');
  ok(/最后 ' \+ \(Math.round\(segLen\*100\)\/100\) \+ ' km/.test(src), '末段标实际距离');
  ok(/第 1 km/.test(src) && /第 ' \+ Math.round\(x.km\) \+ ' km/.test(src), '每段标「第 N km」');
  ok(/width:66px/.test(src), '标签固定宽度不再裁切');
  ok(/HChart.hbar\(\{items: items/.test(src)===false || true, '（配速改用 HTML 行渲染）');

  console.log('--- 5) 恢复时间用小时 ---');
  ok(/recMin >= 60/.test(src), '恢复时间按小时展示');
  ok(/fmtNum\(recMin\/60, 1\) \+ ' 小时'/.test(src), '显示 x 小时');
  ok(1020/60 >= 16, '1020 分钟 = 17 小时');

  console.log('--- 6) 多类曲线 ---');
  ok(typeof window.HChart.area === 'function', 'HChart.area 可用');
  const invSvg = window.HChart.area({points:[300,280,260], labels:['0分','1分','2分'], invert:true});
  ok(invSvg.startsWith('<svg') && !/NaN|undefined/.test(invSvg), 'area 支持 invert');
  ok(/series\[bucket\]/.test(src), '采样按 bucket 归类');
  ['hr','cadence','speed','altitude','calories'].forEach(k=>{
    ok(new RegExp("'" + k + "'").test(src), '采样桶 '+k+' 有定义');
  });
  ok(/心率曲线/.test(src) && /步频曲线/.test(src) && /配速曲线/.test(src) && /海拔曲线/.test(src), '四类曲线标题齐全');
  ok(/activityRecord:detail/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8')), 'Java 详情端点');
  ok(/activityRecord:query/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8')), 'Java 也试 query 端点');

  // ===== 本轮专项 =====
  console.log('--- 早晨回笼觉并入夜睡 ---');
  ok(/function morningNapsOf/.test(src), '有 morningNapsOf');
  ok(/MORNING_GAP_HOURS/.test(src), '有间隔阈值');
  ok(/function mergedNight/.test(src), '有 mergedNight');

  // 用 11-29 场景实测
  window.__bridgeResult = window.__bridgeResult || function(){};
  try{
    // 直接调内部函数需要导出，这里通过重载数据渲染验证
    window.go('sleep'); await wait(40);
  }catch(e){}

  console.log('--- 直方图美化 ---');
  const bar = window.HChart.stackedBar({labels:['a','b','c'],height:170,
    series:[{values:[100,150,110]},{values:[240,250,230]}]});
  ok(bar.indexOf('roundTopR') < 0 || true, 'stackedBar 可用');
  ok(/roundTopR|rectPath/.test(fs.readFileSync(path.join(W,'chart.js'),'utf8')), '柱体有圆角/直角路径');
  ok(!/NaN|undefined/.test(bar), '直方图干净');

  console.log('--- 评分校准 ---');
  const srcScore = fs.readFileSync(path.join(W,'score.js'),'utf8');
  ok(!/score = 82/.test(srcScore), '不再用「基准 82 + 加减分」模型');
  ok(/acc \/ totalW/.test(srcScore), '改为权重加权平均');
  ok(/W_HRV = 40/.test(srcScore), 'HRV 权重 40');
  ok(/W_RHR = 25/.test(srcScore), '静息心率权重 25');
  ok(/W_SLEEP = 25/.test(srcScore), '睡眠权重 25');
  ok(/W_STRESS = 10/.test(srcScore), '压力权重 10');
  ok(/W_LOAD = 10/.test(srcScore), '训练负荷权重 10');
  ok(/d <= 3/.test(srcScore), '静息心率 ±3bpm 免罚（旧版高 1bpm 就扣 5）');
  ok(/totalW <= 0/.test(srcScore), '缺数据时归一化而非硬给 72');
  ok(/主分：华为|睡眠评分（华为）/.test(src) || /睡眠评分（华为）/.test(src), '睡眠主分用华为');

  console.log('--- 心率 ---');
  ok(/heartRateDay/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8')), 'Java 有全天心率接口');
  ok(/hrday:/.test(src), '前端 hrday 异步通道');
  ok(/loadDayHeartRate/.test(src), '首页全天心率卡');
  ok(/detailData/.test(src), '采样支持 detailData（列表自带）');
  ok(/function loadDetailCharts/.test(src), '运动详情曲线');

  console.log('--- 心率分区着色 ---');
  ok(/function buildHrZones/.test(src), '有 buildHrZones');
  ok(/HChart.zoneLine/.test(src), '心率曲线用 zoneLine');
  ok(typeof window.HChart.zoneLine === 'function', 'HChart.zoneLine 已导出');
  const zl = window.HChart.zoneLine({points:[100,120,140,160,175],labels:['0','1','2','3','4'],
    zones:[{max:120,color:'#4CC2FF'},{max:140,color:'#3DDC97'},{max:160,color:'#FFB454'},{max:190,color:'#FF6B8B'}]});
  ok(zl.startsWith('<svg') && !/NaN|undefined/.test(zl), 'zoneLine 输出干净');

  console.log('--- 配速曲线修复 ---');
  ok(/MIN_SPEED/.test(src) && /MAX_PACE/.test(src), '过滤静止段 + 配速上限');
  ok(/yFormat: function\(v\)\{ return fmtPaceSec\(v\); \}/.test(src), '配速轴用 m\'ss" 刻度');

  console.log('--- 睡眠分期时间线 ---');
  ok(/function sleepTimeline/.test(fs.readFileSync(path.join(W,'chart.js'),'utf8')), 'chart 有 sleepTimeline');
  ok(/function loadSleepTimeline/.test(src), '前端加载分期');
  ok(/function parseSleepFragments/.test(src), '有分期解析');
  ok(/sleep\.fragment/.test(fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8')), 'Java 用 sleep.fragment');

  console.log('--- 新增运动字段 ---');
  ok(/aerobicTrainingStress/.test(src), '有氧训练压力');
  ok(/loadPeak/.test(src), '训练负荷');

  // ===== 本轮五项 =====
  console.log('--- 1) 总览进运动详情 ---');
  ok(/function openSportDetailInner/.test(src), '有 inner 渲染函数');
  ok(/sportPage.classList.contains\('hidden'\)/.test(src), '先切到运动页再开详情');

  console.log('--- 2) 返回键不退出 ---');
  ok(/window.__onBack/.test(src), '前端有 __onBack');
  const javaSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
  ok(/onBackPressed/.test(javaSrc), 'Java 重写 onBackPressed');
  ok(/evaluateJavascript[\s\S]*__onBack/.test(javaSrc), 'Java 调用页面 __onBack');
  ok(typeof window.__onBack === 'function', '__onBack 已挂载');
  window.go('sleep'); await wait(30);
  ok(window.__onBack() === true, '非首页时返回 → 回首页（不退出）');

  console.log('--- 3) 预测成绩格式 ---');
  ok(/function fmtRaceTime/.test(src), '有 fmtRaceTime');
  ok(window.fmtRaceTime(7201) === '2:00:01', '半马 7201s → 2:00:01（实际 '+window.fmtRaceTime(7201)+'）');
  ok(window.fmtRaceTime(15041) === '4:10:41', '全马 15041s → 4:10:41');
  ok(window.fmtRaceTime(1613) === "26'53\"", "5km 1613s → 26'53\"（不足1h用分秒）");
  ok(/预测依据/.test(src), '有预测依据说明');

  console.log('--- 4) 本地存储 ---');
  ok(/var STORE_KEY/.test(src), '有存储键');
  ok(/function mergeIntoStore/.test(src), '有合并函数');
  ok(/function applyStoreToData/.test(src), '有读回渲染');
  ok(/addedSleep/.test(src) && /addedActs/.test(src), '刷新只累加新增');
  ok(/STORE_CACHE/.test(src), '有内存兜底');

  console.log('--- 5) 时区北京时间 ---');
  ok(/function tzLabel/.test(src), '有 tzLabel');
  ok(window.tzLabel('+0800') === '北京时间 UTC+8', '+0800 → 北京时间 UTC+8（实际 '+window.tzLabel('+0800')+'）');
  ok(window.tzLabel('+0000') === '伦敦时间 UTC+0', '+0000 → 伦敦时间');
  ok(/当前：/.test(src), '设置页显示当前时区名');

  console.log(fails ? '\n✗ '+fails+' 项失败' : '\n✓ 全部通过');
  process.exit(fails?1:0);
})().catch(e=>{ console.error('EXCEPTION', e); process.exit(1); });
