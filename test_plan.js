/* 通用训练计划生成器测试：任意目标都要能算，不能只认"半马破2" */
const P = require('./assets/www/plan.js');
let fails=0;
const ok=(c,m)=>{ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; };

console.log('--- 目标解析（各种说法）---');
const cases = [
  ['我想半马破2', 21.0975, 7200, "5'41\""],
  ['全马破3小时怎么练', 42.195, 10800, "4'16\""],
  ['全马sub3', 42.195, 10800, "4'16\""],
  ['10km跑进50分', 10, 3000, "5'00\""],
  ['5公里进25分', 5, 1500, "5'00\""],
  ['半马进110分钟', 21.0975, 6600, "5'13\""],
  ['1小时50分跑完半马', 21.0975, 6600, "5'13\""],
  ['马拉松3:30完赛', 42.195, 12600, "4'59\""],
];
cases.forEach(([q,km,sec,pace])=>{
  const g = P.parseGoal(q);
  ok(g && Math.abs(g.distanceKm-km)<0.01 && g.targetSec===sec,
     `"${q}" → ${g?g.distanceName+' '+g.targetText:'未识别'}`);
  if(g) ok(g.goalPaceText===pace, `  目标配速 ${g.goalPaceText}（应为 ${pace}）`);
});

console.log('--- 非目标问题不该误判 ---');
['我睡得怎么样','今天适合跑步吗','静息心率高吗'].forEach(q=>{
  ok(P.parseGoal(q)===null, `"${q}" 不识别为目标`);
});

console.log('--- 五档配速合理性 ---');
const g1 = P.parseGoal('全马破3小时');
const p1 = P.trainingPaces(g1);
console.log('  全马破3:', Object.keys(p1).map(k=>k+' '+p1[k].text).join(' '));
ok(p1.R.sec < p1.I.sec && p1.I.sec < p1.T.sec && p1.T.sec < p1.M.sec && p1.M.sec < p1.E.sec,
   '配速快慢顺序 R<I<T<M<E 正确');
ok(p1.M.text === g1.goalPaceText, 'M 配速 = 目标比赛配速');

console.log('--- Riegel 跨距离换算 ---');
const half2h = P.riegel(21.0975, 7200, 42.195);
ok(half2h > 14400 && half2h < 16200, `半马 2:00 → 全马约 ${P.dur(half2h)}（应在 4:00-4:30）`);
const five20 = P.riegel(5, 1200, 42.195);
ok(five20 > 11000 && five20 < 12500, `5km 20:00 → 全马约 ${P.dur(five20)}（Riegel 给 3:05-3:25）`);

console.log('--- 课表结构 ---');
const plan = P.buildPlan(g1, { weeklyKm: 40, weeks: 12 });
ok(plan.weeks===12, '周期 12 周');
ok(plan.weekly.length===12, '逐周跑量 12 条');
ok(plan.peakKm > plan.startKm, `峰值 ${plan.peakKm}km > 起始 ${plan.startKm}km`);
ok(plan.phases.length===4, '四阶段');
ok(plan.phases.map(p=>p.weeks).reduce((a,b)=>a+b,0)===12, '阶段周数合计 12');
ok(plan.template.length===7, '周课表 7 天');
ok(plan.template.filter(t=>/休息/.test(t.workout)).length>=2, '每周至少 2 天休息');
ok(/目标配速|M 配速/.test(plan.raceDay.plan), '比赛日有配速策略');
const txt = P.planToText(plan);
ok(/五档训练配速/.test(txt) && /E /.test(txt), '导出文本含配速表');
ok(txt.indexOf('undefined')<0 && txt.indexOf('NaN')<0, '文本无 undefined/NaN');

console.log('--- 不同目标生成不同方案 ---');
const a = P.buildPlan(P.parseGoal('半马破2'), {weeklyKm:30});
const b = P.buildPlan(P.parseGoal('全马破3'), {weeklyKm:30});
ok(a.paces.M.text !== b.paces.M.text, `半马破2 M=${a.paces.M.text} ≠ 全马破3 M=${b.paces.M.text}`);
ok(b.peakKm > a.peakKm, `全马峰值 ${b.peakKm}km > 半马 ${a.peakKm}km`);

console.log(fails?`\n✗ ${fails} 项失败`:'\n✓ 全部通过');
process.exit(fails?1:0);
