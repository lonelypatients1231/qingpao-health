/* AI 数据访问层：默认带上完整记录；问题提到时间范围时额外单列 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
 {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
  resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms||40));

const now=new Date();
const TODAY=new Date(now.getFullYear(),now.getMonth(),now.getDate());
const at=(off,h,m)=>{const d=new Date(TODAY);d.setDate(d.getDate()-off);d.setHours(h,m,0,0);return d;};

const mkAct=(off,h,m,type,dist,ms,hr,maxhr)=>({
  startTime:at(off,h,m).getTime(), endTime:at(off,h,m).getTime()+ms,
  activityType:type, activeTime:ms,
  activitySummary:{dataSummary:[
    {dataTypeName:'com.huawei.continuous.distance.total',value:[{fieldName:'distance',floatValue:dist}]},
    {dataTypeName:'com.huawei.continuous.heart_rate.statistics',
     value:[{fieldName:'avg',floatValue:hr},{fieldName:'max',floatValue:maxhr||hr+20}]}]}});

const mkSleep=(off,inH,inM,outH,outM,total,deep,light,rem,awake,score)=>({
  startTime:String(at(off,inH,inM).getTime()*1e6),
  endTime:String(at(off,outH,outM).getTime()*1e6),
  value:[
    {fieldName:'all_sleep_time',integerValue:total},
    {fieldName:'deep_sleep_time',integerValue:deep},
    {fieldName:'light_sleep_time',integerValue:light},
    {fieldName:'dream_time',integerValue:rem},
    {fieldName:'awake_time',integerValue:awake},
    {fieldName:'sleep_score',integerValue:score},
    {fieldName:'sleep_efficiency',integerValue:95},
    {fieldName:'sleep_type',integerValue:1}]});

const ACTS=[
  mkAct(20,19,0,56,8000,3600000,150),        // 20 天前（超出21天窗口边界内）
  mkAct(3, 20,0,56,9000,3900000,152),
  mkAct(1, 21,31,79,0,1171000,84),           // 昨天 力量
  mkAct(0, 19,57,79,0,245000,92),            // 今天 力量
  mkAct(0, 20,7, 56,10000,4023000,151,172),  // 今天 跑步
  mkAct(0, 21,15,90,2000,1693000,102),       // 今天 步行
];
const SLEEPS=[
  mkSleep(0, 0,16, 7,34, 434, 99, 264, 71, 4, 84),
  mkSleep(1, 23,46, 4,44, 276, 50, 207, 19, 22, 64),
  mkSleep(2, 23,10, 7,5,  450, 90, 280, 80, 3, 88),
];

const PREFS={};
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,data:{sleep:SLEEPS,acts:ACTS,heart:null,hrv:null,stress:null,weight:null,
     zones:{max:190,lactic_acid:168,rest:51,warm_up:114,fat_burn:133,aerobic:152,anaerobic:171},
     perf:null,pb:null},at:Date.now()})),5)};

(async ()=>{
  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await wait(50);
  await wait(250); window.reloadAll(); await wait(400);

  console.log('--- 默认上下文 ---');
  const ctx = window.buildDataContext('');
  ok(/【运动记录】/.test(ctx), '含运动记录段');
  ok(/【睡眠记录】/.test(ctx), '含睡眠记录段');
  ok(ctx.indexOf('今天') >= 0 || /当前时间/.test(ctx), '含当前时间');
  // 今天三条运动
  ok(/跑步/.test(ctx) && /步行/.test(ctx) && /力量训练/.test(ctx), '今天三种运动都在');
  ok(/10\.0 公里|10 公里/.test(ctx), '10 公里跑步明细在');
  ok(/配速/.test(ctx), '带配速');
  ok(/均心率\s*151/.test(ctx), '带心率');
  ok(/深1?小时?39|深 1 小时 39/.test(ctx) || /深1h39|深 1h39/.test(ctx) || /深.*39/.test(ctx), '睡眠深睡时长在');
  ok(/REM/.test(ctx), '睡眠 REM 在');
  ok(/评分\s*84/.test(ctx), '睡眠评分在');

  console.log('--- 年龄 / 最大心率 ---');
  ok(typeof window.myMaxHr === 'function', '有 myMaxHr');
  const auto = window.myMaxHr();
  ok(auto && auto.v === 190, '自动取华为最大心率 190（实际 ' + (auto && auto.v) + '）');
  ok(auto && /华为/.test(auto.src), '标注来源为华为');
  window.ss('age','32');
  ok(window.myAge() === 32, '年龄可保存');
  ok(window.myMaxHr().v === 190, '有华为值时不被年龄估算覆盖');
  window.ss('maxHr','200');
  ok(window.myMaxHr().v === 200 && /手动/.test(window.myMaxHr().src), '手动值优先');
  const zs = window.myHrZones();
  ok(zs.length === 5, '算出 5 个心率区间');
  ok(zs[4].hi === 200, '极限区上限 = 最大心率');
  window.ss('maxHr','');
  ok(window.myMaxHr().v === 190, '清除后回到华为值');
  let dctx = window.buildDataContext('');
  ok(/年龄 32 岁/.test(dctx), '上下文含年龄');
  ok(/最大心率 190 bpm/.test(dctx), '上下文含最大心率');
  ok(/心率区间：热身/.test(dctx), '上下文含心率区间');
  ok(/乳酸阈心率：168/.test(dctx), '上下文含乳酸阈');
  window.ss('age','');

  console.log('--- 默认窗口 = 最近 7 天 ---');
  ok(/最近 7 天/.test(ctx), '标注「最近 7 天」');
  ok(!/最近 21 天/.test(ctx), '不再用 21 天');
  // 20 天前那条 8km 不应出现在默认窗口
  ok(!/8\.0 公里|8 公里/.test(ctx), '20 天前的记录被排除');
  // 3 天前、1 天前、今天都应在
  ok(/9\.0 公里|9 公里/.test(ctx), '3 天前的记录在窗口内');
  ok(/力量训练/.test(ctx), '昨天的力量训练在');

  console.log('--- 时间范围识别 ---');
  ['今天','昨天','前天','本周','上周','本月','最近7天','12月1日'].forEach(function(q){
    const r = window.rangeFromQuestion(q);
    ok(!!r, '识别「'+q+'」→ ' + (r ? r.label : '未识别'));
  });
  ok(window.rangeFromQuestion('我最近状态怎么样') === null, '无关问题不误判范围');

  console.log('--- 按范围取数 ---');
  const ctxY = window.buildDataContext('昨天运动了吗');
  ok(/你问的「昨天」/.test(ctxY), '含「昨天」专项段');
  ok(/昨天运动了吗/.test('昨天运动了吗'), '');
  ok(/力量训练/.test(ctxY), '昨天的力量训练在');

  const ctxT = window.buildDataContext('今天运动了哪些');
  ok(/你问的「今天」/.test(ctxT), '含「今天」专项段');
  ok((ctxT.match(/跑\s*步/g)||[]).length >= 1, '今天记录存在');

  const ctxAll = window.buildDataContext('看看我最近7天');
  ok(/8\.0 公里|8 公里/.test(window.buildDataContext('20天前那次跑步')), '明确问更早的范围时仍能取到');
  ok(/你问的「最近7天」/.test(ctxAll), '含「最近7天」专项段');

  console.log('--- 数据规模合理 ---');
  ok(ctx.length < 9000, '上下文长度可控（' + ctx.length + ' 字符）');

  console.log('--- 接入提问链路 ---');
  const src = fs.readFileSync(path.join(W,'app.js'),'utf8');
  ok(/buildDataContext\(q\)/.test(src), '提问时调用数据访问层');
  ok(!/\+ '\\n\\n' \+ healthDigest\(\)/.test(src), '不再用固定摘要');
  ok(/rangeFromQuestion/.test(src), '含时间范围解析');
  ok(/showAiData/.test(src), '可查看发给模型的数据');
  // 捕获实际发给模型的 system 内容
  let sent = null;
  window.TricyBridge.aiAsync = (cfg, req, id) => {
    const r = JSON.parse(req);
    sent = (r.messages || []).find(m => m.role === 'system') || {};
    setTimeout(()=>window.__bridgeResult(id, JSON.stringify({ ok:true, text:'ok' })), 5);
  };
  window.ss('aiBase','https://api.test/v1'); window.ss('aiKey','sk-x'); window.ss('aiModel','m');
  window.sendChat('今天运动了哪些');
  await wait(300);
  ok(sent && sent.content, '模型收到 system 提示');
  ok(sent && /今天运动了哪些|你问的「今天」/.test(sent.content), '提示里有今天的数据段');
  ok(sent && /跑步/.test(sent.content), '提示里有跑步记录');

  console.log('--- 重试精简上下文不能丢运动数据 ---');
  const slim = window.slimMessages([{role:'system',content:sent.content},{role:'user',content:'上次跑步是什么时候'}]);
  const slimSys = slim[0].content;
  ok(/最近 7 天运动记录/.test(slimSys), '精简上下文带最近 7 天运动');
  ok(/跑步/.test(slimSys) && /9\.0 公里|9 公里/.test(slimSys), '精简上下文有 3 天前那次 9 公里跑步');
  ok(/步\s*行|步行/.test(slimSys), '精简上下文有待步行记录');
  // 21 天前（窗口外）的 8 公里记录也应该以「最近一次」形式给出
  ok(/最近一次运动/.test(slimSys), '精简上下文带最近一次运动');
  // 提问「上次跑步」时应给出跑步类型最近一次
  const ctxRun = window.buildDataContext('我上次跑步是什么时候');
  ok(/最近一次运动/.test(ctxRun), '上下文带最近一次运动');
  ok(/最近一次跑步/.test(ctxRun), '提问跑步时给出最近一次跑步');
  ok(/9\.0 公里|9 公里/.test(ctxRun), '最近一次跑步是 3 天前的 9 公里');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
