/* 轻跑 · 运动象形图（奥运风格）
 *
 * 参考：
 *  - 巴黎 2024 象形图：实心色块为主，强调「运动中的人」整体姿态
 *    (theolympicdesign.com/olympic-games/pictograms/paris-2024)
 *  - 慕尼黑 1972（Otl Aicher）：粗笔画表现关节与姿态，不做细节
 *
 * 实现要点（为什么之前的线稿丑）：
 *  1) 用 fill 实心图形，而不是细 stroke —— 小尺寸下辨识度高
 *  2) 头是圆环（空心环），身体/四肢是实心粗线条，整体像人形
 *  3) 统一 24x24 视框、统一臂展与重心，并排看整齐
 *
 * 用法：HIcon.get('running', {size:24, color:'#FF7A45'})
 */
(function (root) {
  // 每个图标都是一段 <g>，用 currentColor 或指定色填充
  var G = {
    // 跑步：身体前倾、一腿抬起、一臂前摆
    run:
      '<circle cx="15.2" cy="4.7" r="2.5" fill="none" stroke="C" stroke-width="2.6"/>' +
      '<path d="M13.9 9.2c-.5-.6-1.3-.9-2.1-.7l-2.5.7c-.6.2-1 .7-1 1.3 0 .6.5 1.1 1.1 1.1h1.9l-.9 1.7-2.4 2c-.5.4-.6 1.1-.2 1.6.4.5 1.1.6 1.6.2l2.7-2.3 1.4-1.6 1 3.1 1.4 4.3c.2.6.8 1 1.4.8.6-.2 1-.8.8-1.4l-1.6-5-.9-3.4 2-1.6 2.3 2.9c.4.5 1.1.6 1.6.2.5-.4.6-1.1.2-1.6l-2.7-3.4z" fill="C"/>' +
      '<path d="M9.4 12.1l-3.1-.7c-.6-.1-.9-.7-.7-1.2.1-.6.7-.9 1.2-.7l3.9 1c.7.2 1 .9.8 1.5z" fill="C"/>',
    // 步行：直立、跨步、手臂自然摆动
    walk:
      '<circle cx="13.4" cy="4.6" r="2.5" fill="none" stroke="C" stroke-width="2.6"/>' +
      '<path d="M12.6 9.4c-.5-.5-1.3-.7-2-.5l-2.3.8c-.6.2-.9.8-.7 1.3.2.6.8.9 1.3.7l1.7-.6.3 2-2.2 2.6c-.4.5-.3 1.2.2 1.6.5.4 1.2.3 1.6-.2l2.5-3 .9-1.9 1.6 3.5 1.7 4.2c.2.6.9.9 1.4.7.6-.2.9-.9.7-1.4l-1.9-4.9-1.3-3.3 1.7-1.2 1.4 1.5c.4.4 1.1.5 1.5.1.4-.4.5-1.1.1-1.5l-1.9-2.1z" fill="C"/>',
    // 骑行：双轮 + 骑手
    cycle:
      '<circle cx="6.2" cy="17" r="3.6" fill="none" stroke="C" stroke-width="2.2"/>' +
      '<circle cx="18" cy="17" r="3.6" fill="none" stroke="C" stroke-width="2.2"/>' +
      '<circle cx="14.6" cy="4.5" r="2.2" fill="none" stroke="C" stroke-width="2.4"/>' +
      '<path d="M6.2 17l4.4-6.6h4.9l2.5 6.6" fill="none" stroke="C" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M10.6 10.4h3.4" fill="none" stroke="C" stroke-width="2.2" stroke-linecap="round"/>' +
      '<path d="M14.2 7v3.4" fill="none" stroke="C" stroke-width="2.2" stroke-linecap="round"/>',
    // 力量训练：杠铃片 + 杠铃杆
    strength:
      '<rect x="2.2" y="9.4" width="2.6" height="5.2" rx="1.1" fill="C"/>' +
      '<rect x="5.4" y="7.2" width="3" height="9.6" rx="1.3" fill="C"/>' +
      '<rect x="15.6" y="7.2" width="3" height="9.6" rx="1.3" fill="C"/>' +
      '<rect x="19.2" y="9.4" width="2.6" height="5.2" rx="1.1" fill="C"/>' +
      '<rect x="8.4" y="11.4" width="7.2" height="1.6" rx="0.8" fill="C"/>',
    // 游泳：划水的人 + 水波
    swim:
      '<circle cx="7.4" cy="8.6" r="2.2" fill="none" stroke="C" stroke-width="2.4"/>' +
      '<path d="M10 10.6l3.1 2.2 3.6-.4c.6-.1 1.1.3 1.2.9.1.6-.3 1.1-.9 1.2l-4.2.5c-.4.1-.8-.1-1.1-.3l-2.4-1.7" fill="none" stroke="C" stroke-width="2.2" stroke-linecap="round"/>' +
      '<path d="M2.6 15.4c1.6-1.3 3.2-1.3 4.8 0 1.6 1.3 3.2 1.3 4.8 0 1.6-1.3 3.2-1.3 4.8 0 1.4 1.1 2.8 1.2 4.2.4" fill="none" stroke="C" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="M2.6 19.2c1.6-1.3 3.2-1.3 4.8 0 1.6 1.3 3.2 1.3 4.8 0 1.6-1.3 3.2-1.3 4.8 0 1.4 1.1 2.8 1.2 4.2.4" fill="none" stroke="C" stroke-width="2" stroke-linecap="round"/>',
    // 瑜伽/冥想：盘坐（头 + 直背 + 双臂张开 + 盘腿）
    yoga:
      '<circle cx="12" cy="4.9" r="2.4" fill="none" stroke="C" stroke-width="2.5"/>' +
      '<path d="M12 7.9v4.6" fill="none" stroke="C" stroke-width="3" stroke-linecap="round"/>' +
      '<path d="M12 9.6l-4.6 2.2M12 9.6l4.6 2.2" fill="none" stroke="C" stroke-width="2.6" stroke-linecap="round"/>' +
      '<path d="M6.2 19.8c0-2.6 2.6-3.8 5.8-3.8s5.8 1.2 5.8 3.8c0 .9-.7 1.4-1.6 1.4H7.8c-.9 0-1.6-.5-1.6-1.4z" fill="C"/>',
    // 徒步：上山的人
    hike:
      '<circle cx="13.6" cy="4.6" r="2.3" fill="none" stroke="C" stroke-width="2.4"/>' +
      '<path d="M12.8 8.4l-1.1 4.2-2.6 3.4M14 8.4l1.9 3 2.4 1.2" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M11.7 12.6l2.4 2 1.4 5.6" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M2 21l5.6-8.4 3.2 4.4 2.4-3 3.4 7z" fill="C" opacity=".55"/>',
    // 球类：篮球（圆 + 缝线）
    ball:
      '<circle cx="12" cy="12" r="8.4" fill="none" stroke="C" stroke-width="2.5"/>' +
      '<path d="M12 3.6v16.8M3.6 12h16.8" fill="none" stroke="C" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="M5.6 5.6c3.6 3.6 3.6 9.2 0 12.8M18.4 5.6c-3.6 3.6-3.6 9.2 0 12.8" fill="none" stroke="C" stroke-width="1.9" stroke-linecap="round"/>',
    // 滑雪
    ski:
      '<circle cx="12.4" cy="4.8" r="2.2" fill="none" stroke="C" stroke-width="2.4"/>' +
      '<path d="M12 7.4v4.2M11.4 11.6l-2.6 4M13 11.6l2.6 3.6" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M3 19.6l17.4-4M2.6 21.4l17.6-4" fill="none" stroke="C" stroke-width="2.1" stroke-linecap="round"/>',
    // 划船
    rowing:
      '<circle cx="9.4" cy="6.4" r="2.1" fill="none" stroke="C" stroke-width="2.3"/>' +
      '<path d="M9 9.2l1.6 3.4M10.6 12.6l-3.2 3M12 12.6l3.4.8" fill="none" stroke="C" stroke-width="2.3" stroke-linecap="round"/>' +
      '<path d="M2.8 18.6c1.7-1.3 3.4-1.3 5.1 0 1.7 1.3 3.4 1.3 5.1 0 1.7-1.3 3.4-1.3 5.1 0" fill="none" stroke="C" stroke-width="2" stroke-linecap="round"/>',
    // 有氧/跳绳
    cardio:
      '<circle cx="12" cy="4.8" r="2.2" fill="none" stroke="C" stroke-width="2.4"/>' +
      '<path d="M12 7.2v4.4M12 11.6l-3.2 3.2M12 11.6l3.2 3.2" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M3.4 6.4c2.6 4.8 2.6 9.6 0 14.4M20.6 6.4c-2.6 4.8-2.6 9.6 0 14.4" fill="none" stroke="C" stroke-width="1.9" stroke-linecap="round" opacity=".7"/>',
    // 舞蹈：舒展姿态（单腿抬起、双臂上扬）
    dance:
      '<circle cx="10.4" cy="4.9" r="2.3" fill="none" stroke="C" stroke-width="2.5"/>' +
      '<path d="M10 8.2l1.8 4.6 3.2 1.6" fill="none" stroke="C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M10.4 8.6l-3.4 2.2M11.8 12.8l-2.6 4.6-2.4 2.6" fill="none" stroke="C" stroke-width="2.5" stroke-linecap="round"/>' +
      '<path d="M13.8 14.4l2.8 2.8M17.6 20.2l1.8-1.4" fill="none" stroke="C" stroke-width="2.5" stroke-linecap="round"/>',
  };

  var FALLBACK = {
    run:'run', walk:'walk', cycle:'cycle', strength:'strength',
    swim:'swim', yoga:'yoga', hike:'hike', ball:'ball', ski:'ski',
    rowing:'rowing', cardio:'cardio', dance:'dance'
  };

  function pick(code) {
    var c = String(code || '').toLowerCase();
    if (/hik|trail|climb|mount/.test(c)) return 'hike';
    if (/run|jog/.test(c)) return 'run';
    if (/walk|on_foot/.test(c)) return 'walk';
    if (/cycl|bike|spin|bmx/.test(c)) return 'cycle';
    if (/strength|weight|gym|crossfit|circuit|calisthen|lifting/.test(c)) return 'strength';
    if (/swim/.test(c)) return 'swim';
    if (/yoga|pilates|stretch|medit/.test(c)) return 'yoga';
    if (/ski|snow|skat/.test(c)) return 'ski';
    if (/row/.test(c)) return 'rowing';
    if (/jump|rope|aerobic|elliptical/.test(c)) return 'cardio';
    if (/danc/.test(c)) return 'dance';
    if (/ball|basket|foot|soccer|tennis|badmint|volley|golf|baseball|cricket|handball|rugby|hockey|table_tennis/.test(c)) return 'ball';
    return 'cardio';
  }

  function svgFor(code, opt) {
    opt = opt || {};
    var size = opt.size || 24;
    var color = opt.color || 'currentColor';
    var key = pick(code);
    var body = (G[key] || G.cardio).split('"C"').join('"' + color + '"').replace(/stroke="C"/g, 'stroke="' + color + '"').replace(/fill="C"/g, 'fill="' + color + '"');
    // 上面的 C 替换：统一把占位 C 换成正色
    body = (G[key] || G.cardio).replace(/\b(fill|stroke)="C"/g, '$1="' + color + '"');
    return '<svg class="hicon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" ' +
      'style="flex:none;display:block" aria-hidden="true">' + body + '</svg>';
  }

  var TONE = {
    run:'#FF7A45', walk:'#3EE0A0', cycle:'#4CC2FF', strength:'#B98BFF',
    swim:'#2AD8E8', yoga:'#FF8FB1', hike:'#8FD65B', ski:'#8FD9FF',
    ball:'#FFB454', rowing:'#4CC2FF', cardio:'#FF6E90', dance:'#FF8FB1'
  };

  function toneFor(code) {
    return TONE[pick(code)] || TONE.cardio;
  }

  root.HIcon = { get: svgFor, tone: toneFor, pick: pick };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.HIcon;
})(typeof window !== 'undefined' ? window : this);
