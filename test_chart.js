// 自测：node test_chart.js
const C = require('./assets/www/chart.js');
let fails = 0;
function assert(cond, msg) {
  if (!cond) { fails++; console.error('FAIL: ' + msg); process.exitCode = 1; }
  else console.log('ok: ' + msg);
}
function checkSvg(name, s) {
  assert(typeof s === 'string', name + ' 返回字符串');
  assert(s.startsWith('<svg'), name + ' 以 <svg 开头');
  assert(s.endsWith('</svg>'), name + ' 以 </svg> 结尾');
  assert(s.indexOf('NaN') < 0, name + ' 无 NaN');
  assert(s.indexOf('undefined') < 0, name + ' 无 undefined');
  assert(s.indexOf('[object') < 0, name + ' 无 [object');
  assert(!/>null</.test(s) && !/"null"/.test(s) && !/'null'/.test(s), name + ' 文本中无 null');
  const open = (s.match(/<svg/g) || []).length, close = (s.match(/<\/svg>/g) || []).length;
  assert(open === 1 && close === 1, name + ' svg 标签配对 (' + open + '/' + close + ')');
  assert(/viewBox="0 0 \d+/.test(s), name + ' 含 viewBox');
  assert(s.indexOf('width="100%"') >= 0, name + ' 含 width=100%');
  assert(s.indexOf('preserveAspectRatio="xMidYMid meet"') >= 0, name + ' 含 preserveAspectRatio');
  assert(s.indexOf('font-family="-apple-system,Roboto') >= 0, name + ' 含 font-family');
  assert(s.indexOf('xmlns="http://www.w3.org/2000/svg"') >= 0, name + ' 含 xmlns');
  return s;
}
const labels7 = ['12-01', '12-02', '12-03', '12-04', '12-05', '12-06', '12-07'];

// ---- stackedBar：7 天睡眠深浅 REM ----
const sb1 = checkSvg('stackedBar', C.stackedBar({
  labels: labels7, unit: '分', title: '睡眠结构',
  series: [
    { name: '深睡', values: [88, 95, 70, 102, 91, 86, 99] },
    { name: '浅睡', values: [210, 240, 190, 250, 230, 200, 245] },
    { name: 'REM',  values: [95, 110, 80, 120, 105, 100, 115] }
  ]
}));
assert((sb1.match(/<text/g) || []).length >= 7, 'stackedBar 7 根柱标签齐全');
assert(sb1.indexOf('12-01') >= 0 && sb1.indexOf('12-07') >= 0, 'stackedBar X 首尾标签在场');
assert(sb1.indexOf('基线') < 0, 'stackedBar 无多余参考线');
const sb2 = checkSvg('stackedBar 全 0', C.stackedBar({
  labels: labels7, series: [{ name: '深睡', values: [0, 0, 0, 0, 0, 0, 0] }]
}));
assert(sb2.indexOf('暂无数据') >= 0, 'stackedBar 全 0 显示占位「暂无数据」');
const sb3 = checkSvg('stackedBar 空', C.stackedBar({ labels: [], series: [] }));
assert(sb3.indexOf('暂无数据') >= 0, 'stackedBar 空数据显示占位');
// 12 天：步长应为 2，隔一根画
const labels12 = Array.from({ length: 12 }, (_, i) => 'D' + (i + 1));
const sb4 = C.stackedBar({ labels: labels12, series: [{ values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }] });
assert(sb4.indexOf('>D1<') >= 0, '12 点时首 X 标签保留');
const shownX = labels12.filter(function (d) { return sb4.indexOf('>' + d + '<') >= 0; }).length;
assert(shownX <= 9, '12 点时 X 标签数受控 (画了 ' + shownX + ')');
// null/NaN 混入数据
const sb5 = checkSvg('stackedBar 脏数据', C.stackedBar({
  labels: ['a', 'b', 'c'],
  series: [{ values: [null, NaN, undefined] }, { values: [1, 'x', 3] }]
}));
assert(sb5.length > 0, 'stackedBar 脏数据正常渲染');

// ---- line：7 天静息心率 ----
const ln1 = checkSvg('line', C.line({
  labels: labels7, unit: 'bpm', title: '静息心率',
  series: [{ name: '静息心率', values: [58, 57, 61, 59, 60, 62, 58] }],
  reference: { value: 59, label: '基线' }
}));
assert(ln1.indexOf('基线') >= 0, 'line 参考线 label 在场');
assert(ln1.indexOf('stroke-dasharray="4 4"') >= 0, 'line 参考线为虚线');
assert(ln1.indexOf('#FF6B8B') >= 0, 'line 参考线颜色 FF6B8B');
const circles = (ln1.match(/<circle/g) || []).length;
assert(circles === 7, 'line 数据点数量正确 (期望 7，实际 ' + circles + ')');
assert(ln1.indexOf('stroke-width="2"') >= 0, 'line 线宽 2px');
const big = (ln1.match(/r="4"/g) || []).length;
assert(big >= 1, 'line 末点 r=4');
const ln2 = checkSvg('line 空', C.line({ labels: [], series: [] }));
assert(ln2.indexOf('暂无数据') >= 0, 'line 空数据显示占位');
const ln3 = checkSvg('line 全 0', C.line({ labels: labels7, series: [{ name: 'a', values: [0, 0, 0, 0, 0, 0, 0] }] }));
assert(ln3.indexOf('暂无数据') >= 0, 'line 全 0 显示占位');
// min/max/reference=null
const ln4 = checkSvg('line 自定义刻度', C.line({
  labels: labels7, min: 50, max: 70, reference: null,
  series: [{ values: [58, 57, 61, 59, 60, 62, 58] }]
}));
assert(ln4.indexOf('基线') < 0 && ln4.indexOf('stroke-dasharray') < 0, 'line reference=null 不画参考线');

// ---- ring ----
const rg1 = checkSvg('ring', C.ring({ value: 82, max: 100, label: '今日准备度', sub: '较昨日 +3' }));
assert(rg1.indexOf('>82<') >= 0, 'ring 中心显示 82');
assert(rg1.indexOf('今日准备度') >= 0 && rg1.indexOf('较昨日 +3') >= 0, 'ring label/sub 在场');
assert(rg1.indexOf('rotate(-90') >= 0, 'ring 进度环 -90 起点');
assert(rg1.indexOf('linecap="round"') >= 0, 'ring linecap round');
assert(rg1.indexOf('rgba(255,255,255,0.08)') >= 0, 'ring 背景环颜色');
assert(rg1.indexOf('font-weight="600"') >= 0 && rg1.indexOf('#E6EAF0') >= 0, 'ring 大数字样式');
const rg2 = checkSvg('ring 超出 max', C.ring({ value: 150, max: 100, label: '超标' }));
assert(rg2.indexOf('>150<') >= 0, 'ring value 超 max 中心仍显示原值 150');
const rg3 = checkSvg('ring 全 0', C.ring({ value: 0, max: 100, label: 'x' }));
assert(rg3.indexOf('>0<') >= 0, 'ring value=0 正常');

// ---- hbar：心率区间 9 档 ----
const hb1 = checkSvg('hbar', C.hbar({
  title: '心率区间', unit: 'bpm',
  items: [
    { label: '热身', value: 110 },
    { label: '燃脂', value: 129 },
    { label: '有氧基础', value: 147 },
    { label: '有氧', value: 155 },
    { label: '无氧阈值', value: 170 },
    { label: '无氧耐力', value: 175 },
    { label: '最大摄氧量区间', value: 178 },
    { label: '极限', value: 185 },
    { label: '爆发', value: 190 }
  ]
}));
const hbTexts = (hb1.match(/<text/g) || []).length;
assert(hbTexts >= 9, 'hbar 9 行标签齐全 (' + hbTexts + ')');
assert(hb1.indexOf('燃脂') >= 0 && hb1.indexOf('热身') >= 0, 'hbar 行 label 在场');
assert(hb1.indexOf('最大摄氧…') >= 0, 'hbar 超 5 汉字 label 截断');
const hb2 = checkSvg('hbar 空', C.hbar({ items: [] }));
assert(hb2.indexOf('暂无数据') >= 0, 'hbar 空数据显示占位');
const hb3 = checkSvg('hbar 全 0', C.hbar({ items: [{ label: '热身', value: 0 }, { label: '燃脂', value: null }] }));
assert(hb3.indexOf('>0<') >= 0 || hb3.indexOf('>0 ') >= 0, 'hbar 全 0 数值以 0 渲染不出现 NaN');

// ---- 转义 ----
const esc1 = C.ring({ value: 50, max: 100, label: '<b>&"q"' });
assert(esc1.indexOf('<b>') < 0, '标签 HTML 被转义');
const esc2 = C.hbar({ items: [{ label: '<script>', value: 1 }] });
assert(esc2.indexOf('<script>') < 0, 'hbar label 被转义');

// ---- opts.height/unit/title 生效 ----
const t1 = C.stackedBar({ labels: labels7, series: [{ values: [1, 2, 3, 4, 5, 6, 7] }], height: 240, title: 'T' });
assert(t1.indexOf('T') >= 0, 'opts.title 生效');
const vbH = t1.match(/viewBox="0 0 360 (\d+)"/);
assert(vbH && Number(vbH[1]) > 240, 'opts.height 影响 viewBox 高度 (' + (vbH && vbH[1]) + ')');

console.log('--- 字节大小 (bytes) ---');
function bytes(s) { return Buffer.byteLength(s, 'utf8'); }
const report = {
  stackedBar: bytes(sb1),
  line: bytes(ln1),
  ring: bytes(rg1),
  hbar: bytes(hb1),
  placeholder: bytes(sb2)
};
for (const k in report) console.log(k + ': ' + report[k]);
console.log(fails === 0 ? 'ALL PASS' : (fails + ' FAILED'));
