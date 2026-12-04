/* 准备度详情：计算分解 + 今日建议 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
 {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
  resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const src=fs.readFileSync(path.join(W,'app.js'),'utf8');

const PREFS={};
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 locateAsync:(id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,data:{
   sleep:[], acts:[], heart:null, hrv:null, stress:null, weight:null, zones:null, perf:null, pb:null
 },at:Date.now()})),5)};

(async()=>{
  for(let i=0;i<80 && typeof window.reloadAll!=='function';i++) await new Promise(r=>setTimeout(r,50));

  console.log('--- 计算分解 ---');
  // 构造一份已知输入
  const m = {
    hrv: 99, hrvBase: { mu: Math.log(60), sd: 0.18 },
    rhr: 49, rhrBase: 53,
    sleepScore: { score: 93 },
    readiness: { score: 90, grade: { text:'优秀', tone:'good' },
      parts: { hrv:{score:90,weight:40,value:'99 ms'}, rhr:{score:80,weight:25,value:'49 bpm（基线 53）'},
               sleep:{score:88,weight:25,value:'93 分 / 7h14m'}, weightsTotal:90 } }
  };
  const bd = window.readinessBreakdown(m);
  ok(bd.score === 90, '读取准备度分数');
  ok(bd.base === null, '不再用「基准分加点」模型');
  ok(bd.items.length >= 3, '至少分解出 3 项（实际 ' + bd.items.length + '）');
  ok(bd.weightsTotal > 0, '有总权重（' + bd.weightsTotal + '）');
  ok(bd.items[0].weightPct > 0, '各项有权重百分比');
  const hrv = bd.items[0], rhr = bd.items[1], slp = bd.items[2];
  ok(/HRV/.test(hrv.name), '第 1 项是 HRV');
  ok(hrv.score >= 85, 'HRV 高于基线 → 高分（' + hrv.score + '）');
  ok(rhr.score >= 80, '静息心率在正常波动内 → 不扣分（' + rhr.score + ' 分）');
  ok(slp.score >= 85, '睡眠 93 分 → 高分（' + slp.score + '）');
  ok(/ln\(HRV\)/.test(hrv.formula), 'HRV 公式可读');
  ok(rhr.value && /基线/.test(rhr.value), '显示基线对比（' + rhr.value + '）');

  // 反向场景：HRV 低 + 心率高 + 睡眠差
  const bad = window.readinessBreakdown({
    hrv: 28, hrvBase: { mu: Math.log(60), sd: 0.18 },
    rhr: 60, rhrBase: 53, sleepScore: { score: 55 },
    readiness: { score: 42, grade: { text:'偏低', tone:'bad' },
      parts: { hrv:{score:30,weight:40,value:'28 ms'}, rhr:{score:45,weight:25,value:'60 bpm（基线 53）'},
               sleep:{score:50,weight:25,value:'55 分 / 5h'} } }
  });
  const badHrv = bad.items.find(function(x){ return /HRV/.test(x.name); });
  const badRhr = bad.items.find(function(x){ return /心率/.test(x.name); });
  const badSlp = bad.items.find(function(x){ return /睡眠/.test(x.name); });
  ok(badHrv.score < 60, 'HRV 低于基线 → 低分（' + badHrv.score + '）');
  ok(badRhr.score < 60, '静息心率高 → 低分（' + badRhr.score + '）');
  ok(badSlp.score < 70, '睡眠差 → 低分（' + badSlp.score + '）');

  console.log('--- 今日建议分级 ---');
  const cases = [[95,'上强度'],[85,'按计划'],[65,'降一级'],[40,'休息']];
  cases.forEach(([s, kw])=>{
    const adv = window.readinessAdvice(s);
    const txt = adv.title + adv.items.join(' ');
    ok(txt.indexOf(kw) >= 0, s + ' 分 → ' + adv.title);
  });
  ok(window.readinessAdvice(null) === null, '无分数返回 null');

  console.log('--- 页面可打开/关闭 ---');
  // 测试环境无真实数据：直接验证 breakdown + advice（渲染依赖真实 metrics）
  const bd2 = window.readinessBreakdown({
    hrv:99, hrvBase:{mu:Math.log(60),sd:0.18}, rhr:49, rhrBase:53,
    sleepScore:{score:93}, stressNow:35, loadRatio:1.0,
    readiness:{ score:88, grade:{text:'良好',tone:'good'},
      parts:{ hrv:{score:90,weight:40,value:'99 ms'},
              rhr:{score:80,weight:25,value:'49 bpm（基线 53）'},
              sleep:{score:88,weight:25,value:'93 分 / 7h14m'},
              stress:{score:72,weight:10,value:'35 / 100'},
              load:{score:85,weight:10,value:'近期负荷 1.0× 平时'},
              weightsTotal:110 } }
  });
  ok(bd2.items.length === 5, '5 项全部展开（实际 ' + bd2.items.length + '）');
  ok(bd2.items.every(function(x){ return x.weightPct > 0; }), '每项有权重百分比');
  ok(bd2.items[0].name === '夜间 HRV', '顺序：HRV 在最前');
  ok(bd2.items.some(function(x){ return /压力/.test(x.name); }), '纳入压力');
  ok(bd2.items.some(function(x){ return /负荷/.test(x.name); }), '纳入近期负荷');
  ok(bd2.weightsTotal === 110, '总权重 110');

  window.openReadiness();
  const host = window.document.getElementById('readinessDetail');
  const html = host ? host.innerHTML : '';
  ok(/怎么算出来的/.test(html), '含计算过程');
  ok(/加权平均/.test(html), '说明加权平均');
  ok(/权重/.test(html), '显示权重');
  ok(/不是华为官方指标/.test(html), '注明自研算法');
  ok(/相对你自己的基线/.test(html), '说明用个人基线');

  window.closeReadiness();
  ok(host.className.indexOf('hidden') >= 0, '可关闭返回');
  ok(!/hidden/.test(window.document.getElementById('homeBody').className), '返回后首页可见');

  console.log('--- 入口 ---');
  ok(/onclick="openReadiness\(\)"/.test(src), '环和卡片都可点开');
  ok(/closeReadiness/.test((src.match(/window\.__onBack = function[\s\S]*?\n\};/)||[''])[0]),
     '返回键能关准备度详情');

  console.log('--- 算法审查：边界与合理性 ---');
  const scoreSrc = fs.readFileSync(path.join(W,'score.js'),'utf8');
  const appSrc = fs.readFileSync(path.join(W,'app.js'),'utf8');

  // HRV 基线：旧版 10 天门槛导致「有数据却显示无数据」
  ok(/if \(v.length < 3\) return null/.test(scoreSrc), 'HRV 基线门槛降到 3 天');
  ok(/partial: v.length < 10/.test(scoreSrc), '标记部分基线');

  // 静息心率：旧版「高 1bpm 也扣 5 分」过激
  ok(/d <= 3\) \{ rhrScore = 80/.test(scoreSrc), '静息心率 ±3bpm 免罚');
  ok(/d <= 7\).*rhrScore = 80 - \(d - 3\) \* 5/s.test(scoreSrc) ||
     /rhrScore = 80 - \(d - 3\) \* 5/.test(scoreSrc), '4-7bpm 平滑扣分');

  // 加权模型
  ok(/acc \+= hrvScore \* W_HRV/.test(scoreSrc.replace(/\s+/g,' ')) ||
     /acc \+= hrvScore \* W_HRV/.test(scoreSrc), 'HRV 加权累加');
  ok(/var score = acc \/ totalW/.test(scoreSrc), '按实际参与权重归一化');
  ok(!/score = 72/.test(scoreSrc), '缺 HRV 不再硬给 72 分');

  // 压力 / 负荷
  ok(/W_STRESS/.test(scoreSrc), '纳入压力');
  ok(/W_LOAD/.test(scoreSrc), '纳入训练负荷');

  // loadRatio 边界（新用户不被误判过量）
  ok(/Math.max\(3, Math.min\(21/.test(appSrc), '负荷比分母按实际跨度，不硬除 21');
  ok(/避免刚练一次就比值爆表/.test(appSrc), '注释说明边界');

  // 身体电量：旧版每天必掉到 0
  ok(/awakeH \* 4\.5/.test(scoreSrc), '身体电量消耗速率 4.5/小时');
  ok(/function batteryGrade/.test(scoreSrc), '电量等级函数存在');

  // E 配速：用丹尼尔斯拟合，非常数偏移
  const planSrc = fs.readFileSync(path.join(W,'plan.js'),'utf8');
  ok(/-47\.8 \+ mPace \* 0\.5434/.test(planSrc), 'E 配速用丹尼尔斯最小二乘拟合');
  ok(/clamp2\(.*60, 140\)/.test(planSrc), 'E 配速差值有上下限');
  ok(!/iPaace/.test(planSrc), '修正变量名拼写 iPaace→iPace');

  console.log('--- 睡眠评分口径统一 ---');
  const appSrc2 = fs.readFileSync(path.join(W,'app.js'),'utf8');
  ok(/function sleepScoreOf/.test(appSrc2), '有统一的取分函数');
  ok(/sleep: \(hw != null\) \? hw : own/.test(appSrc2) || /score: \(hw != null\) \? hw : own/.test(appSrc2),
     '优先华为分，缺失才用自研');
  ok(/var sScore = sleepScoreOf\(m\)/.test(appSrc2), '总览用统一口径');
  ok(/ringSvg\(\{value:sleepScoreOf\(m\)\.score/.test(appSrc2), '睡眠页用统一口径');
  ok(/（华为）/.test(appSrc2) && /（自研）/.test(appSrc2), '标明分数来源');
  // 关键：不应再有两处不同取值
  // 只数「赋值/显示」用法，不数函数内部
  const lines = appSrc2.split('\n');
  const hwLines = lines.map((l,i)=>({l,i})).filter(x=>/m\.hwSleep/.test(x.l));
  ok(hwLines.length === 1, '华为分只在 sleepScoreOf 内读一次（' + hwLines.length + ' 处）');
  ok(hwLines.length && /var hw =/.test(hwLines[0].l), '读取处确实在取分函数里');

  console.log('--- 准备度：相对基线设计 ---');
  const S = window.HScore;
  const baseHigh = S.hrvBaseline([112,105,98,120,110,95,108]);
  const rHigh = S.readiness({hrv:112, hrvBase:baseHigh, rhr:50, rhrBase:53, sleepScore:82, sleepMin:357});
  const baseLow = S.hrvBaseline([60,58,62,55,61,59,63]);
  const rLow = S.readiness({hrv:112, hrvBase:baseLow, rhr:50, rhrBase:53, sleepScore:82, sleepMin:357});
  ok(rHigh.score < rLow.score,
     'HRV 相对自己的高基线 → 分数更保守（' + rHigh.score + ' < ' + rLow.score + '）');
  ok(rLow.score >= 85, '若基线是普通人水平 → 高分（' + rLow.score + '）');
  ok(rHigh.score >= 75 && rHigh.score <= 90, '高基线用户仍在合理区间（' + rHigh.score + '）');
  ok(rHigh.parts.hrv.weight === 40, 'HRV 权重 40');
  ok(rHigh.parts.rhr.score === 96, '静息心率低于基线 3bpm → 96 分');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
