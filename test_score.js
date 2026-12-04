const S = require('./assets/www/score.js');
function ok(c,m){ console.log((c?'ok: ':'FAIL: ')+m); if(!c) process.exitCode=1; }
function gt(v,a,m){ ok(v!=null && v>=a, m+' ('+v+' >= '+a+')'); }

// ===== 睡眠评分 =====
let good = S.sleepScore({totalMin:450, eff:92, deepMin:100, lightMin:240, remMin:110,
  awakeMin:25, wakeupCount:1, latencyMin:15});
console.log('好睡眠 ->', JSON.stringify(good.parts), 'score=', good.score, good.grade.text);
gt(good.score, 80, '好睡眠 >= 80');
ok(good.score<=100, '好睡眠 <= 100 ('+good.score+')');
let bad = S.sleepScore({totalMin:270, eff:70, deepMin:40, lightMin:180, remMin:40,
  awakeMin:50, wakeupCount:6, latencyMin:45});
console.log('差睡眠 ->', JSON.stringify(bad.parts), 'score=', bad.score, bad.grade.text);
ok(bad.score<70, '差睡眠 < 70 ('+bad.score+')');
ok(bad.score>=0, '不为负');
ok(good.score>bad.score, '好睡眠分更高');
ok(S.sleepScore(null).score===null, '空数据为 null');
ok(S.sleepScore({totalMin:450}).score>50, '缺效率仍出分');

// ===== HRV 基线 =====
let vals=[45,47,46,50,44,48,49,51,46,45,47,48,44,50];
let b=S.hrvBaseline(vals); ok(b&&b.n>=10&&b.sd>0,'HRV 基线');
ok(S.hrvBaseline([1,2])===null,'样本 <3 为 null');
// 3 条起给「部分基线」，sd 取下限 0.15 防爆
let pb=S.hrvBaseline([45,47,46]);
ok(pb && pb.partial===true, '3 条给部分基线');
ok(pb && pb.sd>=0.15, '少样本 sd 取下限 0.15');
let fb=S.hrvBaseline(vals);
ok(fb && !fb.partial, '10 条以上为完整基线');
ok(fb && fb.sd>=0.06, '完整基线 sd 下限 0.06');

// ===== 准备度 =====
let rd=S.readiness({hrv:50,hrvBase:b,rhr:58,rhrBase:60,sleepScore:85});
gt(rd.score, 75, '准备度-好 >= 75');
let rd2=S.readiness({hrv:30,hrvBase:b,rhr:68,rhrBase:60,sleepScore:55});
ok(rd2.score<65, '准备度-差 < 65 ('+rd2.score+')');
ok(rd.score>rd2.score, '准备度好>差');
ok(rd2.score>=0 && rd2.score<=100, '准备度范围');

// ===== 身体电量：刚睡醒应接近满格（本次修复）=====
console.log('--- 身体电量 ---');
// 睡 7.5h、睡眠分 93、刚起床 0.5h、HRV 与基线持平
let wake = S.bodyBattery({sleepHours:7.5, sleepScore:93, hrvRatio:1.0, awakeHours:0.5, prev:50});
console.log('刚睡醒 ->', JSON.stringify(wake));
gt(wake.value, 70, '刚睡醒电量 >= 70');
ok(wake.grade.text==='充足' || wake.grade.text==='一般', '刚睡醒等级不为「偏低」→ ' + wake.grade.text);

// 睡醒 6 小时后
let noon = S.bodyBattery({sleepHours:7.5, sleepScore:93, hrvRatio:1.0, awakeHours:6, prev:50});
console.log('醒后6小时 ->', JSON.stringify(noon));
ok(noon.value < wake.value, '电量随时间下降 ('+wake.value+' -> '+noon.value+')');
ok(noon.value > 40, '醒后6小时仍 > 40 ('+noon.value+')');
ok(noon.value <= 75, '醒后6小时已明显消耗 ('+noon.value+')');

// 睡醒 16 小时后
let night = S.bodyBattery({sleepHours:7.5, sleepScore:93, hrvRatio:1.0, awakeHours:16, prev:50});
console.log('醒后16小时 ->', JSON.stringify(night));
ok(night.value < noon.value, '16h 后更低 ('+noon.value+' -> '+night.value+')');
ok(night.value>=0 && night.value<=100, '电量范围');
ok(night.value < 30, '睡前应该低了 ('+night.value+')');

// 睡眠差
let badSleep = S.bodyBattery({sleepHours:4.5, sleepScore:51, hrvRatio:0.85, awakeHours:2, prev:50});
console.log('差睡眠醒2小时 ->', JSON.stringify(badSleep));
ok(badSleep.value < wake.value, '差睡眠电量更低 ('+badSleep.value+' vs '+wake.value+')');
ok(badSleep.value < 85, '差睡眠醒2小时不到85 ('+badSleep.value+')');
// 差睡眠 vs 好睡眠同刻对比：充电明显更少
let sameTime = S.bodyBattery({sleepHours:7.5, sleepScore:90, hrvRatio:1.0, awakeHours:2, prev:50});
ok(sameTime.value - badSleep.value > 8, '好睡眠比差睡眠多存 >8 分 ('+sameTime.value+' vs '+badSleep.value+')');

