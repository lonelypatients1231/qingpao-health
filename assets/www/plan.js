/* Tricy 运动健康 · 通用训练计划生成器
 *
 * 为什么需要它：知识库不能把"半马破2"这种具体目标写死 —— 用户可能问
 * "全马破3""10km 进50分""5km 跑进25分"。所以这里用**公开公式现场算**：
 *   1) Riegel 公式换算等效成绩：T2 = T1 × (D2/D1)^1.06（Peter Riegel, 1981）
 *   2) Daniels 配速体系：由目标成绩推 E/M/T/I/R 五档配速
 *   3) 依据当前周跑量（从最近活动估算）给出周跑量递增与周期划分
 *
 * 输出是结构化的，交给 AI 复述/调整，AI 不需要自己算错配速。
 */
(function (root) {
  // 标准比赛距离（km）
  var DIST = {
    '5k': 5, '5公里': 5, '5km': 5,
    '10k': 10, '10公里': 10, '10km': 10,
    'half': 21.0975, '半马': 21.0975, '半程马拉松': 21.0975,
    'full': 42.195, '全马': 42.195, '马拉松': 42.195
  };

  var DIST_NAME = { 5: '5 公里', 10: '10 公里', 21.0975: '半程马拉松', 42.195: '全程马拉松' };

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function clamp2(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  /** 秒/公里 → m'ss" */
  function pace(sec) {
    if (!isFinite(sec) || sec <= 0) return '—';
    var m = Math.floor(sec / 60), s = Math.round(sec % 60);
    if (s === 60) { m++; s = 0; }
    return m + "'" + pad2(s) + '"';
  }
  /** 秒 → h:mm:ss 或 m:ss */
  function dur(sec) {
    if (!isFinite(sec) || sec <= 0) return '—';
    var n = Math.round(sec);
    var h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
    return h > 0 ? (h + ':' + pad2(m) + ':' + pad2(s)) : (m + ':' + pad2(s));
  }

  /** "1小时50分"/"110分钟"/"1:50:00"/"破2"/"2小时内" → 秒 */
  function parseDuration(text) {
    var t = String(text || '').trim().toLowerCase();
    if (!t) return null;

    // 1) 时钟写法：1:50 或 1:50:00
    var mClock = t.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (mClock) {
      var a = parseInt(mClock[1], 10), b = parseInt(mClock[2], 10);
      if (mClock[3] != null) return a * 3600 + b * 60 + parseInt(mClock[3], 10);
      return a * 3600 + b * 60;
    }
    // 2) X 小时 Y 分（"3小时" / "1小时50分" / "破3小时"）
    var mHourMin = t.match(/(\d+(?:\.\d+)?)\s*(?:小时|钟头|h)(?:\s*(\d+(?:\.\d+)?)\s*(?:分钟|分|m)?)?/);
    if (mHourMin) {
      var hh = parseFloat(mHourMin[1]);
      var mi = mHourMin[2] ? parseFloat(mHourMin[2]) : 0;
      return Math.round(hh * 3600 + mi * 60);
    }
    // 3) 纯分钟（"50分" / "110分钟" / "进50分"）—— 必须在裸数字之前判
    var mMin = t.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分|min)/);
    if (mMin) {
      var mv = parseFloat(mMin[1]);
      if (mv > 0) return Math.round(mv * 60);
    }
    // 4) 裸数字（"破3" / "sub 2" / "进50"）
    var mSub = t.match(/(?:破|sub|sub-|小于|少于|进|内)\s*(\d+(?:\.\d+)?)/);
    if (mSub) {
      var n = parseFloat(mSub[1]);
      return Math.round(n * (n <= 6 ? 3600 : 60));
    }
    return null;
  }

  /** 从问题里识别目标距离 + 目标成绩 */
  function parseGoal(text) {
    var q = String(text || '');
    if (!q) return null;

    var distKm = null, label = '';
    var keys = Object.keys(DIST).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < keys.length; i++) {
      if (q.indexOf(keys[i]) >= 0) { distKm = DIST[keys[i]]; label = keys[i]; break; }
    }
    if (distKm == null) return null;

    var target = parseDuration(q);
    if (!target) return null;

    var goalPace = target / distKm;
    // 合理性校验：配速 2:10 ~ 15:00 /km 之外视为误识别
    if (goalPace < 130 || goalPace > 900) return null;

    return {
      distanceKm: distKm,
      distanceName: DIST_NAME[distKm] || (distKm + ' 公里'),
      targetSec: target,
      targetText: dur(target),
      goalPace: goalPace,
      goalPaceText: pace(goalPace)
    };
  }

  /** Riegel：已知成绩 → 目标距离的等效成绩 */
  function riegel(fromKm, fromSec, toKm, exp) {
    var e = exp || 1.06;
    return fromSec * Math.pow(toKm / fromKm, e);
  }

  /**
   * 由目标成绩推五档训练配速。
   * 做法：先用 Riegel 把目标换算成「马拉松等效成绩」得到 M 配速，
   * 再按 Daniels 的强度关系推 T/I/R（阈≈M 快 3-4%、I≈5km 跑速、R≈1mile 跑速），E = M + 75~90s。
   */
  function trainingPaces(goal) {
    // 马拉松等效成绩（用于 M 配速）
    var marSec = (goal.distanceKm === 42.195)
      ? goal.targetSec
      : riegel(goal.distanceKm, goal.targetSec, 42.195);
    var mPace = marSec / 42.195;

    // 5km 等效成绩 → I 配速；1mile(1.609km) 等效 → R 配速
    // I 配速 = 5km 比赛配速（用丹尼尔斯 VDOT 口径）
    var fiveKSec = (goal.distanceKm === 5)
      ? goal.targetSec
      : riegel(goal.distanceKm, goal.targetSec, 5);
    var iPace = fiveKSec / 5;

    // R 配速 = 1 英里比赛配速
    var mileSec = riegel(goal.distanceKm, goal.targetSec, 1.60934);
    var rPace = mileSec / 1.60934;

    // T 配速（乳酸阈）：约等于「能维持 1 小时的配速」，
    // 用半马配速近似，比马配快约 3.5%~4%
    var tPace = mPace * 0.962;

    // E 配速（轻松跑）：丹尼尔斯的实际差值是随能力变化的——
    //   VDOT60（马配3:22）→ E 4:26，差 +64s
    //   VDOT50（马配3:53）→ E 5:06，差 +73s
    //   VDOT40（马配4:29）→ E 6:13，差 +104s
    //   VDOT30（马配5:12）→ E 7:12，差 +120s
    // 即能力越强差值越小。用分段线性拟合：马配 200s→+60s，540s→+120s
    // 用丹尼尔斯四组数据最小二乘拟合：eDelta = -47.8 + mPace × 0.5434
    // 拟合后误差 ±10 秒内，外推用 60~140 秒夹住，避免极端配速失控。
    var eDelta = clamp2(-47.8 + mPace * 0.5434, 60, 140);
    var ePace = mPace + eDelta;

    return {
      E: { sec: ePace, text: pace(ePace), desc: '轻松跑，能对话（心率 65-78% 最大心率）' },
      M: { sec: mPace, text: pace(mPace), desc: '目标比赛配速' },
      T: { sec: tPace, text: pace(tPace), desc: '乳酸阈/节奏跑，舒适地难受（约 1 小时极限）' },
      I: { sec: iPace, text: pace(iPace), desc: '间歇，接近 5km 比赛配速' },
      R: { sec: rPace, text: pace(rPace), desc: '重复跑，接近 1 英里配速' }
    };
  }

  /**
   * 生成周期化课表。
   * ctx: { weeklyKm (当前周跑量，可空), weeks (期望周数，默认 12), daysPerWeek }
   */
  function buildPlan(goal, ctx) {
    ctx = ctx || {};
    var paces = trainingPaces(goal);
    var weeks = Math.max(8, Math.min(24, ctx.weeks || 12));
    // 起始周跑量：有当前数据就用它，否则给一个保守起点
    var startKm = ctx.weeklyKm && ctx.weeklyKm > 5
      ? Math.round(ctx.weeklyKm * 10) / 10
      : Math.max(20, Math.round(goal.distanceKm * 1.6));
    // 峰值：5k/10k 目标 1.5~2 倍，半马 2~2.5 倍，全马 2~3 倍
    // 峰值增幅：短距离 1.5 倍、半马 1.8 倍、全马 2.2 倍，并设 120km 上限
    var peakFactor = goal.distanceKm <= 10 ? 1.5 : (goal.distanceKm <= 21.1 ? 1.8 : 2.2);
    var peakKm = Math.min(Math.round(startKm * peakFactor), goal.distanceKm * 2.6, 120);
    peakKm = Math.max(peakKm, startKm * 1.2);

    // 阶段划分（比例 30/35/25/10）
    var p1 = Math.round(weeks * 0.30), p2 = Math.round(weeks * 0.35),
        p3 = Math.round(weeks * 0.25);
    var p4 = Math.max(1, weeks - p1 - p2 - p3);

    var phases = [
      { name: '基础期', weeks: p1, focus: '建立有氧底子，E 跑为主，加入短 T 跑',
        longRun: '60% 目标长距离' },
      { name: '强化期', weeks: p2, focus: 'T 跑延长 + I 间歇，提升乳酸阈与 VO2max',
        longRun: '75% 目标长距离' },
      { name: '专项期', weeks: p3, focus: '长距离含 M 配速段，模拟比赛',
        longRun: '90-100% 目标长距离' },
      { name: '减量期', weeks: p4, focus: '跑量降 40-50%，保留短强度激活', longRun: '50% 并逐周递减' }
    ];

    // 周课表模板（按每周 5 练）
    var template = [
      { day: '周一', workout: '休息', detail: '完全休息或 20 分钟散步' },
      { day: '周二', workout: '质量课（T 或 I）', detail: 'T：20-30 分钟 @ ' + paces.T.text + '；或 I：4-6×800m @ ' + paces.I.text },
      { day: '周三', workout: 'E 轻松跑', detail: '40-60 分钟 @ ' + paces.E.text },
      { day: '周四', workout: '力量 + 短 E', detail: '核心/臀腿 20 分钟 + E 跑 30 分钟' },
      { day: '周五', workout: '休息', detail: '休息或交叉训练（游泳/骑车）' },
      { day: '周六', workout: '长距离 LSD', detail: '按阶段递增，全程 @ ' + paces.E.text },
      { day: '周日', workout: 'E 恢复跑', detail: '30-40 分钟 @ ' + paces.E.text + '，比周六慢'
      }
    ];

    // 周跑量曲线：线性趋近峰值，每 4 周一个减量周（降 25%）
    var weekly = [];
    for (var w = 1; w <= weeks; w++) {
      var ratio = (w <= weeks - p4)
        ? (startKm + (peakKm - startKm) * ((w - 1) / Math.max(1, weeks - p4 - 1)))
        : peakKm * (0.55 - 0.1 * (w - (weeks - p4)));
      if (w % 4 === 0 && w <= weeks - p4) ratio *= 0.75;   // 恢复周
      weekly.push(Math.max(8, Math.round(ratio)));
    }

    return {
      goal: goal,
      paces: paces,
      weeks: weeks,
      startKm: startKm,
      peakKm: peakKm,
      phases: phases,
      template: template,
      weekly: weekly,
      // 比赛日策略
      raceDay: {
        warmup: '赛前 90 分钟起床，简单进食（易消化碳水 60-100g）',
        plan: '前 5km 比目标配速慢 5-10 秒，中段稳住 ' + paces.M.text + '，最后 5km 视状态加速',
        fueling: '半马 1 支能量胶（45 分钟处）；全马每 40-45 分钟 1 支'
      }
    };
  }

  /** 把计划渲染成 AI 可读的文本（注入提示词用） */
  function planToText(plan) {
    if (!plan) return '';
    var p = plan.paces;
    var lines = [];
    lines.push('【已按公式为你算好的训练方案（Riegel + Daniels 体系，可直接采用）】');
    lines.push('目标：' + plan.goal.distanceName + ' ' + plan.goal.targetText +
      '（平均配速 ' + plan.goal.goalPaceText + '/km），周期 ' + plan.weeks + ' 周');
    lines.push('五档训练配速：E ' + p.E.text + '（' + p.E.desc + '）｜M ' + p.M.text +
      '｜T ' + p.T.text + '｜I ' + p.I.text + '｜R ' + p.R.text);
    lines.push('周跑量：起始 ' + plan.startKm + ' km → 峰值 ' + plan.peakKm + ' km，每 4 周一次恢复周（降 25%）');
    lines.push('阶段划分：');
    plan.phases.forEach(function (ph, i) {
      lines.push('  第 ' + (i === 0 ? 1 : '…') + ' 阶段 ' + ph.name + '（' + ph.weeks + ' 周）：' +
        ph.focus + '；长距离 ' + ph.longRun);
    });
    lines.push('周课表模板：');
    plan.template.forEach(function (t) {
      lines.push('  ' + t.day + '：' + t.workout + ' —— ' + t.detail);
    });
    lines.push('比赛日：' + plan.raceDay.plan + '；补给：' + plan.raceDay.fueling);
    lines.push('（这是按公式推算的骨架，请结合我的真实数据调整强度与跑量。）');
    return lines.join('\n');
  }

  root.HPlan = {
    parseGoal: parseGoal,
    trainingPaces: trainingPaces,
    buildPlan: buildPlan,
    planToText: planToText,
    riegel: riegel,
    pace: pace,
    dur: dur,
    parseDuration: parseDuration
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.HPlan;
})(typeof window !== 'undefined' ? window : this);
