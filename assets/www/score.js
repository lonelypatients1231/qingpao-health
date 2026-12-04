/* Tricy 运动健康 · 评分模块
 *
 * 算法来源（研究结论，落地为可解释的公式）：
 *   睡眠评分 —— OpenVitals 三支柱：时长 40 分 + 质量 40 分 + 夜间 HRV 20 分
 *   HRV 基线 —— ln(rmssd) 在 28 晚基线上的 z 分（Kiviniemi 2007；>=10 个有效夜）
 *   准备度   —— 100 + 50×z 截断到 [0,100]，RHR 高于基线每 2bpm 扣 5 分（WHOOP 口径近似）
 *   身体电量 —— Garmin Body Battery 的余额式：睡眠只充电，白天按活动与时间消耗
 *
 * 所有函数都是纯计算、无副作用；缺数据时返回 {score:null, reasons:[...]} 而不是硬编 0。
 */
(function (root, factory) {
  var S = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = S;
  root.HScore = S;
})(typeof window !== 'undefined' ? window : this, function () {

  var round = function (v, d) {
    var m = Math.pow(10, d || 0);
    return Math.round(v * m) / m;
  };
  var clamp = function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };
  var isNum = function (v) { return typeof v === 'number' && isFinite(v); };

  // ---------------- 睡眠评分 ----------------

  /**
   * 睡眠评分（0-100）。
   *
   * 修正旧版 4 个问题：
   *  1) 质量项永远拿不满 → 完美睡眠只有 89 分，天花板被压低。
   *     现在各项「达标即满分」，完美睡眠能到 95+。
   *  2) 睡过头（11h）比睡不足（3h）扣得还多，逻辑颠倒。
   *     现在不足比过量更严重：不足线性到 0，过量温和扣。
   *  3) HRV 无数据时白送 12/20 分。
   *     现在按已参与项归一化（和准备度一致），没数据就不算这一项。
   *  4) REM 缺失仍能拿 84 分，偏高。
   *     现在结构缺失会触发更强的扣分。
   *
   * 权重：时长 40 / 质量 40 / HRV 20，缺项时归一化。
   */
  function sleepScore(rec) {
    if (!rec) return { score: null, reasons: ['没有睡眠数据'] };
    var reasons = [];
    var acc = 0, totalW = 0;
    var parts = {};

    // ---------- ① 时长（权重 40）----------
    var W_DUR = 40, durS = null;
    if (isNum(rec.totalMin) && rec.totalMin > 0) {
      var h = rec.totalMin / 60;
      if (h >= 7 && h <= 9) {
        durS = 100;                                  // 理想区间
      } else if (h < 7) {
        // 不足：7h→100，6h→80，5h→58，4h→35，3h→20，<=2h→0
        durS = clamp(100 - Math.pow(7 - h, 1.35) * 20, 0, 100);
        if (h < 6) reasons.push('只睡了 ' + round(h, 1) + ' 小时，明显不足');
        else if (h < 6.8) reasons.push('睡了 ' + round(h, 1) + ' 小时，偏短');
      } else {
        // 过量：9h→100，10h→88，11h→74，12h→60（第 9 小时后每小时明显递减）
        durS = clamp(100 - Math.pow(h - 9, 1.4) * 12, 35, 100);
      }
      parts.duration = { score: round(durS, 1), weight: W_DUR, value: fmtH(h) };
      acc += durS * W_DUR; totalW += W_DUR;
    } else {
      reasons.push('缺总时长');
    }

    // ---------- ② 质量（权重 40）----------
    var W_QUAL = 40;
    var qAcc = 0, qWeight = 0;

    if (isNum(rec.eff)) {
      // 效率：85% 起算，95% 满分。低于 85 明显扣
      // 效率：95%+ 满分；85-95 线性 70→100；60-85 线性 25→70；<60 归 0
      var eS = rec.eff >= 95 ? 100
        : (rec.eff >= 85 ? 70 + (rec.eff - 85) / 10 * 30
        : clamp(25 + (rec.eff - 60) / 25 * 45, 0, 100));
      qAcc += eS * 16; qWeight += 16;
      parts.eff = { score: Math.round(eS), weight: 16, value: round(rec.eff, 1) + '%' };
      if (rec.eff < 85) reasons.push('睡眠效率 ' + round(rec.eff, 1) + '%（建议 ≥85%）');
    }

    var stageTotal = (rec.deepMin || 0) + (rec.lightMin || 0) + (rec.remMin || 0);

    if (stageTotal > 0 && isNum(rec.deepMin)) {
      var dp = rec.deepMin / stageTotal * 100;
      // 深睡：13-23% 满分（生理正常区间），偏离 1% 扣 6 分
      // 深睡：13-23% 满分；偏离 1% 扣 4 分，最低 10（不是 0，因为深睡仍存在）
      var dS = (dp >= 13 && dp <= 23) ? 100 : clamp(100 - Math.abs(dp - 18) * 4, 10, 100);
      qAcc += dS * 10; qWeight += 10;
      parts.deep = { score: Math.round(dS), weight: 10, value: round(dp, 1) + '%' };
      if (dp < 13) reasons.push('深睡占比 ' + round(dp, 1) + '%（建议 13-23%）');
      else if (dp > 23) reasons.push('深睡占比偏高 ' + round(dp, 1) + '%');
    }

    if (stageTotal > 0 && isNum(rec.remMin)) {
      var rp = rec.remMin / stageTotal * 100;
      // REM：20-25% 满分；0% 属于结构异常，额外扣
      // REM：20-25% 满分；偏离 1% 扣 4 分
      var rS = (rp >= 20 && rp <= 25) ? 100 : clamp(100 - Math.abs(rp - 22.5) * 4, 10, 100);
      if (rp < 1) rS = 15;                            // 完全没有 REM = 结构异常，但仍给底分
      qAcc += rS * 8; qWeight += 8;
      parts.rem = { score: Math.round(rS), weight: 8, value: round(rp, 1) + '%' };
      if (rp < 15) reasons.push('REM 占比 ' + round(rp, 1) + '%（建议 20-25%）');
    }

    if (isNum(rec.wakeupCount)) {
      // 夜醒：0-1 次满分；2 次 88；3 次 76；4 次 64；以此类推，最低 20
      var w = rec.wakeupCount <= 1 ? 100 : clamp(100 - (rec.wakeupCount - 1) * 9, 20, 100);
      qAcc += w * 6; qWeight += 6;
      parts.wake = { score: Math.round(w), weight: 6, value: rec.wakeupCount + ' 次' };
      if (rec.wakeupCount > 3) reasons.push('夜里醒了 ' + rec.wakeupCount + ' 次');
    }

    if (qWeight > 0) {
      var qualS = qAcc / qWeight;
      parts.quality = { score: round(qualS, 1), weight: W_QUAL };
      acc += qualS * W_QUAL; totalW += W_QUAL;
    }

    if (isNum(rec.latencyMin) && rec.latencyMin > 30) {
      reasons.push('入睡用了 ' + round(rec.latencyMin, 0) + ' 分钟');
    }

    // ---------- ③ HRV（权重 20）----------
    var W_HRV = 20;
    if (isNum(rec.hrv) && isNum(rec.hrvMu) && isNum(rec.hrvSd) && rec.hrvSd > 0) {
      var z = (Math.log(rec.hrv) - rec.hrvMu) / rec.hrvSd;
      z = clamp(z, -2.5, 2.5);
      // z=0 → 75 分（和自己持平算正常），+1σ → 90，-1σ → 60
      var hS = clamp(75 + z * 15, 0, 100);
      parts.hrv = { score: Math.round(hS), weight: W_HRV, value: Math.round(rec.hrv) + ' ms' };
      acc += hS * W_HRV; totalW += W_HRV;
      if (z < -1) reasons.push('夜间 HRV 低于个人基线（z=' + round(z, 2) + '）');
    }
    // 没有 HRV → 不计入，权重归一化给时长/质量（不再是白送 12 分）

    if (totalW <= 0) return { score: null, reasons: ['数据不完整'] };

    var raw = acc / totalW;

    // ---- 短板惩罚 ----
    // 加权平均的缺陷：「好项会拉平坏项」。
    // 例如效率 95% + 深睡 18% + REM 22% 都满分，但夜里醒 8 次，
    // 平均后仍有 93 分 —— 明显不合理。
    // 生理上，任何一项严重异常都会显著降低睡眠恢复质量，
    // 因此对「单项过低」额外封顶总分。
    var cap = 100;
    function shortBoard(sc) {
      if (sc == null) return;
      // 分档更细，避免不同严重程度被压到同一个分数
      if (sc < 10) cap = Math.min(cap, 42);
      else if (sc < 20) cap = Math.min(cap, 52);
      else if (sc < 30) cap = Math.min(cap, 62);
      else if (sc < 40) cap = Math.min(cap, 70);
      else if (sc < 50) cap = Math.min(cap, 78);
      else if (sc < 60) cap = Math.min(cap, 85);
    }
    shortBoard(durS);                                   // 时长严重异常
    if (parts.eff) shortBoard(parts.eff.score);
    if (parts.deep) shortBoard(parts.deep.score);
    if (parts.rem) shortBoard(parts.rem.score);
    if (parts.wake) shortBoard(parts.wake.score);
    if (parts.hrv) shortBoard(parts.hrv.score);

    var score = clamp(Math.round(Math.min(raw, cap)), 0, 100);
    if (cap < raw) reasons.push('有单项明显异常，总分已封顶 ' + cap + ' 分');
    parts.weightsTotal = totalW;
    parts.rawBeforeCap = Math.round(raw);
    return {
      score: score,
      parts: parts,
      grade: gradeOf(score),
      reasons: reasons
    };
  }

  /** 小时显示：7.2h / 7h12m */
  function fmtH(h) {
    var hh = Math.floor(h), mm = Math.round((h - hh) * 60);
    if (mm === 60) { hh++; mm = 0; }
    return hh + 'h' + (mm ? String(mm).padStart(2,'0') + 'm' : '');
  }

  function gradeOf(s) {
    if (s == null) return { text: '—', tone: '' };
    if (s >= 90) return { text: '优秀', tone: 'good' };
    if (s >= 80) return { text: '良好', tone: 'good' };
    if (s >= 70) return { text: '中等', tone: 'warn' };
    if (s >= 60) return { text: '偏弱', tone: 'warn' };
    return { text: '不足', tone: 'bad' };
  }

  // ---------------- HRV 基线 ----------------

  /**
   * HRV 基线。
   * 旧逻辑要求 ≥10 天才给基线，结果「只有 7 天数据」时直接判无数据，
   * 明明有 HRV 却丢掉这条最有价值的信号 —— 已改为分层处理：
   *   ≥10 天：完整基线（用自身标准差）
   *   ≥3 天：可用基线，但标准差取下限 0.15（避免少样本方差过小导致 z 爆掉）
   *   <3 天：不给基线（退回绝对值口径）
   */
  function hrvBaseline(values) {
    var v = (values || []).filter(isNum).filter(function (x) { return x > 0; });
    if (v.length < 3) return null;
    var ln = v.map(function (x) { return Math.log(x); });
    var mu = ln.reduce(function (a, b) { return a + b; }, 0) / ln.length;
    var varr = ln.reduce(function (a, b) { return a + (b - mu) * (b - mu); }, 0) / ln.length;
    var sd = Math.sqrt(varr);
    // 少样本时方差不可靠，给一个下限（ln 空间的 0.15 ≈ 约 16% 波动）
    var minSd = v.length >= 10 ? 0.06 : 0.15;
    if (!(sd > minSd)) sd = minSd;
    return { mu: mu, sd: sd, n: v.length, median: median(v), partial: v.length < 10 };
  }

  function median(a) {
    var s = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // ---------------- 准备度 ----------------

  /**
   * 身体准备度（0-100）。
   *
   * 设计原则（修正旧版问题）：
   *  1) 每一项独立给分再按权重加权，而不是在 82 分上加减——
   *     旧版基准 82 + 加分容易顶到上限，高分区间被压扁。
   *  2) 静息心率惩罚要平滑：旧版「每 2bpm 扣 5 分、高 1bpm 也扣 5 分」过于激进，
   *     医学上 ±3bpm 属正常波动，应免罚。
   *  3) 缺某一项时按剩余权重归一化，而不是一刀切给 72 分。
   *  4) 纳入压力与近期训练负荷（我们已有这些数据）。
   *
   * 输入：hrv, hrvBase, rhr, rhrBase, sleepScore, sleepMin, stress, loadRatio
   * 输出：{ score, grade, reasons, parts }
   */
  function readiness(input) {
    if (!input) return { score: null, reasons: [], parts: null };
    var reasons = [];
    var parts = {};      // 各项得分（0-100）与权重
    var totalW = 0, acc = 0;

    // ---- ① HRV（权重 40）----
    var W_HRV = 40;
    if (isNum(input.hrv) && input.hrv > 0) {
      var hrvScore;
      if (input.hrvBase && input.hrvBase.sd > 0) {
        var z = (Math.log(input.hrv) - input.hrvBase.mu) / input.hrvBase.sd;
        z = Math.max(-2.5, Math.min(2.5, z));
        // z=0 → 75 分；+1σ → 90；+2σ → 100；-1σ → 55；-2σ → 25
        hrvScore = clamp(75 + z * 15, 0, 100);
        if (z <= -1.5) reasons.push('HRV 明显低于你的基线，恢复不足');
        else if (z <= -1) reasons.push('HRV 低于基线，状态一般');
        else if (z >= 1.5) reasons.push('HRV 明显高于基线，恢复很好');
      } else {
        // 无基线：用绝对值粗判（成人夜间 HRV 常见 30-80ms）
        hrvScore = input.hrv >= 70 ? 88 : (input.hrv >= 50 ? 78 : (input.hrv >= 35 ? 65 : 52));
        reasons.push('HRV 基线数据不足，按绝对值估算');
      }
      parts.hrv = { score: Math.round(hrvScore), weight: W_HRV, value: Math.round(input.hrv) + ' ms' };
      acc += hrvScore * W_HRV; totalW += W_HRV;
    } else {
      reasons.push('缺 HRV，权重转给其他项');
    }

    // ---- ② 静息心率（权重 25）----
    var W_RHR = 25;
    if (isNum(input.rhr) && isNum(input.rhrBase)) {
      var d = input.rhr - input.rhrBase;
      var rhrScore;
      if (d <= -3) { rhrScore = 96; reasons.push('静息心率比平时低 ' + round(-d,0) + ' bpm，恢复良好'); }
      else if (d <= 3) { rhrScore = 80; }                       // ±3 正常波动，不奖不罚
      else if (d <= 7) { rhrScore = 80 - (d - 3) * 5;           // 4-7 bpm：缓降
                         reasons.push('静息心率高 ' + round(d,0) + ' bpm，略有负荷'); }
      else if (d <= 12){ rhrScore = 55 - (d - 7) * 4;           // 8-12：明显偏高
                         reasons.push('静息心率高 ' + round(d,0) + ' bpm，压力/负荷偏高'); }
      else { rhrScore = Math.max(10, 35 - (d - 12) * 3);        // >12：警报
             reasons.push('静息心率异常偏高 ' + round(d,0) + ' bpm，注意是否生病或过度训练'); }
      parts.rhr = { score: Math.round(clamp(rhrScore,0,100)), weight: W_RHR,
                    value: Math.round(input.rhr) + ' bpm（基线 ' + Math.round(input.rhrBase) + '）' };
      acc += clamp(rhrScore,0,100) * W_RHR; totalW += W_RHR;
    }

    // ---- ③ 睡眠（权重 25，评分与时长各半）----
    var W_SLEEP = 25;
    if (isNum(input.sleepScore) || isNum(input.sleepMin)) {
      var sScore = null;
      if (isNum(input.sleepScore)) sScore = input.sleepScore;
      // 时长修正：<6h 明显扣，7-9h 满分
      if (isNum(input.sleepMin)) {
        var h = input.sleepMin / 60;
        var durScore = h >= 7 && h <= 9.5 ? 100 : (h >= 6 ? 88 : (h >= 5 ? 70 : 50));
        sScore = (sScore == null) ? durScore : (sScore * 0.7 + durScore * 0.3);
      }
      if (sScore != null) {
        if (sScore < 60) reasons.push('昨晚睡眠较差，恢复受影响');
        else if (sScore < 75) reasons.push('昨晚睡眠一般');
        parts.sleep = { score: Math.round(sScore), weight: W_SLEEP,
                        value: (isNum(input.sleepScore) ? input.sleepScore + ' 分' : '') +
                               (isNum(input.sleepMin) ? ' / ' + Math.round(input.sleepMin/60) + 'h' +
                                (input.sleepMin%60) + 'm' : '') };
        acc += sScore * W_SLEEP; totalW += W_SLEEP;
      }
    }

    // ---- ④ 压力（权重 10）----
    var W_STRESS = 10;
    if (isNum(input.stress)) {
      // 华为压力 0-100，越低越好
      var stScore = clamp(100 - input.stress * 0.8, 0, 100);
      if (input.stress >= 60) reasons.push('当前压力偏高（' + Math.round(input.stress) + '）');
      parts.stress = { score: Math.round(stScore), weight: W_STRESS,
                       value: Math.round(input.stress) + ' / 100' };
      acc += stScore * W_STRESS; totalW += W_STRESS;
    }

    // ---- ⑤ 近期训练负荷（权重 10）----
    var W_LOAD = 10;
    if (isNum(input.loadRatio)) {
      // loadRatio = 近3天训练时长 / 近21天日均；>1.5 说明近期猛增，应降强度
      var lScore;
      if (input.loadRatio <= 0.6) lScore = 95;        // 很轻松
      else if (input.loadRatio <= 1.2) lScore = 85;   // 正常
      else if (input.loadRatio <= 1.8) lScore = 68;   // 偏多
      else lScore = clamp(50 - (input.loadRatio - 1.8) * 15, 10, 60);
      if (input.loadRatio > 1.5) reasons.push('近几天训练量比平时大，注意恢复');
      parts.load = { score: Math.round(lScore), weight: W_LOAD,
                     value: '近期负荷 ' + round(input.loadRatio, 1) + '× 平时' };
      acc += lScore * W_LOAD; totalW += W_LOAD;
    }

    if (totalW <= 0) return { score: null, reasons: ['数据不足，无法评估准备度'], parts: null };

    // 按实际参与项归一化（缺哪项就把权重分给其他项）
    var score = acc / totalW;
    score = clamp(Math.round(score), 0, 100);
    parts.weightsTotal = totalW;
    return { score: score, grade: gradeOf(score), reasons: reasons, parts: parts };
  }

  /** 身体电量的等级文案 */
  function batteryGrade(v) {
    if (v == null) return { text: '—', tone: '' };
    if (v >= 75) return { text: '充足', tone: 'good' };
    if (v >= 50) return { text: '一般', tone: '' };
    if (v >= 25) return { text: '偏低', tone: 'warn' };
    return { text: '耗尽', tone: 'bad' };
  }

  /**
   * 身体电量（0-100）。当前 UI 未展示，保留计算供未来使用。
   *
   * 修正旧版的物理错误：
   *  - 旧版「清醒 16h × 3.0 = 扣 48 分」，一天下来必然掉 55+ 分，
   *    而睡眠最多充 70 分 → 每天都是负增长，数值毫无意义。
   *  - 改为：以「睡醒后的电量」为起点按小时线性消耗，
   *    满电 100 消耗到 0 需要约 17 小时清醒，符合 "早上满电、晚上见底" 的直觉。
   */
  function bodyBattery(input) {
    if (!input) return { value: null, grade: batteryGrade(null) };

    // ① 睡醒时的电量：睡眠质量决定充到多少
    var sleptH = isNum(input.sleepHours) ? input.sleepHours : 0;
    var sc = isNum(input.sleepScore) ? input.sleepScore : null;
    var wake;
    if (sleptH > 0) {
      // 7-9h 且质量好 → 接近满电；睡 5h 或质量差 → 只充到 60-70
      var byDur = clamp(sleptH / 8, 0.5, 1) * 100;
      var byQual = sc == null ? 85 : clamp(55 + (sc - 60) * 0.9, 55, 100);
      wake = Math.min(byDur, byQual);
    } else {
      wake = 65;                      // 无睡眠数据：保守
    }
    if (isNum(input.hrvRatio)) {
      wake *= clamp(input.hrvRatio, 0.9, 1.05);   // HRV 差就少充一点
    }

    // ② 清醒消耗：参考华为「身体电量」的实际观感——
    //    早上满电、傍晚 30-40、睡前 15-25，约 20 小时走完 100 分。
    var awakeH = isNum(input.awakeHours) ? Math.max(0, input.awakeHours) : 12;
    var drain = awakeH * 4.5;
    // 运动额外消耗：每分钟约 0.15 分（60 分钟运动 ≈ 9 分）
    if (isNum(input.activeMin)) drain += Math.min(30, input.activeMin * 0.15);

    var b = clamp(wake - drain, 0, 100);
    var v = Math.round(b);
    return { value: v, grade: batteryGrade(v) };
  }

  function rhrTrend(today, baseline) {
    if (!isNum(today) || !isNum(baseline)) return { delta: null, text: '', tone: '' };
    var d = Math.round((today - baseline) * 10) / 10;
    var text, tone;
    if (d >= 10) { text = '比平时高 ' + d + ' bpm，建议减量并留意身体'; tone = 'bad'; }
    else if (d >= 5) { text = '比平时高 ' + d + ' bpm，可能压力或训练负荷偏高'; tone = 'warn'; }
    else if (d >= 3) { text = '比平时高 ' + d + ' bpm，正常波动'; tone = ''; }
    else if (d <= -3) { text = '比平时低 ' + (-d) + ' bpm，恢复不错'; tone = 'good'; }
    else { text = '与平时持平'; tone = ''; }
    return { delta: d, text: text, tone: tone };
  }

  return {
    sleepScore: sleepScore,
    hrvBaseline: hrvBaseline,
    readiness: readiness,
    bodyBattery: bodyBattery,
    rhrTrend: rhrTrend,
    gradeOf: gradeOf,
    median: median
  };
});