// 极端：干 16 小时重活
let busy = S.bodyBattery({sleepHours:7.5, sleepScore:93, hrvRatio:1.0, awakeHours:16, activeMin:120, prev:50});
ok(busy.value>=0 && busy.value<=100, '高消耗也不越界 ('+busy.value+')');
ok(busy.value < night.value, '高活动更耗电');
ok(S.bodyBattery(null).value===null, '空数据为 null');

// 分级口径
ok(S.bodyBattery({sleepHours:7.5,sleepScore:93,awakeHours:0,prev:50}).grade.text==='充足', '满格=充足');
// 16h 后应落在「中等」档（40-69），而不是被睡眠分阈值判成「不足」
const endOfDay = S.bodyBattery({sleepHours:7.5,sleepScore:93,awakeHours:16,prev:50});
ok(endOfDay.value>=0 && endOfDay.value<35, '16h末段电量偏低 ('+endOfDay.value+')');
ok(endOfDay.grade.tone==='warn' || endOfDay.grade.tone==='bad', '16h末段等级偏低 ('+endOfDay.grade.text+')');
// 关键回归：刚睡醒绝不能判「偏低」（上一版 46/不足 的事故）
const justWoke = S.bodyBattery({sleepHours:7.5, sleepScore:93, hrvRatio:1.0, awakeHours:1, prev:50});
ok(justWoke.grade.text!=='偏低' && justWoke.value>=60, '刚睡醒不为偏低 ('+justWoke.value+')');

// ===== 心率趋势 =====
ok(S.rhrTrend(66,60).tone==='warn', '高6 = warn');
ok(S.rhrTrend(72,60).tone==='bad', '高12 = bad');
ok(S.rhrTrend(60,60).tone==='', '持平');
ok(S.rhrTrend(null,60).delta===null, '空数据 delta=null');

// ===== 睡眠评分新算法（2024 重写）=====
console.log('--- 睡眠评分合理性 ---');
let perfect=S.sleepScore({totalMin:480,eff:95,deepMin:86,lightMin:288,remMin:106,wakeupCount:0});
ok(perfect.score>=95, '完美睡眠能到 95+ ('+perfect.score+')');
ok(perfect.grade.text==='优秀', '完美睡眠=优秀');

let real=S.sleepScore({totalMin:357,eff:91,deepMin:81,lightMin:198,remMin:78,wakeupCount:2});
ok(real.score>=80 && real.score<=92, '你的真实数据在 80-92 ('+real.score+')');

let over=S.sleepScore({totalMin:660,eff:95,deepMin:120,lightMin:395,remMin:145,wakeupCount:0});
ok(over.score<perfect.score, '睡过头比完美睡眠低 ('+over.score+' vs '+perfect.score+')');
ok(over.score>=78, '但睡过头不应重罚 ('+over.score+')');

let lack=S.sleepScore({totalMin:180,eff:90,deepMin:32,lightMin:108,remMin:40,wakeupCount:1});
ok(lack.score<60, '严重不足应低于 60 ('+lack.score+')');
ok(lack.score < over.score, '睡眠不足比睡过头更严重 ('+lack.score+' < '+over.score+')');

let deepLow=S.sleepScore({totalMin:480,eff:95,deepMin:19,lightMin:340,remMin:121,wakeupCount:2});
ok(deepLow.score<85, '深睡不足触发短板封顶 ('+deepLow.score+' < 85)');
ok(deepLow.score < perfect.score-10, '明显低于完美睡眠');

let remZero=S.sleepScore({totalMin:480,eff:95,deepMin:86,lightMin:394,remMin:0,wakeupCount:1});
ok(remZero.score<70, 'REM 完全缺失应低于 70 ('+remZero.score+')');

let wake8=S.sleepScore({totalMin:480,eff:95,deepMin:86,lightMin:288,remMin:106,wakeupCount:8});
ok(wake8.score<80, '夜醒 8 次应低于 80 ('+wake8.score+')');

// HRV 缺数据不再白送
let noHrv=S.sleepScore({totalMin:480,eff:95,deepMin:86,lightMin:288,remMin:106,wakeupCount:0});
ok(noHrv.parts.hrv===undefined, '无 HRV 时该分项不参与');
ok(noHrv.parts.weightsTotal===80, '总权重 80（时长40+质量40）');
let withHrv=S.sleepScore({totalMin:480,eff:95,deepMin:86,lightMin:288,remMin:106,wakeupCount:0,
  hrv:60,hrvMu:Math.log(60),hrvSd:0.18});
ok(withHrv.parts.weightsTotal===100, '有 HRV 时总权重 100');

// 分项结构
ok(perfect.parts.duration.score===100, '时长分项是对象且有 score');
ok(perfect.parts.quality.score>90, '质量分项有 score');
ok(typeof perfect.parts.duration.value==='string', '时长 value 是字符串（如 8h00m）');
