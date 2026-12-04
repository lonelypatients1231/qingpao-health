/* Tricy 运动健康 · SVG 图表库（零依赖，返回 SVG 字符串）
 * 所有函数返回完整 <svg> 字符串，调用方：el.innerHTML = HChart.xxx(...) 。
 * 深色主题，viewBox 固定宽 360。
 */
(function (root, factory) {
  var C = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = C;
  root.HChart = C;
})(typeof window !== 'undefined' ? window : this, function () {

  var W = 360;
  var PALETTE = ['#4CC2FF', '#7C6CFF', '#3DDC97', '#FFB454', '#FF6B8B', '#22D3EE'];
  var TX2 = '#9AA4B2', TX3 = '#6B7480';
  var GRID = 'rgba(255,255,255,0.07)';
  var FONT = "-apple-system,Roboto,'PingFang SC','Microsoft YaHei',sans-serif";

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }
  function len(v) { return Array.isArray(v) ? v.length : 0; }
  function esc(s) {
    var A = '&', LT = '<', GT = '>', Q = '"';
    return String(s == null ? '' : s)
      .replace(/&/g, A + 'amp;').replace(/</g, LT + 'lt;').replace(/>/g, GT + 'gt;')
      .replace(/"/g, Q === '"' ? A + 'quot;' : A + 'quot;');
  }
  function colorAt(i, colors) {
    var p = (colors && colors.length) ? colors : PALETTE;
    return p[i % p.length];
  }
  function niceMax(v) {
    if (!(v > 0)) return 10;
    var mag = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / mag;
    var n = f <= 1 ? 1 : f <= 1.5 ? 1.5 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return n * mag;
  }
  function head(opts, padTop, padBottom) {
    var height = num(opts && opts.height) || 180;
    return { svg: ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' +
                   (height + padTop + padBottom) + '" width="100%" preserveAspectRatio="xMidYMid meet" ' +
                   'font-family="' + esc(FONT) + '">'],
             y: padTop, h: height };
  }
  function titleText(t) {
    return t ? '<text x="2" y="11" font-size="11" fill="' + TX2 + '">' + esc(t) + '</text>' : '';
  }
  function placeholder(text) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' 96" width="100%" ' +
      'preserveAspectRatio="xMidYMid meet" font-family="' + esc(FONT) + '">' +
      '<text x="180" y="54" text-anchor="middle" font-size="12" fill="' + TX3 + '">' +
      esc(text) + '</text></svg>';
  }

  // ---------------- 堆叠柱 ----------------
  function stackedBar(o) {
    o = o || {};
    var labels = o.labels || [];
    var series = o.series || [];
    if (!labels.length || !series.length) return placeholder('暂无数据');
    var hasData = series.some(function (s) {
      return (s.values || []).some(function (v) { return num(v) !== 0; });
    });
    if (!hasData) return placeholder('暂无数据');

    var g = head(o, 20, 34);
    var y0 = g.y, h = g.h;
    var padL = 34, padR = 10, padT = 18, padB = 24;
    var plotW = W - padL - padR, plotH = h - padT - padB;

    var totals = labels.map(function (_, i) {
      var t = 0;
      series.forEach(function (s) { t += num((s.values || [])[i]); });
      return t;
    });
    var max = niceMax(Math.max.apply(null, totals));
    if (max <= 0) max = 10;

    var out = g.svg;
    out.push(titleText(o.title));

    var isHour = (o.unit === 'h');
    var fmtVal = function(v){
      if(!isHour) return fmt(v, max);
      var n = Math.round(v * 10) / 10;
      return (n % 1 === 0 ? String(n) : n.toFixed(1)) + 'h';
    };

    // 横向网格：0 / 50% / 100%，更淡
    [0, 0.5, 1].forEach(function (f) {
      var y = y0 + padT + plotH * (1 - f);
      out.push('<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) +
               '" stroke="' + GRID + '" stroke-width="1"' + (f === 0 ? ' stroke-opacity="1"' : '') + '/>');
      out.push('<text x="' + (padL - 6) + '" y="' + (y + 3.4).toFixed(1) + '" text-anchor="end" font-size="9" fill="' +
               TX3 + '">' + fmtVal(max * f) + '</text>');
    });

    var slot = plotW / labels.length;
    var bw = Math.max(10, Math.min(30, slot * 0.52));
    labels.forEach(function (lb, i) {
      var cx = padL + slot * i + slot / 2;
      var x = cx - bw / 2;
      var acc = 0;
      var visible = [];
      series.forEach(function (s, si) {
        var v = num((s.values || [])[i]);
        if (v > 0) visible.push({ v: v, color: colorAt(si, o.colors) });
      });
      // 从下往上堆；顶部那一段做圆角，其余直角
      visible.forEach(function (seg, idx) {
        var segH = seg.v / max * plotH;
        var yTop = y0 + padT + plotH - (acc + seg.v) / max * plotH;
        var isTop = idx === visible.length - 1;
        var r = isTop ? Math.min(bw / 2, 4) : 0;
        out.push('<path d="' + (isTop ? roundTopR(x, yTop, bw, segH, r) : rectPath(x, yTop, bw, segH)) +
                 '" fill="' + seg.color + '"/>');
        acc += seg.v;
      });
      // 柱顶数值
      if (acc > 0) {
        var topY = y0 + padT + plotH - acc / max * plotH;
        out.push('<text x="' + cx.toFixed(1) + '" y="' + (topY - 6).toFixed(1) +
                 '" text-anchor="middle" font-size="10.5" font-weight="600" fill="' + TX2 + '">' +
                 fmtVal(acc) + '</text>');
      }
      // X 标签：全部画（12 个以内），多了才隔
      var step = labels.length <= 10 ? 1 : Math.ceil(labels.length / 10);
      if (i % step === 0) {
        out.push('<text x="' + cx.toFixed(1) + '" y="' + (y0 + h - 8) + '" text-anchor="middle" font-size="9.5" fill="' +
                 TX3 + '">' + esc(lb) + '</text>');
      }
    });

    // 基线
    out.push('<line x1="' + padL + '" y1="' + (y0 + padT + plotH).toFixed(1) + '" x2="' + (W - padR) +
             '" y2="' + (y0 + padT + plotH).toFixed(1) + '" stroke="rgba(255,255,255,0.13)" stroke-width="1"/>');
    out.push('</svg>');
    return out.join('');
  }

  /** 直角矩形 */
  function rectPath(x, y, w, h) {
    return 'M' + x.toFixed(1) + ',' + y.toFixed(1) + ' h' + w.toFixed(1) +
           ' v' + h.toFixed(1) + ' h-' + w.toFixed(1) + ' Z';
  }
  /** 顶部圆角矩形（柱顶） */
  function roundTopR(x, y, w, h, r) {
    r = Math.min(r, h, w / 2);
    if (r <= 0.5) return rectPath(x, y, w, h);
    var x2 = x + w, y2 = y + h;
    return 'M' + x.toFixed(1) + ',' + y2.toFixed(1) +
           ' V' + (y + r).toFixed(1) +
           ' Q' + x.toFixed(1) + ',' + y.toFixed(1) + ' ' + (x + r).toFixed(1) + ',' + y.toFixed(1) +
           ' H' + (x2 - r).toFixed(1) +
           ' Q' + x2.toFixed(1) + ',' + y.toFixed(1) + ' ' + x2.toFixed(1) + ',' + (y + r).toFixed(1) +
           ' V' + y2.toFixed(1) + ' Z';
  }

  function roundTop(x, y, w, h, r) {
    r = Math.min(r, h);
    return 'M' + x + ',' + (y + h) + ' L' + x + ',' + (y + r) +
      ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
      ' L' + (x + w - r) + ',' + y + ' Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) +
      ' L' + (x + w) + ',' + (y + h) + ' Z';
  }

  // ---------------- 折线 ----------------
  function line(o) {
    o = o || {};
    var labels = o.labels || [];
    var series = (o.series || []).filter(function (s) { return s && s.values; });
    if (!labels.length || !series.length) return placeholder('暂无数据');
    var anyVal = series.some(function (s) {
      return (s.values || []).some(function (v) { return num(v) !== 0; });
    });
    if (!anyVal) return placeholder('暂无数据');

    var g = head(o, 18, 30);
    var y0 = g.y, h = g.h;
    var padL = 30, padR = 40, padT = 14, padB = 20;
    var plotW = W - padL - padR, plotH = h - padT - padB;

    var lo = Infinity, hi = -Infinity;
    series.forEach(function (s) {
      (s.values || []).forEach(function (v) {
        v = num(v);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      });
    });
    if (o.reference && typeof o.reference.value === 'number') {
      lo = Math.min(lo, o.reference.value);
      hi = Math.max(hi, o.reference.value);
    }
    var min = (typeof o.min === 'number') ? o.min : (hi > 0 && lo > 0 && lo < hi / 4 ? 0 : Math.floor(lo - (hi - lo) * 0.25));
    var max = (typeof o.max === 'number') ? o.max : niceMax(hi + Math.max(1, (hi - lo) * 0.25));
    if (max <= min) max = min + 10;

    var out = g.svg;
    out.push(titleText(o.title));

    function Y(v) { return y0 + padT + plotH * (1 - (v - min) / (max - min)); }
    function X(i) { return labels.length <= 1 ? padL + plotW / 2 : padL + plotW * (i / (labels.length - 1)); }

    [0, 0.5, 1].forEach(function (f) {
      var v = min + (max - min) * f, y = Y(v);
      out.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y +
               '" stroke="' + GRID + '" stroke-width="1"/>');
      out.push('<text x="' + (padL - 5) + '" y="' + (y + 3.5) + '" text-anchor="end" font-size="9.5" fill="' +
               TX3 + '">' + fmt(v, max) + '</text>');
    });

    // 参考线
    if (o.reference && typeof o.reference.value === 'number') {
      var ry = Y(o.reference.value);
      out.push('<line x1="' + padL + '" y1="' + ry + '" x2="' + (W - padR) + '" y2="' + ry +
               '" stroke="#FF6B8B" stroke-width="1.4" stroke-dasharray="4 4" opacity="0.85"/>');
      out.push('<text x="' + (W - padR + 3) + '" y="' + (ry + 3.5) + '" font-size="9.5" fill="#FF6B8B">' +
               esc(o.reference.label || '') + '</text>');
    }

    series.forEach(function (s, si) {
      var col = s.color || colorAt(si, o.colors);
      var pts = [], dots = [];
      (s.values || []).forEach(function (v, i) {
        var x = X(i), y = Y(num(v));
        pts.push((i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1));
        dots.push({ x: x, y: y, v: num(v) });
      });
      out.push('<path d="' + pts.join(' ') + '" fill="none" stroke="' + col +
               '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
      dots.forEach(function (p, i) {
        var isLast = i === dots.length - 1;
        out.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + (isLast ? 4 : 2.5) +
                 '" fill="' + col + '"/>');
        if (isLast) {
          // 末点标值（右侧放得下就放右边，否则放点上方）
          var tx = p.x + 7 <= W - padR ? p.x + 7 : p.x;
          var anchor = p.x + 7 <= W - padR ? 'start' : 'middle';
          var ty = p.x + 7 <= W - padR ? p.y + 3.5 : p.y - 7;
          out.push('<text x="' + tx.toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="' + anchor +
                   '" font-size="10.5" fill="' + col + '" font-weight="600">' + fmt(p.v, max) + '</text>');
        }
      });
    });

    // X 轴标签（点多时隔 n 个画一个）
    var step = labels.length <= 7 ? 1 : Math.ceil(labels.length / 7);
    labels.forEach(function (lb, i) {
      if (i % step !== 0 && i !== labels.length - 1) return;
      var lx = Math.min(Math.max(X(i), padL + 4), W - padR - 4);
      var la = X(i) <= padL + 6 ? 'start' : (X(i) >= W - padR - 6 ? 'end' : 'middle');
      out.push('<text x="' + lx.toFixed(1) + '" y="' + (y0 + h - 6) + '" text-anchor="' + la +
               '" font-size="9.5" fill="' + TX3 + '">' + esc(lb) + '</text>');
    });
    out.push('<line x1="' + padL + '" y1="' + (y0 + padT + plotH) + '" x2="' + (W - padR) +
             '" y2="' + (y0 + padT + plotH) + '" stroke="rgba(255,255,255,0.10)" stroke-width="1"/>');
    out.push('</svg>');
    return out.join('');
  }

  // ---------------- 环形仪表 ----------------
  function ring(o) {
    o = o || {};
    var size = num(o.size) || 132;
    var value = num(o.value), max = num(o.max) || 100;
    var v = Math.max(0, Math.min(value, max));
    var sw = Math.max(7, Math.round(size * 0.11));
    var r = (size - sw) / 2, c = size / 2, circ = 2 * Math.PI * r;
    var frac = max > 0 ? v / max : 0;
    var color = o.color || '#4CC2FF';

    var out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + (size + 4) +
               '" width="100%" preserveAspectRatio="xMidYMid meet" ' +
               'font-family="' + esc(FONT) + '">'];
    out.push('<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" ' +
             'stroke="rgba(255,255,255,0.08)" stroke-width="' + sw + '"/>');
    if (frac > 0) {
      out.push('<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" stroke="' + color +
               '" stroke-width="' + sw + '" stroke-linecap="round" ' +
               'stroke-dasharray="' + (circ * frac).toFixed(2) + ' ' + circ.toFixed(2) + '" ' +
               'transform="rotate(-90 ' + c + ' ' + c + ')"/>');
    }
    out.push('<text x="' + c + '" y="' + (c + Math.round(size * 0.11)) + '" text-anchor="middle" font-size="' +
             Math.round(size * 0.30) + '" font-weight="600" fill="#E6EAF0">' + esc(fmt(value, max)) + '</text>');
    if (o.label) out.push('<text x="' + c + '" y="' + (c + Math.round(size * 0.28) + 6) +
                          '" text-anchor="middle" font-size="11" fill="' + TX2 + '">' + esc(o.label) + '</text>');
    if (o.sub) out.push('<text x="' + c + '" y="' + (c + Math.round(size * 0.28) + 22) +
                        '" text-anchor="middle" font-size="9.5" fill="' + TX3 + '">' + esc(o.sub) + '</text>');
    out.push('</svg>');
    return out.join('');
  }

  // ---------------- 横向条形 ----------------
  function hbar(o) {
    o = o || {};
    var items = (o.items || []).filter(function (it) { return it && it.label != null; });
    if (!items.length) return placeholder('暂无数据');
    var rowH = 22, labelW = 88, trackX = labelW + 4, trackEnd = 340;
    var padTop = (o.title ? 16 : 2) + 6, padBottom = 6;
    // 高度至少容得下所有行，避免文字越界
    var need = padTop + padBottom + 6 + items.length * rowH;
    var hh = Math.max(num(o.height) || 180, need);
    var g = head({ height: hh }, padTop, padBottom);
    var out = g.svg;
    out.push(titleText(o.title));

    var max = o.max;
    if (!(max > 0)) max = Math.max.apply(null, items.map(function (it) { return num(it.value); }));
    if (!(max > 0)) max = 10;

    items.forEach(function (it, i) {
      var y = g.y + i * rowH + 6;
      var v = num(it.value);
      var w = (trackEnd - trackX) * Math.max(0, Math.min(1, v / max));
      out.push('<text x="' + (labelW) + '" y="' + (y + 9) + '" text-anchor="end" font-size="11" fill="' + TX2 + '">' +
               esc(cut(it.label, 5)) + '</text>');
      out.push('<rect x="' + trackX + '" y="' + y + '" width="' + (trackEnd - trackX) + '" height="10" rx="5" fill="rgba(255,255,255,0.06)"/>');
      if (w > 0) out.push('<rect x="' + trackX + '" y="' + y + '" width="' + w.toFixed(1) +
                          '" height="10" rx="5" fill="' + (it.color || colorAt(i, o.colors)) + '" opacity="0.95"/>');
      // 优先用 item.text（调用方自定义显示，如 6'30''），否则用数值+单位
      var shown = (it.text != null) ? String(it.text)
                : (fmt(v, max) + (o.unit ? ' ' + o.unit : ''));
      out.push('<text x="' + Math.min(trackEnd + 4, trackX + w + 5) + '" y="' + (y + 9) + '" font-size="10.5" fill="' +
               TX2 + '">' + esc(shown) + '</text>');
    });
    out.push('</svg>');
    return out.join('');
  }

  // ---------------- 小工具 ----------------
  // ---------------- 面积曲线（心率/配速） ----------------
  function area(o) {
    o = o || {};
    var pts = (o.points || []).map(function(p) { return num(p); });
    if (!pts.length) return placeholder('暂无曲线数据');
    var labels = o.labels || [];
    var g = head(o, 18, 30);
    var y0 = g.y, h = g.h;
    var padL = 34, padR = 12, padT = 14, padB = 20;
    var plotW = W - padL - padR, plotH = h - padT - padB;
    var lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
    // 配速这类「越小越好」的指标，可传 invert:true 让低值显示在上方
    var inv = !!o.invert;
    if (o.min != null) lo = Math.min(lo, o.min);
    if (o.max != null) hi = Math.max(hi, o.max);
    if (hi - lo < 1) { hi = lo + 1; }
    var pad = (hi - lo) * 0.12;
    lo = Math.max(0, lo - pad); hi = hi + pad;

    var out = g.svg;
    out.push(titleText(o.title));
    function Y(v) {
      var f = (v - lo) / (hi - lo);
      return y0 + padT + plotH * (inv ? f : (1 - f));
    }
    function X(i) { return pts.length <= 1 ? padL + plotW / 2 : padL + plotW * (i / (pts.length - 1)); }

    // 网格（yFormat 可自定义刻度文字，如配速 m\'ss"）
    var yf = (typeof o.yFormat === 'function') ? o.yFormat : function(v){ return fmt(v, hi); };
    [0, 0.5, 1].forEach(function(f) {
      var v = lo + (hi - lo) * f, y = Y(v);
      out.push('<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) +
               '" y2="' + y.toFixed(1) + '" stroke="' + GRID + '" stroke-width="1"/>');
      out.push('<text x="' + (padL - 5) + '" y="' + (y + 3.5).toFixed(1) +
               '" text-anchor="end" font-size="9.5" fill="' + TX3 + '">' + esc(yf(v)) + '</text>');
    });

    var col = o.color || '#FF6B8B';
    var line = [], areaPath = [];
    pts.forEach(function(v, i) {
      var x = X(i), y = Y(v);
      line.push((i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1));
      areaPath.push((i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1));
    });
    // 面积填充
    var first = X(0), last = X(pts.length - 1), base = (y0 + padT + plotH).toFixed(1);
    out.push('<path d="' + areaPath.join(' ') + ' L' + last.toFixed(1) + ',' + base +
             ' L' + first.toFixed(1) + ',' + base + ' Z" fill="' + col + '" opacity="0.14"/>');
    out.push('<path d="' + line.join(' ') + '" fill="none" stroke="' + col +
             '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');

    // 标出最大/最小
    var iMax = pts.indexOf(Math.max.apply(null, pts)), iMin = pts.indexOf(Math.min.apply(null, pts));
    [[iMax, Math.max.apply(null, pts), '#FFB454'], [iMin, Math.min.apply(null, pts), '#4CC2FF']]
      .forEach(function(t) {
        if (t[0] < 0) return;
        out.push('<circle cx="' + X(t[0]).toFixed(1) + '" cy="' + Y(t[1]).toFixed(1) +
                 '" r="3" fill="' + t[2] + '"/>');
      });

    // X 轴时间标签
    var step = Math.max(1, Math.ceil(pts.length / 6));
    labels.forEach(function(lb, i) {
      if (i % step !== 0 && i !== labels.length - 1) return;
      if (!lb) return;
      out.push('<text x="' + X(i).toFixed(1) + '" y="' + (y0 + h - 6) +
               '" text-anchor="middle" font-size="9" fill="' + TX3 + '">' + esc(lb) + '</text>');
    });
    out.push('</svg>');
    return out.join('');
  }

  /**
   * 心率分区曲线：按心率阈值把折线分段着色。
   * o.zones = [{max: 阈值上限bpm, color, name}] 从小到大
   * 每个采样点按其心率落入的区间取色，相邻点之间画对应颜色线段。
   */
  function zoneLine(o) {
    o = o || {};
    var pts = (o.points || []).map(function(p){ return num(p); });
    if (!pts.length) return placeholder('暂无心率数据');
    var zones = (o.zones || []).filter(function(z){ return z && isNum2(z.max); });
    if (!zones.length) return line(o);

    var labels = o.labels || [];
    var g = head(o, 18, 30);
    var y0 = g.y, h = g.h;
    var padL = 34, padR = 12, padT = 14, padB = 20;
    var plotW = W - padL - padR, plotH = h - padT - padB;

    var lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
    if (hi - lo < 10) { lo -= 5; hi += 5; }
    var pad = (hi - lo) * 0.12;
    lo = Math.max(0, lo - pad); hi = hi + pad;

    var out = g.svg;
    out.push(titleText(o.title));
    function Y(v) { return y0 + padT + plotH * (1 - (v - lo) / (hi - lo)); }
    function X(i) { return pts.length <= 1 ? padL + plotW / 2 : padL + plotW * (i / (pts.length - 1)); }

    var yf = (typeof o.yFormat === 'function') ? o.yFormat : function(v){ return fmt(v, hi); };
    [0, 0.5, 1].forEach(function(f) {
      var v = lo + (hi - lo) * f, y = Y(v);
      out.push('<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) +
               '" y2="' + y.toFixed(1) + '" stroke="' + GRID + '" stroke-width="1"/>');
      out.push('<text x="' + (padL - 5) + '" y="' + (y + 3.5).toFixed(1) +
               '" text-anchor="end" font-size="9.5" fill="' + TX3 + '">' + esc(yf(v)) + '</text>');
    });

    function colorOf(v) {
      for (var i = 0; i < zones.length; i++) if (v <= zones[i].max) return zones[i].color;
      return zones[zones.length-1].color;
    }

    // 逐段画（相邻两点一段，用两端平均心率决定颜色）
    for (var i = 1; i < pts.length; i++) {
      var x1 = X(i-1), y1 = Y(pts[i-1]);
      var x2 = X(i), y2 = Y(pts[i]);
      var c = colorOf((pts[i-1] + pts[i]) / 2);
      out.push('<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) +
               '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) +
               '" stroke="' + c + '" stroke-width="2.2" stroke-linecap="round"/>');
    }

    // X 轴
    var step = Math.max(1, Math.ceil(pts.length / 6));
    labels.forEach(function(lb, i) {
      if (i % step !== 0 && i !== labels.length - 1) return;
      if (!lb) return;
      out.push('<text x="' + X(i).toFixed(1) + '" y="' + (y0 + h - 6) +
               '" text-anchor="middle" font-size="9" fill="' + TX3 + '">' + esc(lb) + '</text>');
    });
    out.push('</svg>');
    return out.join('');
  }
  function isNum2(v){ return typeof v === 'number' && isFinite(v); }

  /**
   * 睡眠分期时间线：横向色块。
   * o.segments = [{start: ms, end: ms, stage: 0..3}]，stage 对应 深睡/浅睡/REM/清醒
   * o.t0/o.t1 = 总时间范围（ms）
   */
  function sleepTimeline(o) {
    o = o || {};
    var segs = (o.segments || []).filter(function(x){ return x && x.end > x.start; });
    if (!segs.length) return placeholder('暂无分期数据');
    var t0 = (o.t0 != null) ? o.t0 : segs[0].start;
    var t1 = (o.t1 != null) ? o.t1 : segs[segs.length-1].end;
    if (!(t1 > t0)) return placeholder('暂无分期数据');

    var colors = o.colors || ['#4CC2FF', '#7C6CFF', '#3DDC97', '#FFB454'];
    var names  = o.names  || ['深睡', '浅睡', 'REM', '清醒'];
    var height = num(o.height) || 46;

    var g = head({height: height + 34}, 6, 30);
    var out = g.svg;
    out.push(titleText(o.title));

    var padL = 6, padR = 6;
    var plotW = W - padL - padR;
    var yTop = g.y + 16;
    var barH = 26;

    function X(ms) { return padL + plotW * ((ms - t0) / (t1 - t0)); }

    // 背景
    out.push('<rect x="' + padL + '" y="' + yTop + '" width="' + plotW + '" height="' + barH +
             '" rx="5" fill="rgba(255,255,255,0.05)"/>');

    segs.forEach(function(seg) {
      var x1 = X(seg.start), x2 = X(seg.end);
      var w = Math.max(0.6, x2 - x1);
      var c = colors[Math.max(0, Math.min(colors.length - 1, seg.stage | 0))];
      out.push('<rect x="' + x1.toFixed(2) + '" y="' + yTop + '" width="' + w.toFixed(2) +
               '" height="' + barH + '" fill="' + c + '"/>');
    });

    // 时间刻度：起点/中点/终点
    var fmtT = function(ms){
      var d = new Date(ms);
      var h = d.getHours(), m = d.getMinutes();
      var p2 = function(v){ return v < 10 ? '0' + v : '' + v; };
      return p2(h) + ':' + p2(m);
    };
    [[t0, 'start'], [(t0+t1)/2, 'middle'], [t1, 'end']].forEach(function(t, i) {
      var anchor = i === 0 ? 'start' : (i === 2 ? 'end' : 'middle');
      out.push('<text x="' + X(t[0]).toFixed(1) + '" y="' + (yTop + barH + 16) +
               '" text-anchor="' + anchor + '" font-size="9.5" fill="' + TX3 + '">' +
               fmtT(t[0]) + '</text>');
    });

    // 图例
    var lx = padL;
    names.forEach(function(nm, i) {
      out.push('<rect x="' + lx + '" y="' + (yTop + barH + 24) + '" width="8" height="8" rx="2" fill="' +
               colors[i] + '"/>');
      out.push('<text x="' + (lx + 12) + '" y="' + (yTop + barH + 31) +
               '" font-size="9" fill="' + TX2 + '">' + esc(nm) + '</text>');
      lx += 58;
    });

    out.push('</svg>');
    return out.join('');
  }

  /**
   * GPS 轨迹图（无底图，只画路线形状）。
   * o.points = [{lat, lon}]；自动等比缩放并居中。
   */
  function track(o) {
    o = o || {};
    var pts = (o.points || []).filter(function(p){
      return p && isFinite(p.lat) && isFinite(p.lon);
    });
    if (pts.length < 2) return placeholder('没有轨迹数据');

    var height = num(o.height) || 190;
    var g = head({ height: height + 10 }, 6, 30);
    var out = g.svg;
    out.push(titleText(o.title));

    // 四周留白要容纳「起/终」标签（之前 10px 太窄，贴边时文字被裁掉）
    var padL = 26, padR = 26, padT = 18, padB = 18;
    var plotW = W - padL - padR, plotH = g.h - padT - padB;

    var laMin = Math.min.apply(null, pts.map(function(p){ return p.lat; }));
    var laMax = Math.max.apply(null, pts.map(function(p){ return p.lat; }));
    var loMin = Math.min.apply(null, pts.map(function(p){ return p.lon; }));
    var loMax = Math.max.apply(null, pts.map(function(p){ return p.lon; }));
    var dLa = laMax - laMin, dLo = loMax - loMin;
    if (dLa < 1e-9 && dLo < 1e-9) return placeholder('轨迹点几乎重合');
    // 保持长宽比
    var scale = Math.min(plotW / (dLo || 1e-9), plotH / (dLa || 1e-9));
    var cx = padL + plotW / 2, cy = padT + plotH / 2;
    var midLa = (laMax + laMin) / 2, midLo = (loMax + loMin) / 2;

    function X(p){ return cx + (p.lon - midLo) * scale; }
    function Y(p){ return cy - (p.lat - midLa) * scale; }

    // 轨迹线
    var d = '';
    pts.forEach(function(p, i){
      d += (i === 0 ? 'M' : 'L') + X(p).toFixed(1) + ',' + Y(p).toFixed(1);
    });
    out.push('<path d="' + d + '" fill="none" stroke="' + (o.color || '#4CC2FF') +
             '" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" opacity="0.95"/>');

    // 起点 / 终点
    var s0 = pts[0], s1 = pts[pts.length - 1];
    out.push('<circle cx="' + X(s0).toFixed(1) + '" cy="' + Y(s0).toFixed(1) +
             '" r="4.5" fill="#3EE0A0" stroke="#0B1119" stroke-width="1.5"/>');
    out.push('<circle cx="' + X(s1).toFixed(1) + '" cy="' + Y(s1).toFixed(1) +
             '" r="4.5" fill="#FF6E90" stroke="#0B1119" stroke-width="1.5"/>');
    // 标签位置钳制在画布内，避免贴边被裁切
    var clampX = function(x){ return Math.min(W - 12, Math.max(12, x)); };
    var clampY = function(y){ return Math.min(g.h - 4, Math.max(11, y)); };
    var lb0x = clampX(X(s0) + 9), lb0y = clampY(Y(s0) + 4);
    var lb1x = clampX(X(s1) + 9), lb1y = clampY(Y(s1) + 4);
    if(lb0x < X(s0)) lb0x = clampX(X(s0) - 9);       // 右边放不下就换左边
    if(lb1x < X(s1)) lb1x = clampX(X(s1) - 9);
    out.push('<text x="' + lb0x.toFixed(1) + '" y="' + lb0y.toFixed(1) +
             '" font-size="9.5" font-weight="700" fill="#3EE0A0" stroke="#0B1119" stroke-width="2.4" paint-order="stroke">起</text>');
    out.push('<text x="' + lb1x.toFixed(1) + '" y="' + lb1y.toFixed(1) +
             '" font-size="9.5" font-weight="700" fill="#FF6E90" stroke="#0B1119" stroke-width="2.4" paint-order="stroke">终</text>');

    out.push('</svg>');
    return out.join('');
  }

  function fmt(v, max) {
    v = num(v);
    var mag = Math.abs(num(max) || 100);
    if (mag >= 1000) return String(Math.round(v));
    if (mag >= 100) return (Math.round(v * 10) / 10).toString();
    if (mag >= 10) return (Math.round(v * 10) / 10).toString();
    return (Math.round(v * 100) / 100).toString();
  }
  function cut(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  return { stackedBar: stackedBar, line: line, ring: ring, hbar: hbar, area: area, zoneLine: zoneLine, sleepTimeline: sleepTimeline, track: track, palette: PALETTE };
});
