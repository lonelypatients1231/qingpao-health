
/* 轻跑 · 主逻辑 */
(function(){
'use strict';

var $ = function(s){ return document.querySelector(s); };
var esc = function(s){
  return String(s==null?'':s).replace(/&/g,'&').replace(/</g,'<')
    .replace(/>/g,'>').replace(/"/g,'"');
};

// ---------------- 桥接 ----------------
var asyncSeq = 0;
var asyncWaiters = {};
window.__bridgeResult = function(id, json){
  var w = asyncWaiters[id];
  if(!w) return;
  delete asyncWaiters[id];
  try{ w.resolve(JSON.parse(json)); }catch(e){ w.reject(e); }
};
function has(){ return typeof window.TricyBridge !== 'undefined'; }
function call(name, args){
  if(!has()) return Promise.reject(new Error('没有原生桥（不是在 App 里运行）'));
  try{
    var r = window[name].apply(window.TricyBridge, args || []);
    return Promise.resolve(r);
  }catch(e){ return Promise.reject(e); }
}
// 异步取数：后台线程，不阻塞界面
/** 写一条调试日志（到原生日志系统，可在「我的 → 调试日志」看） */
/** 把 GitHub Release 的 Markdown 说明转成适合对话框的纯文本 */
function plainNotes(md){
  try{
    var t = String(md || '');
    // 去掉代码块标记
    t = t.replace(/```[\s\S]*?```/g, '');
    // 去掉标题符号、粗体、斜体、行内代码
    t = t.replace(/^#{1,6}\s*/gm, '');
    t = t.replace(/\*\*([^*]+)\*\*/g, '$1');
    t = t.replace(/__([^_]+)__/g, '$1');
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
    t = t.replace(/`([^`]+)`/g, '$1');
    // 列表符号
    t = t.replace(/^\s*[-*+]\s+/gm, '· ');
    t = t.replace(/^\s*\d+\.\s+/gm, '');
    // 链接 [文字](url) → 文字
    t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    // 引用、分割线
    t = t.replace(/^>\s?/gm, '');
    t = t.replace(/^---+\s*$/gm, '');
    // 空行压缩
    t = t.replace(/\n{2,}/g, '\n').trim();
    // 只取前 6 行 / 220 字
    var lines = t.split('\n').filter(function(x){ return x.trim(); }).slice(0, 6);
    t = lines.join('\n');
    if(t.length > 220) t = t.slice(0, 220) + '…';
    return t;
  }catch(e){ return ''; }
}

function curVersion(){
  try{
    if(has() && window.TricyBridge.appVersion) return window.TricyBridge.appVersion() || '—';
  }catch(e){}
  return '—';
}

function jlog(level, tag, msg){
  try{
    if(has() && window.TricyBridge.logWrite) window.TricyBridge.logWrite(level, tag, String(msg));
  }catch(e){}
}

function callAsync(kind, days){
  if(!has()) return Promise.reject(new Error('没有原生桥'));
  var id = 'a' + (++asyncSeq);
  return new Promise(function(resolve, reject){
    asyncWaiters[id] = {resolve:resolve, reject:reject};
    try{ window.TricyBridge.fetchAsync(kind, days, id); }
    catch(e){ delete asyncWaiters[id]; reject(e); }
    setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; reject(new Error('请求超时')); } }, 180000);
  });
}
function callAi(cfg, req, timeoutMs){
  if(!has()) return Promise.reject(new Error('没有原生桥'));
  var id = 'a' + (++asyncSeq);
  var ms = Number(timeoutMs) > 1000 ? Number(timeoutMs) : 120000;
  return new Promise(function(resolve, reject){
    asyncWaiters[id] = {resolve:resolve, reject:reject};
    try{ window.TricyBridge.aiAsync(JSON.stringify(cfg), JSON.stringify(req), id); }
    catch(e){ delete asyncWaiters[id]; reject(e); }
    setTimeout(function(){
      if(asyncWaiters[id]){
        delete asyncWaiters[id];
        reject(new Error('等待模型超时（' + Math.round(ms/1000) + ' 秒）。可以重试，或换一个更快的模型'));
      }
    }, ms);
  });
}

// ---------------- 设置存储 ----------------
var DEFAULTS = {
  aiProvider:'openai', aiBase:'https://api.openai.com/v1', aiKey:'', aiModel:'gpt-4o-mini',
  days:7, tz:'+0800'
};
function gs(k, d){
  if(has()){
    try{ var v = window.TricyBridge.getPref(k, ''); if(v !== '') return v; }catch(e){}
  }
  try{ var l = localStorage.getItem(k); if(l!=null) return l; }catch(e){}
  return k in DEFAULTS ? DEFAULTS[k] : (d===undefined?'':d);
}
function ss(k, v){
  v = String(v);
  if(has()){ try{ window.TricyBridge.putPref(k, v); }catch(e){} }
  try{ localStorage.setItem(k, v); }catch(e){}
}

// ---------------- 数据缓存 ----------------
var DATA = { at:0, overview:null, sleep:[], hrv:null, heart:null, acts:[], perf:null, pb:null, zones:null, stress:null, weight:null, steps:null, calories:null, distance:null, hrstat:null, errors:{} };
var HOME_DAYS = function(){ return parseInt(gs('days','7'),10) || 7; };

function needAuth(r){ return r && r.ok===false && r.auth; }
function errMsg(r){
  if(!r) return '无响应';
  if(r instanceof Error) return r.message;
  if(r.ok===false) return r.error || '未知错误';
  return '';
}

// 拉总览（含各明细），成功缓存
/* ---------------- 本地存储 ----------------
 * 按「华为运动健康数据标准格式」落盘：睡眠/运动各自按记录 key 去重，
 * 刷新只**合并新记录**，不覆盖历史（否则每次刷新只剩本次窗口的数据）。
 * 存储结构：
 *   { v:1, updatedAt, tz,
 *     sleep: { <key>: <原始记录> },
 *     acts:  { <key>: <原始记录> },
 *     agg:   { heart, hrv, stress, zones, perf, pb, weight }  // 聚合类整体覆盖
 *   }
 */
var STORE_KEY = 'tricy.store.v2';
var STORE_CACHE = null;   // 内存副本：localStorage 不可用时兜底

function recStoreKey(rec, isAct){
  if(isAct) return String(rec.startTime || '') + '|' + String(rec.endTime || '');
  return String(rec.startTime || '') + '|' + String(rec.endTime || '');
}

function loadStore(){
  if(STORE_CACHE) return STORE_CACHE;
  var raw = null;
  try{ raw = localStorage.getItem(STORE_KEY); }catch(e){}
  if(!raw && has()){ try{ raw = window.TricyBridge.getPref('store', ''); }catch(e){} }
  if(!raw){
    STORE_CACHE = { v:1, sleep:{}, acts:{}, agg:{}, updatedAt:0 };
    return STORE_CACHE;
  }
  try{
    var o = JSON.parse(raw);
    if(!o || o.v !== 1) o = { v:1, sleep:{}, acts:{}, agg:{}, updatedAt:0 };
    o.sleep = o.sleep || {}; o.acts = o.acts || {}; o.agg = o.agg || {};
    STORE_CACHE = o;
    return o;
  }catch(e){
    STORE_CACHE = { v:1, sleep:{}, acts:{}, agg:{}, updatedAt:0 };
    return STORE_CACHE;
  }
}

function saveStore(st){
  STORE_CACHE = st;
  st.updatedAt = Date.now();
  var txt;
  try{ txt = JSON.stringify(st); }catch(e){ return; }
  try{ localStorage.setItem(STORE_KEY, txt); }catch(e){}
  if(has()){ try{ window.TricyBridge.putPref('store', txt); }catch(e){} }
}

/** 把新拉到的数据合并进仓库，返回新增条数 */
function mergeIntoStore(o){
  var st = loadStore();
  var addedSleep = 0, addedActs = 0;

  (o.sleep || []).forEach(function(rec){
    if(!rec) return;
    var k = recStoreKey(rec, false);
    if(!k) return;
    if(!st.sleep[k]){ st.sleep[k] = rec; addedSleep++; }
  });
  (o.acts || []).forEach(function(rec){
    if(!rec) return;
    var k = recStoreKey(rec, true);
    if(!k) return;
    if(!st.acts[k]){ st.acts[k] = rec; addedActs++; }
  });

  // 聚合类：整体覆盖（它们本身就是窗口统计，没有“历史累积”语义）
  ['heart','hrv','stress','zones','perf','pb','weight','steps','calories','distance','hrstat'].forEach(function(k){
    if(o[k] && !o[k].error) st.agg[k] = o[k];
  });
  st.tz = gs('tz', '+0800');
  saveStore(st);
  return { addedSleep: addedSleep, addedActs: addedActs, totalSleep: Object.keys(st.sleep).length,
           totalActs: Object.keys(st.acts).length };
}

/** 用本地仓库渲染（离线/冷启动先出内容） */
function applyStoreToData(){
  var st = loadStore();
  var sleep = Object.keys(st.sleep).map(function(k){ return st.sleep[k]; });
  var acts = Object.keys(st.acts).map(function(k){ return st.acts[k]; });
  // ⚠️ 对象键是插入顺序，可能是旧记录在前。
  // 统一按开始时间倒序，否则「最近 5 条」会取到最旧的（AI 因此看不到今天的运动）。
  var startOf = function(r){
    var n = normAct(r);
    if(n && n.start) return n.start.getTime();
    var v = Number(r && r.startTime);
    return isFinite(v) ? v : 0;
  };
  acts.sort(function(a,b){ return startOf(b) - startOf(a); });
  var sStart = function(r){ var t = normSleep(r); return (t && t.start) ? t.start.getTime() : 0; };
  sleep.sort(function(a,b){ return sStart(b) - sStart(a); });
  st.agg = st.agg || {};
  DATA.sleep = sleep;
  DATA.acts = acts;
  DATA.heart = st.agg.heart || null;
  DATA.hrv = st.agg.hrv || null;
  DATA.stress = st.agg.stress || null;
  DATA.zones = st.agg.zones || null;
  DATA.perf = st.agg.perf || null;
  DATA.pb = st.agg.pb || null;
  DATA.weight = st.agg.weight || null;
  DATA.steps = st.agg.steps || null;
  DATA.calories = st.agg.calories || null;
  DATA.distance = st.agg.distance || null;
  DATA.hrstat = st.agg.hrstat || null;
  DATA.at = st.updatedAt || 0;
  DATA.fromStore = true;
  return (sleep.length + acts.length) > 0;
}

/* ---------------- 自绘选择器（替代系统 select） ----------------
 * 原生 <select> 在 Android WebView 里会弹出系统白框，和深色主题冲突。
 * openPicker 用底部面板替代，支持标题/副标题/当前项高亮。
 */
var PICKER_STATE = null;

function ensurePickerDom(){
  var el = document.getElementById('pkMask');
  if(el) return el;
  el = document.createElement('div');
  el.id = 'pkMask';
  el.className = 'picker-mask hidden';
  el.innerHTML = '<div class="picker"><div class="pk-head">' +
    '<div class="pk-title"></div><div class="pk-close">取消</div></div>' +
    '<div class="pk-body"></div></div>';
  document.body.appendChild(el);
  el.addEventListener('click', function(e){
    if(e.target === el) closePicker();
  });
  el.querySelector('.pk-close').addEventListener('click', closePicker);
  return el;
}

/**
 * options: [{value, label, sub?}]
 * onPick(value)
 */
/**
 * 底部选择面板。
 * opts.searchable = true 时顶部出现搜索框（模型列表可能上百条）
 */
function openPicker(title, options, current, onPick, opts){
  opts = opts || {};
  var el = ensurePickerDom();
  el.querySelector('.pk-title').textContent = title || '请选择';
  var body = el.querySelector('.pk-body');
  var list = options || [];

  var renderList = function(filter){
    var f = String(filter || '').trim().toLowerCase();
    var items = f ? list.filter(function(o){
      return String(o.label).toLowerCase().indexOf(f) >= 0 ||
             String(o.value).toLowerCase().indexOf(f) >= 0;
    }) : list;
    body.innerHTML = '';
    if(!items.length){
      body.innerHTML = '<div class="pk-empty">' + (list.length ? '没有匹配的项' : '没有可选项') + '</div>';
      return;
    }
    items.forEach(function(opt){
      var row = document.createElement('div');
      row.className = 'pk-item' + (String(opt.value) === String(current) ? ' on' : '');
      row.setAttribute('data-v', String(opt.value));
      row.innerHTML = '<span class="pk-txt">' + esc(opt.label) +
        (opt.sub ? '<span class="pk-sub">' + esc(opt.sub) + '</span>' : '') + '</span>' +
        (String(opt.value) === String(current) ? '<span class="pk-check">✓</span>' : '');
      row.addEventListener('click', function(){
        closePicker();
        try{ onPick(opt.value); }catch(e){}
      });
      body.appendChild(row);
    });
  };

  var head = el.querySelector('.pk-search');
  if(opts.searchable && list.length > 6){
    if(!head){
      head = document.createElement('div');
      head.className = 'pk-search';
      head.innerHTML = '<input type="search" placeholder="搜索…" autocomplete="off">';
      el.querySelector('.picker').insertBefore(head, body);
      head.querySelector('input').addEventListener('input', function(){
        renderList(this.value);
      });
    }
    head.classList.remove('hidden');
    var inp = head.querySelector('input');
    inp.value = '';
    renderList('');
  } else if(head){
    head.classList.add('hidden');
  }

  renderList('');
  el.classList.remove('hidden');
}
function closePicker(){
  var el = document.getElementById('pkMask');
  if(el) el.classList.add('hidden');
}

function loadAll(force){

  setChip('loading');
  var d = HOME_DAYS();
  return callAsync('overview', d).then(function(r){
    if(needAuth(r)) {
      jlog('WARN', 'Fetch', '登录态失效 loadAll（overview）');
      setChip('off');
      throw new Error('登录态已失效，请重新登录');
    }
    if(r.ok===false) { setChip('off'); throw new Error(errMsg(r)); }
    DATA.overview = r.data || {};
    DATA.at = Date.now();
    fillFromOverview(DATA.overview);
    // 合并进本地仓库（只存新增记录），再以仓库为准渲染
    var added = mergeIntoStore({
      sleep: Array.isArray(DATA.overview.sleep) ? DATA.overview.sleep : [],
      acts:  Array.isArray(DATA.overview.acts)  ? DATA.overview.acts  : [],
      heart: DATA.overview.heart, hrv: DATA.overview.hrv,
      stress: DATA.overview.stress, zones: DATA.overview.zones,
      perf: DATA.overview.perf, pb: DATA.overview.pb, weight: DATA.overview.weight,
      steps: DATA.overview.steps, calories: DATA.overview.calories,
      distance: DATA.overview.distance, hrstat: DATA.overview.hrstat
    });
    DATA.lastAdded = added;
    applyStoreToData();
    setChip('on');
    return DATA;
  }).catch(function(e){
    setChip('off');
    throw e;
  });
}

var ITEM_NAMES = {heart:'静息心率', sleep:'睡眠', hrv:'睡眠 HRV', stress:'压力',
  weight:'体重', zones:'心率区间', perf:'运动能力', pb:'个人纪录', acts:'运动记录'};

function fillFromOverview(o){
  // 任何一项失败（不是"真的没数据"）都记进 DATA.errors，
  // 页面上要明说"这项没取到"，不能静默变成"0 条/无"。
  DATA.errors = {};
  DATA.sleep  = Array.isArray(o.sleep) ? o.sleep : [];
  if(!DATA.sleep.length) grabErr('sleep', o.sleep);

  function grabErr(k, v){
    if(v && !Array.isArray(v) && typeof v === 'object' && v.error){
      DATA.errors[k] = String(v.error);
      return true;
    }
    return false;
  }
  DATA.heart  = (o.heart && !o.heart.error) ? o.heart : null; if(!DATA.heart) grabErr('heart', o.heart);
  DATA.hrv    = (o.hrv && !o.hrv.error) ? o.hrv : null;       if(!DATA.hrv) grabErr('hrv', o.hrv);
  DATA.stress = (o.stress && !o.stress.error) ? o.stress : null; if(!DATA.stress) grabErr('stress', o.stress);
  DATA.acts   = Array.isArray(o.acts) ? o.acts : [];         if(!DATA.acts.length) grabErr('acts', o.acts);
  DATA.zones  = (o.zones && !o.zones.error && Object.keys(o.zones).length) ? o.zones : null;
  DATA.steps    = (o.steps && !o.steps.error) ? o.steps : null;
  DATA.calories = (o.calories && !o.calories.error) ? o.calories : null;
  DATA.distance = (o.distance && !o.distance.error) ? o.distance : null;
  DATA.hrstat   = (o.hrstat && !o.hrstat.error) ? o.hrstat : null;
  if(!DATA.steps) grabErr('steps', o.steps);
  if(!DATA.calories) grabErr('calories', o.calories);
  if(!DATA.distance) grabErr('distance', o.distance);
  if(!DATA.zones) grabErr('zones', o.zones);
  DATA.perf   = (o.perf && !o.perf.error) ? o.perf : null;    if(!DATA.perf) grabErr('perf', o.perf);
  DATA.pb     = (o.pb && !o.pb.error) ? o.pb : null;         if(!DATA.pb) grabErr('pb', o.pb);
  DATA.weight = (o.weight && !o.weight.error) ? o.weight : null; if(!DATA.weight) grabErr('weight', o.weight);
}

function errBox(keys){
  if(!DATA.errors) return '';
  var hit = (keys||Object.keys(ITEM_NAMES)).filter(function(k){ return DATA.errors[k]; });
  if(!hit.length) return '';
  return '<div class="notice warn"><b>这些数据没取到：</b>' + hit.map(function(k){
    var short = (DATA.errors[k]||'').slice(0,90);
    return esc(ITEM_NAMES[k]||k) + '（' + esc(short) + '）';
  }).join('；') + '<br><span class="muted">多为登录态过期或华为改版，点「刷新」重试；仍失败请截图反馈</span></div>';
}

// ---------------- 顶栏状态 ----------------
function setChip(state){
  var c = $('#authChip'), s = $('#subline');
  if(!c) return;
  c.className = 'chip';
  if(state==='on'){ c.textContent='已登录'; c.classList.add('ok'); }
  else if(state==='loading'){ c.textContent='刷新中…'; c.classList.add('warn'); }
  else if(state==='off'){ c.textContent='点击登录'; c.classList.add('bad'); }
  else { c.textContent = has() ? '未登录' : '无原生桥'; }
  if(s){
    s.textContent = DATA.at ? ('华为运动健康 · 更新于 ' + fmtTime(DATA.at)) : '华为运动健康 · 本地数据';
  }
}
function fmtTime(ts){
  var d = new Date(ts);
  function p(n){ return n<10?'0'+n:''+n; }
  return p(d.getHours())+':'+p(d.getMinutes());
}

// ---------------- 工具：数值提取 ----------------
// 华为统计对象 {avg,max,min,count}
function statAvg(obj){
  if(!obj) return null;
  if(typeof obj.avg === 'number') return obj.avg;
  if(typeof obj.max === 'number') return obj.max;
  if(typeof obj.min === 'number') return obj.min;
  return null;
}
function statsOf(parsed, field){
  if(!parsed || !parsed.overall) return null;
  var keys = field ? [field] : Object.keys(parsed.overall);
  for(var i=0;i<keys.length;i++){
    var v = parsed.overall[keys[i]];
    if(v && (v.avg!=null || v.max!=null)) return v;
  }
  return null;
}
function dailyOf(parsed, field){
  var out = [];
  var daily = (parsed && parsed.daily) || [];
  for(var i=0;i<daily.length;i++){
    var row = daily[i];
    var val = null;
    var keys = field ? [field] : Object.keys(row);
    for(var j=0;j<keys.length;j++){
      if(keys[j]==='day') continue;
      var st = row[keys[j]];
      var v = statAvg(st);
      if(v!=null){ val = v; break; }
    }
    if(row.day) out.push({day: String(row.day).slice(4), v: val});
  }
  return out;
}
function fmtDay(d){ var s=String(d); return s.length>4 ? s.slice(4) : s; }

// 睡眠记录 value 数组 → 字段字典
function sleepVal(rec, names){
  var arr = rec.value || [];
  for(var i=0;i<arr.length;i++){
    var it = arr[i];
    if(!it || !it.fieldName) continue;
    for(var n=0;n<names.length;n++){
      if(it.fieldName === names[n]){
        var v = it.floatValue!=null?it.floatValue:
                it.doubleValue!=null?it.doubleValue:
                it.longValue!=null?it.longValue:
                it.integerValue!=null?it.integerValue:null;
        return v;
      }
    }
  }
  return null;
}
function isNap(rec){
  var st = sleepVal(rec, ['sleep_type','sleepType']);
  if(st != null && st !== 1) return true;
  var t = sleepVal(rec, ['all_sleep_time','allSleepTime']);
  return t != null && t < 180;
}
function nsToDate(ns){
  // 统一走 toDate，避免睡眠/运动两套时间换算口径不一致
  return typeof toDate === 'function' ? toDate(ns) : null;
}
function pad(n){ return n<10?'0'+n:''+n; }

// 把一条睡眠记录规范成评分输入
function normSleep(rec){
  if(!rec) return null;
  var total = sleepVal(rec, ['all_sleep_time','allSleepTime']);
  var score = sleepVal(rec, ['sleep_score','sleepScore']);
  var deep  = sleepVal(rec, ['deep_sleep_time','deepSleepTime']);
  var light = sleepVal(rec, ['light_sleep_time','lightSleepTime']);
  var rem   = sleepVal(rec, ['dream_time','dreamTime']);
  var awake = sleepVal(rec, ['awake_time','awakeTime']);
  var lat   = sleepVal(rec, ['sleep_latency','sleepLatency']);
  var wc    = sleepVal(rec, ['wakeup_count','wakeupCount']);
  var eff   = sleepVal(rec, ['sleep_efficiency','sleepEfficiency','efficiency']);
  var st = nsToDate(rec.startTime), en = nsToDate(rec.endTime);
  var t = { totalMin:null, deepMin:null, lightMin:null, remMin:null, awakeMin:null,
            latencyMin:null, wakeupCount:null, eff:null, hwScore:null,
            start:null, end:null, nap:false };
  if(total!=null) t.totalMin = total;
  if(deep!=null) t.deepMin = deep;
  if(light!=null) t.lightMin = light;
  if(rem!=null) t.remMin = rem;
  if(awake!=null) t.awakeMin = awake;
  if(lat!=null) t.latencyMin = lat;
  if(wc!=null) t.wakeupCount = wc;
  if(score!=null) t.hwScore = score;
  // 效率缺失时用「在床时长 vs 睡着时长」近似
  if(eff==null && st && en && total) {
    var inBed = (en.getTime()-st.getTime())/60000;
    if(inBed>0) eff = Math.max(0, Math.min(100, total/inBed*100));
  }
  if(eff!=null) t.eff = eff;
  if(st) t.start = st;
  if(en) t.end = en;
  t.nap = isNap(rec);
  return t;
}

// ---------------- 视图片段 ----------------
function metric(label, value, unit, cap, tone){
  var cls = tone ? ' tone-'+tone : '';
  return '<div class="metric"><div class="label">'+esc(label)+'</div>'+
    '<div class="value'+cls+'">'+esc(value)+(unit?'<small>'+esc(unit)+'</small>':'')+'</div>'+
    (cap?'<div class="cap">'+esc(cap)+'</div>':'')+'</div>';
}
function ringSvg(o){ return (window.HChart && HChart.ring) ? HChart.ring(o) : ''; }

// ---------------- 指标计算（评分） ----------------
/**
 * 睡眠评分的唯一取值口径——总览/睡眠页/详情页都必须用这个。
 * 之前总览用 hwSleep（华为分）、睡眠页用 sleepScore.score（自研分），
 * 同一份数据两处显示 80 和 85，用户看到就是不一致。
 *
 * 口径：有华为官方分就用华为的（用户以华为为准），
 *       没有才退回自研分，并在界面上标明来源。
 */
function sleepScoreOf(m){
  if(!m) return { score:null, source:null, hw:null, own:null };
  var hw = (m.hwSleep != null) ? m.hwSleep : null;
  var own = (m.sleepScore && m.sleepScore.score != null) ? m.sleepScore.score : null;
  return {
    score: (hw != null) ? hw : own,
    source: (hw != null) ? 'huawei' : (own != null ? 'own' : null),
    hw: hw,
    own: own
  };
}

function computeMetrics(){
  var out = {sleepScore:null, sleepGrade:null, readiness:null, readyGrade:null,
             battery:null, rhr:null, rhrBase:null, rhrTrend:null, hrv:null, hrvBase:null,
             hwSleep:null, hwEff:null, deep:null, rem:null, total:null, latency:null,
             naps:0, nights:0, stages:null};
  var recs = DATA.sleep.filter(function(r){ return !isNap(r); });
  out.nights = recs.length;
  out.naps = DATA.sleep.length - recs.length;

  if(recs.length){
    var last = normSleep(recs[recs.length-1]);
    out.total = last.totalMin;
    out.hwEff = last.eff;
    out.deep = last.deepMin; out.rem = last.remMin; out.latency = last.latencyMin;
    out.hwSleep = last.hwScore;
    out.stages = last;
  }

  // HRV 基线：从 7/30 天的按天明细取（若只有条数则用不上）
  var hrvDays = DATA.hrv ? dailyOf(DATA.hrv) : [];
  var hrvVals = hrvDays.map(function(x){ return x.v; }).filter(function(v){ return v!=null && v>0; });
  var base = (window.HScore && HScore.hrvBaseline) ? HScore.hrvBaseline(hrvVals) : null;
  var lastHrv = hrvVals.length ? hrvVals[hrvVals.length-1] : null;
  out.hrv = lastHrv;
  out.hrvBase = base;

  // 静息心率：最近一天 + 基线
  var hrDays = DATA.heart ? dailyOf(DATA.heart) : [];
  var hrVals = hrDays.map(function(x){ return x.v; }).filter(function(v){ return v!=null; });
  out.rhr = hrVals.length ? hrVals[hrVals.length-1] : statAvg(statsOf(DATA.heart));
  out.rhrBase = hrVals.length > 3 ? HScore.median(hrVals) : out.rhr;

  // 睡眠评分
  var sleepInput = null;
  if(recs.length){
    var l = normSleep(recs[recs.length-1]);
    sleepInput = {totalMin:l.totalMin, eff:l.eff, deepMin:l.deepMin, lightMin:l.lightMin,
                  remMin:l.remMin, latencyMin:l.latencyMin, wakeupCount:l.wakeupCount,
                  hrv:lastHrv, hrvMu:base?base.mu:null, hrvSd:base?base.sd:null};
  }
  out.sleepScore = (window.HScore && HScore.sleepScore) ? HScore.sleepScore(sleepInput) : null;
  if(out.sleepScore && out.sleepScore.score!=null) out.sleepGrade = out.sleepScore.grade;

  // 准备度：除 HRV / 静息心率 / 睡眠外，再纳入压力与近期训练负荷
  var curStress = null;
  if(DATA.stress){
    var stD = dailyOf(DATA.stress).filter(function(x){ return x.v != null; });
    if(stD.length) curStress = stD[stD.length - 1].v;
  }
  // 近期训练负荷比：近 3 天日均训练时长 ÷ 更长期日均
  // ⚠️ 边界：不能简单用「近 21 天总时长 ÷ 21」——
  //    新用户只有 2 天数据时，除以 21 会把日均压得很低，
  //    负荷比虚高数倍，误判成「训练过量」并把准备度打低。
  //    改为按「实际有数据的天数跨度」做分母。
  var loadRatio = null;
  if(DATA.acts && DATA.acts.length){
    var nowMs = Date.now();
    var dur3 = 0, durLong = 0, oldest = null;
    DATA.acts.forEach(function(a){
      var n = normAct(a);
      if(!n.start) return;
      var t = n.start.getTime();
      var age = (nowMs - t) / 86400e3;
      var mins = n.activeMs ? n.activeMs / 60000 : 0;
      if(mins <= 0) return;
      if(age <= 21){
        durLong += mins;
        if(oldest == null || t < oldest) oldest = t;
      }
      if(age <= 3) dur3 += mins;
    });
    if(oldest != null && durLong > 0){
      // 分母 = 从最早那条记录到现在，最少按 3 天算（避免刚练一次就比值爆表）
      var spanDays = Math.max(3, Math.min(21, (nowMs - oldest) / 86400e3));
      var dailyLong = durLong / spanDays;
      if(dailyLong > 0) loadRatio = (dur3 / Math.min(3, spanDays)) / dailyLong;
    }
  }

  out.readiness = (window.HScore && HScore.readiness) ? HScore.readiness({
    hrv:lastHrv, hrvBase:base, rhr:out.rhr, rhrBase:out.rhrBase,
    sleepScore: out.sleepScore ? out.sleepScore.score : null,
    sleepMin: (sleepInput && sleepInput.totalMin) || null,
    stress: curStress,
    loadRatio: loadRatio
  }) : null;
  out.stressNow = curStress;
  out.loadRatio = loadRatio;
  if(out.readiness && out.readiness.score!=null) out.readyGrade = out.readiness.grade;

  // 已停用的电量模型（准备度已覆盖同一用途，这里保留计算但不再展示）
  var hrvRatio = 1;
  if(lastHrv && base && base.median) hrvRatio = lastHrv/base.median;
  var awakeHours = 16;
  if(recs.length){
    var lastSleep = normSleep(recs[recs.length-1]);
    if(lastSleep && lastSleep.end){
      var ah = (Date.now() - lastSleep.end.getTime()) / 3600000;
      if(isFinite(ah) && ah > 0) awakeHours = Math.min(ah, 18);
      else if(isFinite(ah) && ah <= 0) awakeHours = 0;   // 时钟误差/未到结束点：按刚睡醒算
      else awakeHours = 16;                              // 拿不到时间：按一天末段保守算
    }
  }
  out.awakeHours = Math.round(awakeHours * 10) / 10;
  out.battery = (window.HScore && HScore.bodyBattery) ? HScore.bodyBattery({
    sleepHours: out.total?out.total/60:null,
    sleepScore: out.sleepScore?out.sleepScore.score:null,
    hrvRatio: hrvRatio, awakeHours: awakeHours, activeMin: 0, prev: 50
  }) : null;

  // 心率趋势
  out.rhrTrend = (window.HScore && HScore.rhrTrend) ? HScore.rhrTrend(out.rhr, out.rhrBase) : null;
  return out;
}

function toneOfScale(v){
  // condition/fitness 量纲未知（可能是 0-100 也可能是系数）；
  // 绝对值 < 10 时不按 0-100 分级着色，避免 1.05 被误标红
  if(v==null || !isFinite(Number(v))) return '';
  if(Math.abs(Number(v)) < 10) return '';
  return toneOf(Number(v));
}
function toneOf(score){
  if(score==null) return '';
  if(score>=80) return 'good';
  if(score>=65) return 'warn';
  return 'bad';
}
function toneOfGrade(g){ return g ? g.tone : ''; }

/* ============ 页面渲染 ============ */

/** 安全取图标：icons.js 未加载时回退到 emoji，避免整页崩 */
function iconOf(code, opt, fallback){
  try{
    if(window.HIcon && HIcon.get) return HIcon.get(code, opt || {});
  }catch(e){}
  return '<span style="font-size:' + ((opt && opt.size) || 18) + 'px">' + (fallback || '🏅') + '</span>';
}
function toneOf(code, fallback){
  try{ if(window.HIcon && HIcon.tone) return HIcon.tone(code); }catch(e){}
  return fallback || '#FF7A45';
}

function renderHome(m){
  var host = $('#homeBody'); if(!host) return;
  var h = [];

  // ---------- Hero：三环（睡眠 / 准备度 / 今日活动量） ----------
  var sScore = sleepScoreOf(m);
  var sleepV = sScore.score;
  var readyV = m.readiness ? m.readiness.score : null;

  // 今日活动量（相对 10000 步 / 60 分钟运动，取达成率最高的一项）
  var dnow0 = new Date();
  var todayActs0 = (DATA.acts || []).filter(function(a){
    var n = normAct(a);
    return n.start && n.start.getFullYear() === dnow0.getFullYear()
      && n.start.getMonth() === dnow0.getMonth() && n.start.getDate() === dnow0.getDate();
  });
  var tMin0 = todayActs0.reduce(function(acc,a){
    var n = normAct(a); return acc + (n.activeMs ? n.activeMs/60000 : 0);
  }, 0);
  var tKm0 = todayActs0.reduce(function(acc,a){
    var n = normAct(a); return acc + (n.distance ? n.distance/1000 : 0);
  }, 0);
  h.push('<div class="hero">');
  h.push('<div class="hero-rings">');
  var trio = [
    {name:'睡眠评分', v:sleepV, ring:'#B98BFF', click:'sleep'},
    {name:'准备度', v:readyV, ring:'#4CC2FF', click:'readiness'}
  ];
  trio.forEach(function(t){
    var act = (t.click === 'readiness') ? 'openReadiness()' : ('go(\'' + t.click + '\')');
    h.push('<div class="hr" onclick="' + act + '">');
    h.push(ringSvg({value: t.v == null ? 0 : t.v, max: 100, color: t.ring, size: 84}));
    h.push('<div class="hr-n">' + esc(t.name) + '</div>');
    h.push('</div>');
  });
  h.push('</div>');

  // 三块数字摘要
  h.push('<div class="hero-sum">');
  h.push('<div class="hs"><div class="hs-l"><i style="background:#B98BFF"></i>睡眠</div>' +
    '<div class="hs-v">' + (m.total != null ? (Math.floor(m.total/60) + '<small>h</small>' + pad(m.total%60) + '<small>m</small>') : '—') + '</div>' +
    '<div class="hs-s">' + (sleepV != null ? ('评分 ' + sleepV) : '无数据') + '</div></div>');
  h.push('<div class="hs"><div class="hs-l"><i style="background:#4CC2FF"></i>静息心率</div>' +
    '<div class="hs-v">' + (m.rhr != null ? (Math.round(m.rhr) + '<small>bpm</small>') : '—') + '</div>' +
    '<div class="hs-s">' + (m.rhrTrend && m.rhrTrend.text ? esc(m.rhrTrend.text) : '基线') + '</div></div>');
  var todayCal0 = todayActs0.reduce(function(acc,a){
    var n = normAct(a); return acc + (n.calories ? Number(n.calories) : 0);
  }, 0);
  h.push('<div class="hs"><div class="hs-l"><i style="background:#FF7A45"></i>今日运动</div>' +
    '<div class="hs-v">' + (todayActs0.length ? (Math.round(tMin0) + '<small>分钟</small>') : '—') + '</div>' +
    '<div class="hs-s">' + (todayActs0.length
      ? (fmtNum(tKm0,1) + ' 公里 · ' + Math.round(todayCal0) + ' 千卡')
      : '还没运动') + '</div></div>');
  h.push('</div>');
  h.push('</div>');

  // 准备度解释
  if(m.readiness && m.readiness.score!=null){
    var rd = m.readiness;
    h.push('<div class="section" style="padding-top:0"><div class="card" style="padding:12px" onclick="openReadiness()">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<div style="flex:1;font-size:12.5px;color:var(--tx2);line-height:1.65">' +
        '<b style="color:var(--tx)">准备度 ' + m.readiness.score + '</b> = 夜间 HRV 相对你的个人基线 + ' +
        '静息心率偏离 + 昨晚睡眠分，衡量「今天适合练多狠」。</div>' +
        '<span style="color:var(--tx3);font-size:16px;flex:none">›</span>' +
      '</div>' +
      (rd.reasons && rd.reasons.length ?
        '<div class="muted" style="margin-top:7px;font-size:11.5px">' + rd.reasons.map(esc).join('；') + '</div>' : '') +
      '<div style="margin-top:8px;font-size:11.5px;color:var(--brand)">点开看是怎么算的 →</div>' +
      '</div></div>');
  }

  // 关键指标
  h.push('<div class="section"><h2>今日关键指标</h2><div class="grid3">');
  var rhrCap = m.rhrTrend ? m.rhrTrend.text : '';
  h.push(metric('静息心率', m.rhr==null?'—':Math.round(m.rhr), 'bpm', rhrCap, m.rhrTrend?m.rhrTrend.tone:'blue'));
  h.push(metric('睡眠 HRV', m.hrv==null?'—':Math.round(m.hrv), 'ms', '夜间平均', m.hrv==null?'':(m.hrv>45?'good':'warn')));
  h.push(metric('昨晚总睡', m.total==null?'—':Math.round(m.total/60*10)/10, '小时',
      m.hwEff!=null?('效率 '+Math.round(m.hwEff)+'%'):'数据不全', m.total&&m.total>=420?'good':(m.total&&m.total<330?'bad':'')));
  h.push('</div></div>');

  // 睡眠分构成（新算法 parts 每项是 {score, weight, value}）
  if(m.sleepScore && m.sleepScore.parts){
    h.push('<div class="section"><h2>睡眠评分构成<span class="hint">满分 100</span></h2><div class="card">');
    var p = m.sleepScore.parts;
    var num = function(x){ return (x && typeof x === 'object') ? (x.score != null ? x.score : null) : x; };
    var bars = [
      {label:'时长（权重 40）', v:num(p.duration), max:40, color:'#B98BFF',
       detail: (p.duration && p.duration.value) || ''},
      {label:'睡眠质量（权重 40）', v:num(p.quality), max:40, color:'#4CC2FF',
       detail: [
         p.eff ? ('效率 ' + p.eff.value + '（' + p.eff.score + '）') : null,
         p.deep ? ('深睡 ' + p.deep.value + '（' + p.deep.score + '）') : null,
         p.rem ? ('REM ' + p.rem.value + '（' + p.rem.score + '）') : null,
         p.wake ? ('夜醒 ' + p.wake.value + '（' + p.wake.score + '）') : null
       ].filter(Boolean).join(' · ')},
      {label:'夜间 HRV（权重 20）', v:num(p.hrv), max:20, color:'#3EE0A0',
       detail: (p.hrv ? (p.hrv.value + '（' + p.hrv.score + '）') : '无数据，不计入')}
    ];
    bars.forEach(function(b){
      if(b.v == null){
        h.push('<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:12px">'+
          '<span style="color:var(--tx2)">'+esc(b.label)+'</span><b style="color:var(--tx3)">无数据</b></div></div>');
        return;
      }
      var pct = Math.round(b.v / b.max * 100);
      h.push('<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:12px">'+
        '<span style="color:var(--tx2)">'+esc(b.label)+'</span><b>'+b.v+' / '+b.max+'</b></div>'+
        '<div class="progress" style="margin-top:5px"><i style="width:'+pct+'%;background:'+b.color+'"></i></div>'+
        (b.detail ? '<div class="muted" style="font-size:10.5px;margin-top:3px">'+esc(b.detail)+'</div>' : '') +
        '</div>');
    });
    if(m.sleepScore.reasons && m.sleepScore.reasons.length){
      h.push('<div class="notice" style="margin:10px 0 0"><b>为什么是这个分：</b><br>' +
        m.sleepScore.reasons.map(esc).join('<br>')+'</div>');
    }
    h.push('</div></div>');
  }

  // ---------- 今日活动：从今天的运动记录汇总 ----------
  // 说明：华为训练营没有「全天步数/热量/距离」接口（continuous.* 只出现在
  // 单次运动的 dataSummary 里），所以这里按今天的实际运动记录汇总，数据真实可核对。
  var dnow = new Date();
  var todayActs = (DATA.acts || []).filter(function(a){
    var n = normAct(a);
    return n.start && n.start.getFullYear() === dnow.getFullYear()
      && n.start.getMonth() === dnow.getMonth() && n.start.getDate() === dnow.getDate();
  });
  // 睡眠 7 晚图表
  var recs = DATA.sleep.filter(function(r){ return !isNap(r); });  // 睡眠 7 晚图表
  var recs = DATA.sleep.filter(function(r){ return !isNap(r); });  // 睡眠 7 晚图表
  var recs = DATA.sleep.filter(function(r){ return !isNap(r); });
  if(recs.length > 1){
    var labs=[], deep=[], light=[], rem=[], awake=[];
    recs.slice(-7).forEach(function(r){
      var t = mergedNight(r);              // 含早晨回笼觉，和睡眠页口径一致
      labs.push(t.start? (pad(t.start.getMonth()+1)+'-'+pad(t.start.getDate())) : '');
      var toH = function(min){ return Math.round((min||0)/6)/10; };
      deep.push(toH(t.deepMin));
      light.push(toH(t.lightMin));
      rem.push(toH(t.remMin));
      awake.push(toH(t.awakeMin));
    });
    h.push('<div class="section"><h2>近 7 晚睡眠结构<span class="hint">单位：小时</span></h2><div class="card">');
    if(window.HChart && HChart.stackedBar){
      h.push(HChart.stackedBar({labels:labs, height:168, unit:'h', series:[
        {name:'深睡', values:deep}, {name:'浅睡', values:light},
        {name:'REM', values:rem}, {name:'清醒', values:awake}
      ]}));
      h.push('<div class="legend"><span><i style="background:#4CC2FF"></i>深睡</span>'+
             '<span><i style="background:#7C6CFF"></i>浅睡</span>'+
             '<span><i style="background:#3DDC97"></i>REM</span>'+
             '<span><i style="background:#FFB454"></i>清醒</span></div>');
    }
    h.push('</div></div>');
  }

  // 心率趋势图
  var hrDaily = DATA.heart ? dailyOf(DATA.heart) : [];
  var hrPoints = hrDaily.filter(function(x){ return x.v!=null; });
  if(hrPoints.length > 1){
    h.push('<div class="section"><h2>静息心率趋势</h2><div class="card">');
    if(window.HChart && HChart.line){
      h.push(HChart.line({
        labels: hrPoints.map(function(x){ return x.day; }), height:150, unit:'bpm',
        series:[{name:'静息心率', values: hrPoints.map(function(x){ return Math.round(x.v); })}],
        reference: (m.rhrBase!=null)?{value:Math.round(m.rhrBase), label:'基线'}:null
      }));
    }
    h.push('</div></div>');
  }

  // 全天心率（异步；云端没给就不显示）
  h.push('<div id="dayHrBox"></div>');

  // 压力趋势（接口已取，之前没展示）
  var stDaily = DATA.stress ? dailyOf(DATA.stress) : [];
  var stPts = stDaily.filter(function(x){ return x.v!=null; });
  if(stPts.length > 1){
    h.push('<div class="section"><h2>压力趋势<span class="hint">0-100</span></h2><div class="card">');
    if(window.HChart && HChart.line){
      h.push(HChart.line({
        labels: stPts.map(function(x){ return x.day; }), height:140, unit:'',
        series:[{name:'压力', values: stPts.map(function(x){ return Math.round(x.v); })}],
        reference:{value:60, label:'偏高'}
      }));
      h.push('<div class="muted" style="margin-top:6px">华为压力分：数值越高压力越大，60 以上算偏高</div>');
    }
    h.push('</div></div>');
  }

  // 体重（接口已取，之前没展示）
  var wtDaily = DATA.weight ? dailyOf(DATA.weight) : [];
  var wtPts = wtDaily.filter(function(x){ return x.v!=null; });
  if(wtPts.length){
    var lastWt = wtPts[wtPts.length-1];
    h.push('<div class="section"><h2>体重</h2><div class="card">');
    h.push('<div class="grid3">');
    h.push(metric('最近', (Math.round(lastWt.v*10)/10), 'kg', lastWt.day ? (lastWt.day+' 更新') : '', 'blue'));
    var wtVals = wtPts.map(function(x){ return x.v; });
    h.push(metric('区间均', (Math.round(HScore.median(wtVals)*10)/10), 'kg', wtPts.length+' 个记录日', ''));
    var firstWt = wtPts[0];
    var delta = Math.round((lastWt.v - firstWt.v)*10)/10;
    h.push(metric('变化', (delta>0?'+':'')+delta, 'kg', '区间内', delta>0?'warn':(delta<0?'good':'')));
    h.push('</div></div></div>');
  }

  h.push(errBox());

  // 近期运动
  if(DATA.acts.length){
    h.push('<div class="section"><h2>近期运动<span class="hint">点进看详情</span></h2><div class="card">');
    h.push(DATA.acts.slice(0,3).map(actCardHTML).join(''));
    h.push('</div></div>');
  }

  if(!m.sleepScore && !DATA.acts.length && m.rhr==null){
    h.push('<div class="empty"><div class="big">⌚</div>还没有数据<br><span class="muted">确认已戴表并同步到华为运动健康</span></div>');
  }
  host.innerHTML = h.join('');
  loadDayHeartRate();
  loadWeather().then(renderWeatherChip);

}

/* ---------- 日期/时间助手 ---------- */
var WD = ['周日','周一','周二','周三','周四','周五','周六'];
function mdDate(d){ return d ? ((d.getMonth()+1)+'月'+d.getDate()+'日') : ''; }
function hm(d){ return d ? (pad(d.getHours())+':'+pad(d.getMinutes())) : ''; }
function dateMd(d){ return d ? (pad(d.getMonth()+1)+'-'+pad(d.getDate())) : ''; }

function num2(v){ var n = Number(v); return isFinite(n)&&n?n:0; }
function fmtDist(m){
  if(m >= 1000) return (Math.round(m/100)/10)+' 公里';
  return Math.round(m)+' 米';
}
/* ---------- 运动记录解析（真实结构：activitySummary.dataSummary）----------
 * 华为 activityRecord:query 的每条记录：
 *   { activityType: 90, startTime: ms, endTime: ms, activeTime: ms,
 *     activitySummary: { paceSummary:{avgPace,bestPace,paceMap,partTimeMap},
 *                        performanceSummary:{vo2Max,recoveryTime,loadPeak,
 *                          heartRateZoneStatistics:{mAerobicBaseThreshold,...}},
 *                        dataSummary:[ {dataTypeName, value:[{fieldName,...}]} ] } }
 * 关键：**距离/心率/步数/海拔都在 dataSummary 数组里，不在顶层**。
 * 之前直接读 a.distance / a.avgHeartRate 全是 undefined —— 这就是指标全空、
 * 只能显示"类型 79"的根因。
 */
var DT = {
  distance:  'com.huawei.continuous.distance.total',
  heartRate: 'com.huawei.continuous.heart_rate.statistics',
  exHeartRate:'com.huawei.continuous.exercise_heart_rate.statistics',
  caloriesBs:'com.huawei.resting_calories.statistics',
  calories:  'com.huawei.continuous.calories.burnt.total',
  steps:     'com.huawei.continuous.steps.total',
  stepsRate: 'com.huawei.continuous.steps.rate.statistics',
  altitude:  'com.huawei.continuous.altitude.statistics',
  speed:     'com.huawei.continuous.speed.statistics'
};

/** 从 value:[{fieldName, floatValue|integerValue|longValue}] 取字段 */
function pickField(values, name){
  if(!values) return null;
  for(var i=0;i<values.length;i++){
    var it = values[i];
    if(!it || it.fieldName !== name) continue;
    if(it.floatValue!=null) return Number(it.floatValue);
    if(it.integerValue!=null) return Number(it.integerValue);
    if(it.longValue!=null) return Number(it.longValue);
    if(it.doubleValue!=null) return Number(it.doubleValue);
    if(it.stringValue!=null) return it.stringValue;
  }
  return null;
}

/** 任意时间戳 → Date。自动识别 秒 / 毫秒 / 微秒 / 纳秒；无法识别返回 null。 */
function toDate(v){
  if(v==null) return null;
  var n = Number(v);
  if(!isFinite(n) || n <= 0) return null;
  if(n > 1e17) n = n / 1e6;         // 纳秒（睡眠明细、旧数据）
  else if(n > 1e14) n = n / 1e3;    // 微秒
  else if(n < 1e11) n = n * 1000;   // 秒
  var d = new Date(Math.round(n));
  return isNaN(d.getTime()) ? null : d;
}

/** 把一条运动记录规范化成扁平指标对象 */
function normAct(a){
  var out = {
    type: num2(a.activityType), start: null, end: null, activeMs: num2(a.activeTime),
    distance: null, avgHr: null, maxHr: null, minHr: null,
    calories: null, caloriesBase: null, steps: null, stepsRate: null,
    ascent: null, descent: null, altMax: null, altMin: null,
    avgSpeed: null, maxSpeed: null,
    avgPace: null, bestPace: null, paceMap: null,
    vo2Max: null, recoveryTime: null, loadPeak: null, zones: null,
    device: null
  };
  // 时间口径兼容：运动记录本体是**毫秒**，但要能容忍纳秒/微秒/秒
  // （旧数据、别的接口、或华为改变口径时不至于渲染出 NaN月NaN日）
  out.start = toDate(a.startTime);
  out.end = toDate(a.endTime);
  if(!out.start && out.end) out.start = out.end;
  if(!out.end && out.start) out.end = out.start;

  var sum = a.activitySummary || {};
  // 距离/心率/步数… 全在 dataSummary
  var ds = sum.dataSummary || [];
  for(var i=0;i<ds.length;i++){
    var item = ds[i];
    if(!item || !item.dataTypeName) continue;
    var v = item.value, dn = String(item.dataTypeName);
    if(dn === DT.distance){ out.distance = pickField(v,'distance'); }
    else if(dn === DT.heartRate || dn === DT.exHeartRate){
      if(out.avgHr == null) out.avgHr = pickField(v,'avg');
      if(out.maxHr == null) out.maxHr = pickField(v,'max');
      if(out.minHr == null) out.minHr = pickField(v,'min');
    }
    else if(dn === DT.calories) out.calories = pickField(v,'calories_total');
    else if(dn === DT.caloriesBs) out.caloriesBase = pickField(v,'totalCalories');
    else if(dn === DT.steps){
      out.steps = pickField(v,'steps');
      out.stepsDuration = pickField(v,'duration');
    }
    else if(dn === DT.stepsRate){
      out.stepsRate = pickField(v,'avg');
      out.stepsRateMax = pickField(v,'max');
    }
    else if(dn === DT.altitude){
      out.altMax = pickField(v,'max');
      out.altMin = pickField(v,'min');
      out.ascent = pickField(v,'ascent_total');
      out.descent = pickField(v,'descent_total');
    }
    else if(dn === DT.speed){
      out.avgSpeed = pickField(v,'avg');
      out.maxSpeed = pickField(v,'max');
    }
  }

  // 配速 / 性能
  var ps = sum.paceSummary || {};
  if(ps.avgPace) out.avgPace = Number(ps.avgPace);
  if(ps.bestPace) out.bestPace = Number(ps.bestPace);
  if(ps.paceMap && Object.keys(ps.paceMap).length) out.paceMap = ps.paceMap;
  if(ps.partTimeMap && Object.keys(ps.partTimeMap).length) out.partTimeMap = ps.partTimeMap;

  var pf = sum.performanceSummary || {};
  if(pf.vo2Max) out.vo2Max = Number(pf.vo2Max);
  if(pf.recoveryTime) out.recoveryTime = Number(pf.recoveryTime);
  if(pf.loadPeak) out.loadPeak = Number(pf.loadPeak);
  if(pf.aerobicTrainingStress) out.aerobicStress = Number(pf.aerobicTrainingStress);
  var hz = pf.heartRateZoneStatistics;
  if(hz && typeof hz === 'object'){
    var any = false, zs = [];
    var ZN = [['mAerobicBaseThreshold','有氧基础'],['mAerobicAdvanceThreshold','有氧进阶'],
              ['mLacticAcidThreshold','乳酸阈'],['mAnaerobicBaseThreshold','无氧基础'],
              ['mAnaerobicAdvanceThreshold','无氧进阶']];
    ZN.forEach(function(z){
      var sec = Number(hz[z[0]] || 0);
      if(sec > 0){ any = true; zs.push({name:z[1], sec:sec}); }
    });
    if(any) out.zones = zs;
  }
  if(a.deviceInfo && a.deviceInfo.modelNum) out.device = String(a.deviceInfo.modelNum);

  // 距离缺失但有配速时用速度×时长兜底
  if(out.distance == null && out.avgSpeed && out.activeMs){
    out.distance = out.avgSpeed * (out.activeMs/1000);
  }
  return out;
}

/* ---------- 运动类型识别（华为官方对照表）----------
 * 来源：华为开发者联盟《Activity Type Constants》官方文档
 * https://developer.huawei.com/consumer/en/doc/HMS-Plugin-Guides-V1/activity-type-constants-0000001052742199-V1
 * 关键验证（用户真实数据）：
 *   56 = running 跑步（10.34km / 147bpm / 1:15:59）
 *   79 = strength_training 力量训练（19:31 / 84bpm / 无距离）
 *   90 = walking 步行（2.17km / 10'16"）
 * 表外编号不猜，显示"其他运动 + 编号"。
 */
var ACT_TABLE = {
  0:{c:"unknown", n:"未知运动", i:"❓"},
  1:{c:"aerobics", n:"有氧操", i:"🤸"},
  2:{c:"archery", n:"射箭", i:"🏹"},
  3:{c:"badminton", n:"羽毛球", i:"🏸"},
  4:{c:"baseball", n:"棒球", i:"⚾"},
  5:{c:"basketball", n:"篮球", i:"🏀"},
  6:{c:"biathlon", n:"冬季两项", i:"🎿"},
  7:{c:"boxing", n:"拳击", i:"🥊"},
  8:{c:"calisthenics", n:"体操", i:"🤸"},
  9:{c:"circuit_training", n:"循环训练", i:"🔄"},
  10:{c:"cricket", n:"板球", i:"🏏"},
  11:{c:"crossfit", n:"CrossFit", i:"💪"},
  12:{c:"curling", n:"冰壶", i:"🥌"},
  13:{c:"cycling", n:"骑行", i:"🚴"},
  14:{c:"dancing", n:"舞蹈", i:"💃"},
  15:{c:"diving", n:"跳水", i:"🤿"},
  16:{c:"elevator", n:"电梯", i:"🛗"},
  17:{c:"elliptical", n:"椭圆机", i:"🏃"},
  18:{c:"ergometer", n:"划船测功仪", i:"🚣"},
  19:{c:"escalator", n:"扶梯", i:"🛗"},
  20:{c:"fencing", n:"击剑", i:"🤺"},
  21:{c:"football.american", n:"美式橄榄球", i:"🏈"},
  22:{c:"football.australian", n:"澳式橄榄球", i:"🏉"},
  23:{c:"football.soccer", n:"足球", i:"⚽"},
  24:{c:"flying_disc", n:"飞盘", i:"🥏"},
  25:{c:"gardening", n:"园艺", i:"🌱"},
  26:{c:"golf", n:"高尔夫", i:"⛳"},
  27:{c:"gymnastics", n:"体操", i:"🤸"},
  28:{c:"handball", n:"手球", i:"🤾"},
  29:{c:"interval_training.high_intensity", n:"高强度间歇", i:"🔥"},
  30:{c:"hiking", n:"徒步", i:"🥾"},
  31:{c:"hockey", n:"曲棍球", i:"🏑"},
  32:{c:"horse_riding", n:"骑马", i:"🏇"},
  33:{c:"housework", n:"家务", i:"🧹"},
  34:{c:"ice_skating", n:"滑冰", i:"⛸️"},
  35:{c:"in_vehicle", n:"乘车", i:"🚗"},
  36:{c:"interval_training", n:"间歇训练", i:"⏱️"},
  37:{c:"jumping_rope", n:"跳绳", i:"🪢"},
  38:{c:"kayaking", n:"皮划艇", i:"🛶"},
  39:{c:"kettlebell_training", n:"壶铃", i:"🏋️"},
  40:{c:"kickboxing", n:"自由搏击", i:"🥊"},
  41:{c:"kitesurfing", n:"风筝冲浪", i:"🪁"},
  42:{c:"martial_arts", n:"武术", i:"🥋"},
  43:{c:"martial_arts.mixed", n:"综合格斗", i:"🥋"},
  44:{c:"meditation", n:"冥想", i:"🧘"},
  45:{c:"on_foot", n:"步行", i:"🚶"},
  46:{c:"other", n:"其他运动", i:"🏅"},
  47:{c:"p90x", n:"P90X", i:"💪"},
  48:{c:"paragliding", n:"滑翔伞", i:"🪂"},
  49:{c:"pilates", n:"普拉提", i:"🧘"},
  50:{c:"polo", n:"马球", i:"🐎"},
  51:{c:"racquetball", n:"壁球", i:"🎾"},
  52:{c:"rock_climbing", n:"攀岩", i:"🧗"},
  53:{c:"rowing", n:"划船", i:"🚣"},
  54:{c:"rowing.machine", n:"划船机", i:"🚣"},
  55:{c:"rugby", n:"橄榄球", i:"🏉"},
  56:{c:"running", n:"跑步", i:"🏃"},
  57:{c:"running.machine", n:"跑步机", i:"🏃"},
  58:{c:"sailing", n:"帆船", i:"⛵"},
  59:{c:"scuba_diving", n:"水肺潜水", i:"🤿"},
  60:{c:"scooter_riding", n:"滑板车", i:"🛴"},
  61:{c:"skateboarding", n:"滑板", i:"🛹"},
  62:{c:"skating", n:"溜冰", i:"⛸️"},
  63:{c:"skiing", n:"滑雪", i:"⛷️"},
  64:{c:"sledding", n:"雪橇", i:"🛷"},
  65:{c:"sleep", n:"睡眠", i:"😴"},
  70:{c:"snowboarding", n:"单板滑雪", i:"🏂"},
  71:{c:"snowmobile", n:"雪地摩托", i:"🛷"},
  72:{c:"snowshoeing", n:"雪地徒步", i:"🥾"},
  73:{c:"softball", n:"垒球", i:"🥎"},
  74:{c:"squash", n:"壁球", i:"🎾"},
  75:{c:"stair_climbing", n:"爬楼", i:"🪜"},
  76:{c:"stair_climbing.machine", n:"登山机", i:"🪜"},
  77:{c:"standup_paddleboarding", n:"站立桨板", i:"🏄"},
  78:{c:"still", n:"静止", i:"🧍"},
  79:{c:"strength_training", n:"力量训练", i:"🏋️"},
  80:{c:"surfing", n:"冲浪", i:"🏄"},
  81:{c:"swimming", n:"游泳", i:"🏊"},
  82:{c:"swimming.open_water", n:"开放水域游泳", i:"🏊"},
  83:{c:"swimming.pool", n:"泳池游泳", i:"🏊"},
  84:{c:"table_tennis", n:"乒乓球", i:"🏓"},
  85:{c:"team_sports", n:"团队运动", i:"👥"},
  86:{c:"tennis", n:"网球", i:"🎾"},
  87:{c:"tilting", n:"倾斜", i:"📐"},
  88:{c:"volleyball", n:"排球", i:"🏐"},
  89:{c:"wakeboarding", n:"尾波滑水", i:"🏄"},
  90:{c:"walking", n:"步行", i:"🚶"},
  91:{c:"water_polo", n:"水球", i:"🤽"},
  92:{c:"weightlifting", n:"举重", i:"🏋️"},
  93:{c:"wheelchair", n:"轮椅", i:"♿"},
  94:{c:"windsurfing", n:"帆板", i:"🏄"},
  95:{c:"yoga", n:"瑜伽", i:"🧘"},
  96:{c:"zumba", n:"尊巴", i:"💃"},
  97:{c:"cycling_indoor", n:"室内骑行", i:"🚴"},
  98:{c:"darts", n:"飞镖", i:"🎯"},
  99:{c:"billiards", n:"台球", i:"🎱"},
  100:{c:"shuttlecock", n:"毽球", i:"🏸"},
  101:{c:"bowling", n:"保龄球", i:"🎳"},
  102:{c:"group_calisthenics", n:"团体操", i:"🤸"},
  103:{c:"tug_of_war", n:"拔河", i:"🪢"},
  104:{c:"beach_soccer", n:"沙滩足球", i:"⚽"},
  105:{c:"beach_volleyball", n:"沙滩排球", i:"🏐"},
  106:{c:"gateball", n:"门球", i:"🏐"},
  107:{c:"sepaktakraw", n:"藤球", i:"⚽"},
  108:{c:"dodge_ball", n:"躲避球", i:"🏐"},
  109:{c:"treadmill", n:"踏步机", i:"🏃"},
  110:{c:"spinning", n:"动感单车", i:"🚴"},
  111:{c:"stroll_machine", n:"漫步机", i:"🏃"},
  112:{c:"cross_fit", n:"CrossFit", i:"💪"},
  113:{c:"functional_training", n:"功能性训练", i:"💪"},
  114:{c:"physical_training", n:"体能训练", i:"💪"},
  115:{c:"belly_dance", n:"肚皮舞", i:"💃"},
  116:{c:"jazz", n:"爵士舞", i:"💃"},
  117:{c:"latin", n:"拉丁舞", i:"💃"},
  118:{c:"ballet", n:"芭蕾", i:"🩰"},
  119:{c:"core_training", n:"核心训练", i:"💪"},
  120:{c:"horizontal_bar", n:"单杠", i:"🤸"},
  121:{c:"parallel_bars", n:"双杠", i:"🤸"},
  122:{c:"hip_hop", n:"街舞", i:"💃"},
  123:{c:"square_dance", n:"广场舞", i:"💃"},
  124:{c:"hu_la_hoop", n:"呼啦圈", i:"⭕"},
  125:{c:"bmx", n:"小轮车", i:"🚲"},
  126:{c:"orienteering", n:"定向越野", i:"🧭"},
  127:{c:"indoor_walk", n:"室内步行", i:"🚶"},
  128:{c:"indoor_running", n:"室内跑步", i:"🏃"},
  129:{c:"mountin_climbing", n:"登山", i:"🧗"},
  130:{c:"cross_country_race", n:"越野跑", i:"🏔️"},
  131:{c:"roller_skatting", n:"轮滑", i:"⛸️"},
  132:{c:"hunting", n:"打猎", i:"🏹"},
  133:{c:"fly_a_kite", n:"放风筝", i:"🪁"},
  134:{c:"swing", n:"荡秋千", i:"🎠"},
  135:{c:"obstacle_race", n:"障碍赛", i:"🏃"},
  136:{c:"bungee_jumping", n:"蹦极", i:"🪂"},
  137:{c:"parkour", n:"跑酷", i:"🏃"},
  138:{c:"parachute", n:"跳伞", i:"🪂"},
  139:{c:"racing_car", n:"赛车", i:"🏎️"},
  140:{c:"triathlons", n:"铁人三项", i:"🏊"},
  141:{c:"ice_hockey", n:"冰球", i:"🏒"},
  142:{c:"crosscountry_skiing", n:"越野滑雪", i:"⛷️"},
  143:{c:"sled", n:"雪橇", i:"🛷"},
  144:{c:"fishing", n:"钓鱼", i:"🎣"},
  145:{c:"drifting", n:"漂流", i:"🛶"},
  146:{c:"dragon_boat", n:"龙舟", i:"🐉"},
  147:{c:"motorboat", n:"摩托艇", i:"🚤"},
  148:{c:"sup", n:"站立桨板", i:"🏄"},
  149:{c:"free_sparring", n:"自由搏击", i:"🥊"},
  150:{c:"karate", n:"空手道", i:"🥋"},
  151:{c:"body_combat", n:"身体 combat", i:"🥊"},
  152:{c:"kendo", n:"剑道", i:"🤺"},
  153:{c:"tai_chi", n:"太极", i:"🧘"},
};

function actMeta(a){
  var t = num2(a && a.activityType);
  var row = ACT_TABLE[t];
  if(row) return {n: row.n, i: row.i, code: row.c};
  if(a && a.activityName) return {n: String(a.activityName), i: '🏅', code: ''};
  return {n: '其他运动' + (t ? '（' + t + '）' : ''), i: '🏅', code: ''};
}
function actNameOf(raw){ return actMeta(raw).n; }
/* ---------------- 高清运动图标 ----------------
 * 图标来源：Microsoft Fluent Emoji（MIT 协议，可免费商用）
 *   https://github.com/microsoft/fluentui-emoji
 * 3D 风格、256×256 高清，就是标准 emoji 观感但任意尺寸都锐利。
 * 之前自绘的简化图形太丑，已全部替换。
 */
var SPORT_ICONS = ['running','walking','cycling','strength','swim','ball','yoga','hike','ski','rowing','dance','generic'];

/** 运动 code → 图标族（返回 SPORT_ICONS 里的名字） */
function sportIconName(a){
  var code = String(actCodeOf(a) || '').toLowerCase();
  if(/hike|trail|climb|mount/.test(code)) return 'hike';
  if(/run|jog|treadmill/.test(code)) return 'running';
  if(/walk|on_foot|stroll/.test(code)) return 'walking';
  if(/cycl|bike|spin|bmx/.test(code)) return 'cycling';
  if(/strength|weight|gym|crossfit|circuit|calisthen|lifting|machine/.test(code)) return 'strength';
  if(/swim/.test(code)) return 'swim';
  if(/yoga|pilates|stretch|medit/.test(code)) return 'yoga';
  if(/ski|snowboard|skat/.test(code)) return 'ski';
  if(/row/.test(code)) return 'rowing';
  if(/danc/.test(code)) return 'dance';
  if(/ball|basket|foot|soccer|tennis|badmint|volley|golf|baseball|cricket|rugby|hockey/.test(code)) return 'ball';
  return 'generic';
}

function actIconOf(raw){
  var meta = actMeta(raw);
  var name = sportIconName(raw);
  // 找不到高清图标就退回 emoji（永不空白）
  return '<img class="sport-ic" src="icons/' + name + '.png" alt="" ' +
    'onerror="this.style.display=\'none\';this.parentNode.classList.add(\'emoji-fallback\');' +
    'this.parentNode.innerHTML=\'' + String(meta.i || '🏅').replace(/'/g, "\\'") + '\';">';
}
function actCodeOf(raw){ return actMeta(raw).code; }
function actClass(a){
  var code = actCodeOf(a);
  if(/^running|running\./.test(code)) return 'run';
  if(/cycling|spinning|bmx/.test(code)) return 'cycle';
  if(/walking|hiking|on_foot/.test(code)) return 'walk';
  return '';
}

/** 数字格式化：保留至多 dec 位，去掉尾随 0；null/NaN → '—' */
/** 时区偏移 → 可读名称（+0800 → 北京时间 UTC+8） */
function tzLabel(tz){
  var t = String(tz || '+0800').trim();
  var m = t.match(/^([+-])(\d{1,2}):?(\d{2})?$/);
  if(!m) return t;
  var sign = m[1] === '-' ? '-' : '+';
  var hh = parseInt(m[2], 10) || 0;
  var mm = parseInt(m[3] || '0', 10) || 0;
  var off = 'UTC' + sign + hh + (mm ? ':' + (mm < 10 ? '0' + mm : mm) : '');
  var names = {
    '+8': '北京时间', '+0': '伦敦时间', '-5': '纽约时间',
    '-8': '洛杉矶时间', '+9': '东京时间', '+1': '巴黎时间', '+10': '悉尼时间'
  };
  var key = sign + hh;
  var nm = names[key];
  return nm ? (nm + ' ' + off) : off;
}

function fmtNum(v, dec){
  if(v==null || !isFinite(Number(v))) return '—';
  var n = Number(v);
  return String(Math.round(n * Math.pow(10, dec||0)) / Math.pow(10, dec||0));
}

/** 分钟数 → "1 小时 39 分" / "39 分" */
function fmtMinStr(min){
  var v = Math.round(Number(min));
  if(!isFinite(v) || v < 0) return '—';
  if(v < 60) return v + ' 分';
  var h = Math.floor(v/60), m = v % 60;
  return m === 0 ? (h + ' 小时') : (h + ' 小时 ' + m + ' 分');
}
/** 分钟数 → 紧凑 "1h39m" / "39m" */
function fmtMinShort(min){
  var v = Math.round(Number(min));
  if(!isFinite(v) || v < 0) return '—';
  if(v < 60) return v + 'm';
  var h = Math.floor(v/60), m = v % 60;
  return m === 0 ? (h + 'h') : (h + 'h' + pad(m) + 'm');
}

/* 配速/时长格式 */
/** 秒/分 之类的配速格式 */
function fmtPaceSec(sec){
  var n = Number(sec);
  if(!isFinite(n) || n<=0) return '—';
  var m = Math.floor(n/60), s2 = Math.round(n%60);
  var ss = s2<10 ? '0'+s2 : String(s2);
  return m+"'"+ss+"\"";
}
/** **毫秒** → "1:15:59" / "22:16"
 * 注意：以前这里用 `>=100000 ? ms/1000 : ms` 猜单位，导致 65000ms（65 秒）
 * 被当成 65000 秒 → 显示 "18:03:20"。华为 activityRecord 的 activeTime 与
 * heartRateZoneStatistics 都是**毫秒**，不要再猜。
 */
function fmtDurMs(ms){
  var sec = Number(ms) / 1000;
  if(!isFinite(sec) || sec < 0) return '—';
  sec = Math.round(sec);
  var hh = Math.floor(sec/3600), mm = Math.floor((sec%3600)/60), ss2 = sec % 60;
  var p2 = function(v){ return v<10?'0'+v:''+v; };
  return hh>0 ? (hh + ':' + p2(mm) + ':' + p2(ss2)) : (p2(mm) + ':' + p2(ss2));
}
/** **秒** → "6:30"（心跳区间时长等用） */
function fmtDurSec(sec){
  var n = Math.round(Number(sec));
  if(!isFinite(n) || n < 0) return '—';
  var hh = Math.floor(n/3600), mm = Math.floor((n%3600)/60), ss2 = n % 60;
  var p2 = function(v){ return v<10?'0'+v:''+v; };
  return hh>0 ? (hh + ':' + p2(mm) + ':' + p2(ss2)) : (mm + ':' + p2(ss2));
}
/** 一条运动记录的唯一 key（列表 → 详情） */
function actKey(a){ return String(a.startTime||'') + '|' + String(a.endTime||''); }
function sortedActs(){
  return DATA.acts.slice().sort(function(x,y){
    return Number(y.endTime||0) - Number(x.endTime||0);
  });
}
function actById(key){
  var l = DATA.acts;
  for(var i=0;i<l.length;i++) if(actKey(l[i])===key) return l[i];
  return null;
}

/** 运动卡片（列表用） */
/** 全天心率：异步拉当天采样，拿不到就静默隐藏 */
function loadDayHeartRate(){
  var box = document.getElementById('dayHrBox');
  if(!box || !has()) return;
  var now = new Date();
  var start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  var end = now.getTime();
  box.innerHTML = '';
  callAsync('hrday:' + start + ':' + end, 1).then(function(r){
    if(!r || r.ok === false || !Array.isArray(r.data) || !r.data.length) return;
    var series = parseSamples(r.data);
    if(series.hr.length < 5) return;
    var first = series.hr[0].t;
    var pts = series.hr.map(function(p){ return p.v; });
    var labels = series.hr.map(function(p){
      var h = new Date(p.t).getHours();
      return h + '点';
    });
    box.innerHTML = '<div class="section"><h2>今天的心率<span class="hint">' +
      series.hr.length + ' 个采样</span></h2><div class="card">' +
      HChart.area({points: pts, labels: labels, color: '#FF6E90', height: 150, unit: 'bpm'}) +
      '<div class="muted" style="margin-top:6px;font-size:11.5px">最高 ' +
      Math.round(Math.max.apply(null, pts)) + ' · 最低 ' +
      Math.round(Math.min.apply(null, pts)) + ' bpm</div>' +
      '</div></div>';
  }).catch(function(){});
}

function actCardHTML(a){
  var n = normAct(a);
  var k = actKey(a);
  var picked = !!SELECTED[k];
  var selBox = (SELECT_MODE && typeof CUR_TAB !== 'undefined' && CUR_TAB === 'sport')
    ? '<div class="selbox" style="width:22px;height:22px;border-radius:50%;flex:none;' +
      'border:2px solid ' + (picked ? '#4CC2FF' : 'rgba(255,255,255,.28)') + ';' +
      'background:' + (picked ? '#4CC2FF' : 'transparent') + ';' +
      'display:flex;align-items:center;justify-content:center;font-size:13px;color:#06121B;font-weight:700">' +
      (picked ? '✓' : '') + '</div>'
    : '';
  var d = n.start;
  var bits = [];
  var meta = [];
  if(n.distance != null) bits.push(['距离', fmtDist(n.distance)]);
  if(n.activeMs) bits.push(['时长', fmtDurMs(n.activeMs)]);
  if(n.avgHr != null) bits.push(['均心率', Math.round(n.avgHr)+' bpm']);
  if(n.calories != null && !bits.length) bits.push(['消耗', Math.round(n.calories)+' 千卡']);

  var title = actNameOf(a);
  var sub = d ? ((d.getMonth()+1)+'月'+d.getDate()+'日 '+WD[d.getDay()]+' '+hm(d)) : '';
  // 首页只做展示：不支持长按多选（多选是运动页的功能）。
  // 之前两边共用一套属性，导致首页长按无反馈、点进去还带着选中态。
  var onSportPage = (typeof CUR_TAB !== 'undefined' && CUR_TAB === 'sport');
  var clickAttr;
  if(SELECT_MODE && onSportPage){
    clickAttr = 'onclick="toggleSelect(\'' + esc(k) + '\')"';
  } else if(onSportPage){
    clickAttr = 'onclick="openSportDetail(\'' + esc(k) + '\')" ' +
      'ontouchstart="actPressStart(event,\'' + esc(k) + '\')" ' +
      'ontouchend="actPressEnd()" ontouchcancel="actPressEnd()" ' +
      'oncontextmenu="event.preventDefault();enterSelect(\'' + esc(k) + '\');return false;"';
  } else {
    clickAttr = 'onclick="openSportDetail(\'' + esc(k) + '\')"';
  }
  var code = actCodeOf(a);
  var tone = toneOf(code, '#FF7A45');
  var h = '<div class="act-card" ' + clickAttr + '>' + selBox +
    '<div class="act-ico">' + actIconOf(a) + '</div>' +
    '<div class="am"><div class="a-t">' + esc(title) + '</div>' +
    '<div class="a-s">' + esc(sub) + '</div><div class="a-b">';
  bits.forEach(function(b){
    h += '<div>' + esc(b[0]) + '<b>' + esc(b[1]) + '</b></div>';
  });
  h += '</div></div><div class="arr">›</div></div>';
  return h;
}

/* ---------------- 睡眠：按晚列表 + 单晚详情 ---------------- */

var STAGE_DEFS = [
  {k:'deepMin',  n:'深睡',  c:'#6FA8FF', range:'13-23%',
   desc:'身体修复期，生长激素分泌、肌肉与免疫恢复主要发生在这里。集中在前半夜。'},
  {k:'lightMin', n:'浅睡',  c:'#8B7CFF', range:'45-55%',
   desc:'占比最大的一档，是深睡与 REM 之间的过渡，负责初步休息与记忆整理。'},
  {k:'remMin',   n:'REM',   c:'#3EE0A0', range:'20-25%',
   desc:'快速眼动期（做梦多发生在这里），负责记忆巩固、情绪调节与大脑恢复。集中在后半夜。'},
  {k:'awakeMin', n:'清醒',  c:'#FFB454', range:'<5%',
   desc:'夜间醒来的累计时间。1-2 次短暂醒来正常，超 5% 说明睡眠被打断。'}
];

function nightList(){   // 按入睡时间倒序
  return DATA.sleep.filter(function(r){ return !isNap(r); })
    .sort(function(a,b){ return Number(b.startTime||0) - Number(a.startTime||0); });
}
/** 同一天（按醒来日期）的小睡/午睡记录 */
function napsOf(rec){
  var t = normSleep(rec);
  if(!t || !t.end) return [];
  var mergedKeys = {};
  morningNapsOf(rec).forEach(function(n){
    if(n.start) mergedKeys[n.start.getTime()] = 1;
  });
  var d = t.end;
  var ymd = d.getFullYear() + '-' + (d.getMonth()+1) + '-' + d.getDate();
  return DATA.sleep.filter(function(r){
    if(!isNap(r)) return false;
    var n = normSleep(r);
    if(!n) return false;
    // 早晨回笼觉已并入夜睡，不再列为小睡
    if(n.start && mergedKeys[n.start.getTime()]) return false;
    var ref = n.end || n.start;
    if(!ref) return false;
    var k = ref.getFullYear() + '-' + (ref.getMonth()+1) + '-' + ref.getDate();
    return k === ymd;
  }).map(function(r){ return normSleep(r); })
    .sort(function(a,b){ return a.start - b.start; });
}
function napMinutes(list){
  return list.reduce(function(a,b){ return a + (b.totalMin || 0); }, 0);
}

/* ---------- 睡眠记录整理：早晨「回笼觉」并入夜间睡眠 ----------
 * 华为会把「夜里醒来又睡回去」的那一段单独记成 sleep_type=3（小睡），
 * 例如 11-29 夜睡 23:46→04:44，然后 06:23→07:35 被标为小睡。
 * 这实际是同一夜的延续，应并入夜睡，否则夜里只算 4h36m。
 *
 * 判定（同时满足）：
 *   1) 与上一段夜睡的结束时间间隔 ≤ 4 小时；
 *   2) 开始时间在当天中午 12:00 之前；
 *   3) 与夜睡结束在同一天（或跨零点但仍是清晨）。
 */
var MORNING_GAP_HOURS = 4;

function morningNapsOf(rec){
  var t = normSleep(rec);
  if(!t || !t.end) return [];
  var endMs = t.end.getTime();
  return DATA.sleep.filter(function(r){
    if(!isNap(r)) return false;
    var n = normSleep(r);
    if(!n || !n.start) return false;
    var gapH = (n.start.getTime() - endMs) / 3600000;
    if(!(gapH > 0 && gapH <= MORNING_GAP_HOURS)) return false;
    // 开始时间必须在中午 12 点前（早晨的回笼觉）
    if(n.start.getHours() >= 12) return false;
    // 间隔跨天时，只认清晨（4~12 点）
    if(n.start.getHours() < 4) return false;
    return true;
  }).map(function(r){ return normSleep(r); })
    .sort(function(a,b){ return a.start - b.start; });
}

/** 合并后的夜睡（含早晨回笼觉） */
function mergedNight(rec){
  var t = normSleep(rec);
  if(!t) return null;
  var mnaps = morningNapsOf(rec);
  if(!mnaps.length) return t;
  var out = {};
  Object.keys(t).forEach(function(k){ out[k] = t[k]; });
  mnaps.forEach(function(n){
    if(n.totalMin) out.totalMin = (out.totalMin || 0) + n.totalMin;
    if(n.deepMin) out.deepMin = (out.deepMin || 0) + n.deepMin;
    if(n.lightMin) out.lightMin = (out.lightMin || 0) + n.lightMin;
    if(n.remMin) out.remMin = (out.remMin || 0) + n.remMin;
    if(n.awakeMin) out.awakeMin = (out.awakeMin || 0) + n.awakeMin;
    if(n.end && (!out.end || n.end > out.end)) out.end = n.end;
  });
  out.mergedNaps = mnaps;
  out.mergedMin = mnaps.reduce(function(a,b){ return a + (b.totalMin || 0); }, 0);
  return out;
}

function recKey(rec){ return String(rec.startTime||'')+'|'+String(rec.endTime||''); }
function recByKey(k){
  var l = DATA.sleep;
  for(var i=0;i<l.length;i++) if(recKey(l[i])===k) return l[i];
  return null;
}

/** 单晚结构占比条（HTML） */
function stageBar(t, cls){
  var tot = (t.deepMin||0)+(t.lightMin||0)+(t.remMin||0)+(t.awakeMin||0);
  if(tot<=0) return '';
  var parts = STAGE_DEFS.map(function(d){
    var v = Math.max(0, t[d.k]||0);
    if(v<=0) return '';
    return '<i style="width:'+(v/tot*100).toFixed(2)+'%;background:'+d.c+'"></i>';
  }).join('');
  return '<div class="'+(cls||'minibar')+'">'+parts+'</div>';
}

function stageStats(t){   // 结构统计（占比）
  var tot = (t.deepMin||0)+(t.lightMin||0)+(t.remMin||0);
  return STAGE_DEFS.map(function(d){
    var v = Math.max(0, t[d.k]||0);
    var pct = (t.awakeMin!=null)
      ? (v/((tot||1)+(t.awakeMin||0))*100)
      : (v/(tot||1)*100);
    return {n:d.n, c:d.c, min:v, pct:pct};
  });
}

function renderSleepList(){
  var host = document.getElementById('sleepList');
  var det  = document.getElementById('sleepDetail');
  // 刷新时要把列表重新显示出来，否则先看过详情再刷新会是空白页
  if(det) det.className = 'hidden';
  if(host) host.className = '';
  if(!host) return;
  var recs = nightList();
  var all = DATA.sleep;

  if(!all.length){
    host.innerHTML = '<div class="empty"><div class="big">🌙</div>最近没有睡眠记录<br>' +
      '<span class="muted">确认手表已同步到华为运动健康</span></div>';
    return;
  }

  var m = computeMetrics();
  var h = [];

  // 顶部：评分 + 关键指标
  h.push('<div class="section" style="padding-bottom:2px">');
  if(m.sleepScore && m.sleepScore.score!=null){
    h.push('<div class="card center" style="margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:14px;text-align:left">' +
        '<div style="flex:none;width:96px">' +
          ringSvg({value:sleepScoreOf(m).score, max:100, color:'#B98BFF', size:96}) +
        '</div>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-size:12px;color:var(--tx3)">昨晚睡眠评分' +
            (sleepScoreOf(m).source === 'huawei' ? '（华为）' : (sleepScoreOf(m).source === 'own' ? '（自研）' : '')) +
          '</div>' +
          '<div style="font-size:15px;font-weight:700;margin-top:2px">' +
            (m.sleepScore && m.sleepScore.grade ? m.sleepScore.grade.text : '') + '</div>' +
          '<div class="kv" style="border:none;padding:5px 0 0">' +
            '<span class="k">深睡</span><span class="v">' +
              (m.deep!=null?fmtMinStr(m.deep):'—') + '</span></div>' +
          '<div class="kv" style="border:none;padding:3px 0 0">' +
            '<span class="k">REM</span><span class="v">' +
              (m.rem!=null?fmtMinStr(m.rem):'—') + '</span></div>' +
          '<div class="kv" style="border:none;padding:3px 0 0">' +
            '<span class="k">效率</span><span class="v">' +
              (m.hwEff!=null?Math.round(m.hwEff)+'%':'—') + '</span></div>' +
        '</div>' +
      '</div>' +
      (m.sleepScore.reasons && m.sleepScore.reasons.length ?
        '<div class="notice" style="text-align:left;margin:12px 0 0">' +
        m.sleepScore.reasons.map(esc).join('<br>') + '</div>' : '') +
      '</div>');
  }

  // 近 7 晚结构堆叠图
  var recent = recs.slice(0, 7).reverse();
  if(recent.length > 1){
    var labs=[], deep=[], light=[], rem=[], awak=[];
    recent.forEach(function(r){
      var t = mergedNight(r);
      labs.push(t.start? WD[t.start.getDay()] : '');
      var toH = function(min){ return Math.round((min||0)/6)/10; };  // 分钟→小时(1位小数)
      deep.push(toH(t.deepMin));
      light.push(toH(t.lightMin));
      rem.push(toH(t.remMin));
      awak.push(toH(t.awakeMin));
    });
    if(window.HChart && HChart.stackedBar){
      h.push('<div class="card">' +
        '<div style="font-size:13px;font-weight:700;margin-bottom:2px">近 ' + recent.length + ' 晚睡眠结构</div>' +
        '<div class="muted" style="font-size:11px;margin-bottom:8px">单位：小时（柱顶为当晚总睡眠时长）</div>' +
        HChart.stackedBar({labels:labs, height:170, unit:'h', series:[
          {name:'深睡', values:deep}, {name:'浅睡', values:light},
          {name:'REM', values:rem}, {name:'清醒', values:awak}
        ]}) +
        '<div class="lgd">' + STAGE_DEFS.map(function(d){
          return '<span><i style="background:'+d.c+'"></i>'+d.n+'</span>'; }).join('') + '</div>' +
        '</div>');
    }
  }
  h.push('</div>');

  // 按晚列表
  h.push('<div class="section"><h2>每晚记录<span class="hint">点开看单晚详情</span></h2>');
  recs.forEach(function(r){
    var t = mergedNight(r);
    var naps = napsOf(r);
    var score = t.hwScore;
    var cls = score==null ? 'sb-none' : (score>=80?'sb-good':(score>=60?'sb-warn':'sb-bad'));
    var lday = t.start ? WD[t.start.getDay()] : '';
    h.push('<div class="night" onclick="openSleepDetail(\'' + esc(recKey(r)) + '\')">' +
      '<div class="nm">' +
        '<div class="n-d">' + esc(mdDate(t.start)) + '<span class="wd">' + esc(lday) + '</span>' +
          (t.eff!=null ? '<span class="wd" style="margin-left:4px">效率 ' + Math.round(t.eff) + '%</span>' : '') + '</div>' +
        '<div class="n-t">' + esc(hm(t.start) + ' → ' + hm(t.end)) + '</div>' +
        '<div class="n-b">' +
          (t.totalMin ? '<span>夜睡 <b>' + Math.floor(t.totalMin/60) + 'h' + pad(t.totalMin%60) + 'm</b>' +
            (t.mergedMin ? '<span class="muted" style="font-size:10px"> 含续睡</span>' : '') + '</span>' : '') +
          (t.deepMin!=null ? '<span>深睡 <b>' + fmtMinShort(t.deepMin) + '</b></span>' : '') +
          (t.remMin!=null ? '<span>REM <b>' + fmtMinShort(t.remMin) + '</b></span>' : '') +
          (naps.length ? '<span style="color:#FFB454">午睡 <b>' + naps.length + ' 次 ' +
            fmtMinShort(napMinutes(naps)) + '</b></span>' : '') +
        '</div>' +
        stageBar(t) +
      '</div>' +
      '<div class="score-badge ' + cls + '"><b>' + (score==null?'—':score) + '</b>' +
        '<span>' + (score==null?'无评分':(score>=80?'优秀':(score>=70?'良好':(score>=60?'中等':'偏弱')))) + '</span></div>' +
      '</div>');
  });
  if(recs.length < all.length){
    h.push('<div class="muted center" style="padding:6px">共 ' + all.length + ' 条记录，含 ' +
      (all.length - recs.length) + ' 次小睡（小睡不计入主睡眠）</div>');
  }
  h.push('</div>');
  host.innerHTML = h.join('');
}

function openSleepDetail(key){
  var rec = recByKey(key);
  if(!rec) return;
  var t = mergedNight(rec);   // 含早晨回笼觉
  var host = document.getElementById('sleepDetail');
  var list = document.getElementById('sleepList');
  if(!host) return;

  var sc = t.hwScore;
  // 我们的算法分（带 HRV）
  var m = computeMetrics();
  var ourScore = (window.HScore && HScore.sleepScore) ? HScore.sleepScore({
    totalMin:t.totalMin, eff:t.eff, deepMin:t.deepMin, lightMin:t.lightMin,
    remMin:t.remMin, latencyMin:t.latencyMin, wakeupCount:t.wakeupCount,
    hrv: (m && m.hrv)||null,
    hrvMu: (m && m.hrvBase) ? m.hrvBase.mu : null,
    hrvSd: (m && m.hrvBase) ? m.hrvBase.sd : null
  }) : null;

  var stats = stageStats(t);
  var stageTot = stats.reduce(function(a,b){ return a+b.min; }, 0);

  var h = [];
  h.push('<div class="subhead">' +
    '<div class="back" onclick="closeSleepDetail()">‹</div>' +
    '<div class="sh-main"><div class="sh-t">' + esc(mdDate(t.start)) +
      (t.start ? '<span class="muted" style="font-weight:400"> ' + WD[t.start.getDay()] + '</span>' : '') + '</div>' +
    '<div class="sh-s">' + esc(hm(t.start) + ' → ' + hm(t.end)) + '</div></div>' +
    '</div>');

  // 大数字：总睡 + 评分
  h.push('<div class="card center">');
  if(t.totalMin) h.push('<div class="bignum">' + Math.floor(t.totalMin/60) + '<small>小时</small>' +
    (t.totalMin%60) + '<small>分</small></div>');
  if(t.mergedMin) h.push('<div class="muted" style="font-size:11.5px;margin-top:2px">' +
    '含早晨回笼觉 ' + fmtMinStr(t.mergedMin) + '（华为单独记为小睡，已并入夜睡）</div>');
  // 主分：华为（设备侧算法，有全部原始信号）；无华为分时才用我们的
  var mainScore = (sc != null) ? sc : (ourScore && ourScore.score != null ? ourScore.score : null);
  if(mainScore != null){
    var mainColor = mainScore>=80?'#3EE0A0':(mainScore>=60?'#FFB454':'#FF6E90');
    h.push('<div class="hero" style="margin-top:10px">' +
      '<div><div class="bignum" style="color:' + mainColor + '">' + mainScore + '</div>' +
      '<div class="hu">睡眠评分' + (sc!=null?'（华为）':'（Tricy）') + '</div></div>' +
      '</div>');
    if(sc != null && ourScore && ourScore.score != null){
      var diff = ourScore.score - sc;
      var tip = Math.abs(diff) <= 6 ? '两者基本一致'
              : (diff > 0 ? '我们的算法偏宽松（+' + diff + '）' : '我们的算法偏严格（' + diff + '）');
      h.push('<div class="muted" style="font-size:11.5px;margin-top:4px">' +
        '轻跑参考分 ' + ourScore.score + ' · ' + tip + '</div>');
    }
  }
  h.push('</div>');

  // 睡眠结构占比条
  if(stageTot>0){
    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">睡眠结构</div>');
    h.push(stageBar(t, 'stackbar').replace('height:26px','height:26px'));
    h.push('<div class="seglist">');
    stats.forEach(function(g){
      if(g.min<=0) return;
      h.push('<div class="segrow"><span class="sw" style="background:' + g.c + '"></span>' +
        '<span class="sn">' + g.n + '</span>' +
        '<span class="sm">' + fmtMinStr(g.min) + '</span>' +
        '<span class="sp">' + fmtNum(g.pct,1) + '%</span></div>');
    });
    h.push('</div></div>');
  }

  // 睡眠分期解释（很多人不知道 REM 是什么）
  var totStage = (t.deepMin||0) + (t.lightMin||0) + (t.remMin||0) + (t.awakeMin||0);
  h.push('<div class="section" style="padding:0"><div class="card">' +
    '<div style="font-size:13px;font-weight:700;margin-bottom:8px">这一晚的睡眠分期</div>' +
    STAGE_DEFS.map(function(d){
      var mins = Math.round(t[d.k] || 0);
      var pct = totStage > 0 ? (mins / totStage * 100) : 0;
      var pctTxt = totStage > 0 ? pct.toFixed(0) + '%' : '—';
      var okRange = d.range.indexOf('-') > 0
        ? d.range.split('-').map(function(x){ return parseFloat(x); })
        : [0, parseFloat(d.range.replace(/[^\d.]/g,'')) || 100];
      var good = totStage > 0 && pct >= okRange[0] && pct <= okRange[1];
      var color = good ? 'var(--green, #3DDC97)' : 'var(--tx3)';
      return '<div style="padding:9px 0;border-top:1px solid var(--line)">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<i style="width:10px;height:10px;border-radius:3px;background:' + d.c + ';flex:none"></i>' +
          '<b style="font-size:13px">' + esc(d.n) + '</b>' +
          (mins ? '<span style="color:' + color + ';font-size:12px">' + fmtMinStr(mins) +
            ' · ' + pctTxt + '</span>' : '<span class="muted" style="font-size:12px">无数据</span>') +
          '<span class="muted" style="margin-left:auto;font-size:11px">正常 ' + esc(d.range) + '</span>' +
        '</div>' +
        '<div class="muted" style="font-size:11.5px;line-height:1.6;margin-top:4px">' + esc(d.desc) + '</div>' +
        '</div>';
    }).join('') +
    '<div class="muted" style="font-size:11px;margin-top:8px;line-height:1.6">' +
    '深睡偏少常见于饮酒、睡前剧烈运动、卧室过热；REM 偏少常见于睡不够或早起截断后半夜。</div>' +
    '</div></div>');

  // 睡眠分期时间线（异步；华为有 fragment 数据才显示）
  h.push('<div id="sleepTimelineBox"></div>');

  // 关键指标两列
  var cells = [];
  if(t.eff!=null) cells.push(['睡眠效率', fmtNum(t.eff,1), '%']);
  if(t.latencyMin!=null) cells.push(['入睡用时', fmtMinStr(t.latencyMin), '']);
  if(t.wakeupCount!=null) cells.push(['夜间醒来', t.wakeupCount, '次']);
  if(t.awakeMin!=null) cells.push(['清醒时长', fmtMinStr(t.awakeMin), '']);
  if(t.lightMin!=null) cells.push(['浅睡时长', fmtMinStr(t.lightMin), '']);
  if(cells.length){
    h.push('<div class="section" style="padding:0"><div class="kv2">');
    cells.forEach(function(c){
      h.push('<div class="cell"><div class="ck">' + c[0] + '</div><div class="cv">' +
        c[1] + '<small>' + c[2] + '</small></div></div>');
    });
    h.push('</div></div>');
  }

  // 与近期均值对比（说人话版）
  var recs = nightList().slice(0, 14).map(normSleep).filter(function(x){ return x.totalMin; });
  if(recs.length >= 3){
    var avg = function(f){
      var v = recs.map(f).filter(function(x){ return x!=null && isFinite(x); });
      if(!v.length) return null;
      return v.reduce(function(a,b){return a+b;},0)/v.length;
    };
    // 每行：名称 / 本晚值 / 平均值 / 差值（分钟）/ 是否「越多越好」
    var rows = [];
    var totalAvg = avg(function(x){ return x.totalMin; });
    if(t.totalMin != null && totalAvg != null)
      rows.push({n:'总睡眠', cur:t.totalMin, base:totalAvg, good:true, kind:'min'});
    var deepAvg = avg(function(x){ return x.deepMin; });
    if(t.deepMin != null && deepAvg != null)
      rows.push({n:'深睡', cur:t.deepMin, base:deepAvg, good:true, kind:'min'});
    var remAvg = avg(function(x){ return x.remMin; });
    if(t.remMin != null && remAvg != null)
      rows.push({n:'REM', cur:t.remMin, base:remAvg, good:true, kind:'min'});
    var latAvg = avg(function(x){ return x.latencyMin; });
    if(t.latencyMin != null && latAvg != null)
      rows.push({n:'入睡用时', cur:t.latencyMin, base:latAvg, good:false, kind:'min'});

    if(rows.length){
      h.push('<div class="section" style="padding:0"><div class="card">' +
        '<div style="font-size:13px;font-weight:700">本晚与近 ' + recs.length + ' 晚平均比</div>' +
        '<div class="muted" style="font-size:11.5px;margin:4px 0 10px">竖线是它自己的平均值，彩色条是你这一晚</div>');
      rows.forEach(function(r){
        var diff = Math.round(r.cur - r.base);
        var better = r.good ? diff > 0 : diff < 0;
        var worse  = r.good ? diff < 0 : diff > 0;
        var tone = better ? 'good' : (worse ? 'bad' : '');
        var absDiff = Math.abs(diff);
        var verdict = diff === 0 ? '与平均持平'
          : ((better ? '多' : '少') + (r.inv ? '' : '') + absDiff + ' 分钟');
        // 对「越多越好」的指标说"多/少"，对入睡用时说"快/慢"
        if(r.n === '入睡用时'){
          verdict = diff === 0 ? '与平均持平' : (diff < 0 ? '比平均快 ' + absDiff + ' 分钟' : '比平均慢 ' + absDiff + ' 分钟');
        } else {
          verdict = diff === 0 ? '与平均持平' : (diff > 0 ? '比平均多 ' + absDiff + ' 分钟' : '比平均少 ' + absDiff + ' 分钟');
        }
        var maxv = Math.max(r.cur, r.base, 1);
        h.push('<div class="cmp">' +
          '<div class="ct"><span>' + esc(r.n) + '</span>' +
            '<span><b>' + fmtMinStr(r.cur) + '</b></span></div>' +
          '<div class="cb">' +
            '<i style="width:' + (r.cur/maxv*100).toFixed(1) + '%;background:' +
              (tone === 'good' ? '#3EE0A0' : (tone === 'bad' ? '#FF6E90' : '#4CC2FF')) + '"></i>' +
          '</div>' +
          '<div class="muted" style="font-size:11.5px;margin-top:4px">' +
            '平均 ' + fmtMinStr(Math.round(r.base)) + ' · ' +
            '<span class="' + (tone ? 'tone-' + tone : '') + '">' + verdict + '</span>' +
          '</div>' +
        '</div>');
      });
      h.push('</div></div>');
    }
  }

  // 午睡 / 零星小睡
  var dayNaps = napsOf(rec);
  if(dayNaps.length){
    h.push('<div class="section" style="padding:0"><div class="card">' +
      '<div style="font-size:13px;font-weight:700">当天午睡 / 零星小睡' +
      '<span class="muted" style="font-weight:400"> 共 ' + dayNaps.length + ' 次 ' +
      fmtMinStr(napMinutes(dayNaps)) + '</span></div>');
    dayNaps.forEach(function(nap){
      h.push('<div class="list-item" style="padding:8px 0">' +
        '<div class="li-main"><div class="li-t">' + esc(hm(nap.start) + ' → ' + hm(nap.end)) + '</div>' +
        '<div class="li-s">小睡</div></div>' +
        '<div class="li-v">' + fmtMinStr(nap.totalMin) + '</div></div>');
    });
    h.push('<div class="muted" style="margin-top:8px;font-size:11.5px">' +
      '小睡不计入夜间睡眠评分，但会算进当天总休息时长</div>');
    h.push('</div></div>');
  }

  // 提示
  var tips = [];
  if(t.eff!=null && t.eff < 85) tips.push('效率 ' + Math.round(t.eff) + '%，低于建议的 85%——醒着的时间偏多');
  if(t.latencyMin!=null && t.latencyMin > 30) tips.push('入睡用了 ' + t.latencyMin + ' 分钟，建议固定就寝时间');
  if(t.wakeupCount!=null && t.wakeupCount > 3) tips.push('夜里醒来 ' + t.wakeupCount + ' 次，睡眠被打断较多');
  if(t.totalMin && t.totalMin < 360) tips.push('总睡不足 6 小时，长期偏少会影响恢复');
  if(t.deepMin!=null && stageTot>0 && (t.deepMin/stageTot*100) < 13) tips.push('深睡占比偏低（<13%），力量恢复可能不足');
  if(tips.length){
    h.push('<div class="notice" style="margin-top:12px"><b>建议</b><br>' + tips.map(esc).join('<br>') + '</div>');
  }

  h.push('<div class="muted center" style="margin-top:12px">数据来自华为运动健康云</div>');
  host.innerHTML = h.join('');
  host.className = '';
  if(list) list.className = 'hidden';
  window.scrollTo(0, 0);
  loadSleepTimeline(t);
}

var STAGE_ORDER = ['深睡', '浅睡', 'REM', '清醒'];

/** 睡眠分期时间线：拉 fragment 数据并绘制 */
function loadSleepTimeline(t){
  var box = document.getElementById('sleepTimelineBox');
  if(!box || !t || !t.start || !t.end || !has()) return;
  box.innerHTML = '';
  var s0 = t.start.getTime(), e0 = t.end.getTime();
  callAsync('sleepfrag:' + s0 + ':' + e0, 1).then(function(r){
    if(!r || r.ok === false || !Array.isArray(r.data) || !r.data.length) return;
    var segs = parseSleepFragments(r.data);
    if(segs.length < 3) return;
    box.innerHTML = '<div class="card">' +
      '<div style="font-size:13px;font-weight:700;margin-bottom:6px">睡眠分期</div>' +
      (window.HChart && HChart.sleepTimeline
        ? HChart.sleepTimeline({segments: segs, t0: s0, t1: e0, height: 46})
        : '') +
      '<div class="muted" style="font-size:11.5px;margin-top:4px">' +
      '数据来源：华为睡眠分期片段（sleep.fragment）</div></div>';
  }).catch(function(){});
}

/** 解析 fragment → [{start,end,stage}]，stage: 0深睡 1浅睡 2REM 3清醒 */
function parseSleepFragments(list){
  var out = [];
  if(!Array.isArray(list)) return out;
  var stageOf = function(v){
    // 华为常见：1=深睡 2=浅睡 3=REM 4=清醒（不同设备略有差异，按数值容错）
    if(v == null) return 1;
    var n = Number(v);
    if(n === 1) return 0;
    if(n === 2) return 1;
    if(n === 3) return 2;
    if(n === 4) return 3;
    return 1;
  };
  var walk = function(sp){
    if(!sp) return;
    var st = Number(sp.startTime), en = Number(sp.endTime);
    if(!isFinite(st) || !isFinite(en) || en <= st) return;
    var toMs = function(x){ return x > 1e17 ? x/1e6 : (x > 1e14 ? x/1e3 : x); };
    st = toMs(st); en = toMs(en);
    var dtype = String(sp.dataTypeName || '');
    if(!/sleep|fragment/i.test(dtype)) return;
    var stageVal = null;
    (sp.value || []).forEach(function(v){
      var fn = String(v.fieldName || '');
      if(/stage|sleep_state|state|type/i.test(fn)){
        var raw = (v.integerValue != null) ? Number(v.integerValue)
                : (v.longValue != null) ? Number(v.longValue) : null;
        if(raw != null) stageVal = raw;
      }
    });
    out.push({ start: st, end: en, stage: stageOf(stageVal) });
  };
  list.forEach(function(item){
    if(!item) return;
    var containers = [];
    if(Array.isArray(item.details)) containers = containers.concat(item.details);
    if(Array.isArray(item.detailData)) containers = containers.concat(item.detailData);
    if(Array.isArray(item.subData)) containers = containers.concat(item.subData);
    if(Array.isArray(item.value)) containers = containers.concat([item]);
    containers.forEach(function(det){
      (det.samplePoints || det.value || []).forEach(walk);
    });
  });
  return out.sort(function(a,b){ return a.start - b.start; });
}

function closeSleepDetail(){
  var det = document.getElementById('sleepDetail');
  var list = document.getElementById('sleepList');
  if(det) det.className = 'hidden';
  if(list) list.className = '';
  window.scrollTo(0, 0);
}

/* ---------------- 运动：类型分组 + 记录详情 ---------------- */

var SPORT_GROUP = 'date';   // 分组方式：date（默认，按日期）| type（按运动类型）
var SELECT_MODE = false;    // 运动页多选态（长按进入）
var SELECTED = {};          // 已选活动 key
var SPORT_FILTER = 'all';   // 类型筛选（仅 type 模式生效）

/** 按日期分组（默认视图）：同一天的运动归到一组 */
function groupActsByDate(){
  var groups = {}, order = [];
  sortedActs().forEach(function(a){
    var n = normAct(a);
    var d = n.start;
    var key = d ? ((d.getMonth()+1)+'月'+d.getDate()+'日') : '未知日期';
    var wd = d ? WD[d.getDay()] : '';
    if(!groups[key]) { groups[key] = {wd:wd, list:[]}; order.push(key); }
    groups[key].list.push(a);
  });
  return order.map(function(k){
    return {type:k, wd:groups[k].wd, list:groups[k].list};
  });
}

function groupActsByType(){
  var groups = {}, order = [];
  sortedActs().forEach(function(a){
    var name = actNameOf(a);
    if(!groups[name]) { groups[name] = []; order.push(name); }
    groups[name].push(a);
  });
  return order.map(function(n){ return {type:n, list:groups[n]}; });
}

function renderSportList(){
  var host = document.getElementById('sportList');
  var det = document.getElementById('sportDetail');
  // 同上：刷新后必须把列表重新显示
  if(det) det.className = 'hidden';
  if(host) host.className = '';
  if(!host) return;
  var h = [];

  h.push(errBox(['acts','perf','pb']));


  // --- 运动能力卡 ---
  var perf = DATA.perf;
  if(perf && !perf.error){
    h.push('<div class="section" style="padding-bottom:2px">');
    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:10px">运动能力</div>');
    h.push('<div class="grid3">' +
      metric('跑力指数', fmtNum(perf.runningAbility,1), '', '越练越强', 'blue') +
      metric('状态', fmtNum(perf.condition,1), '', '当前状态', toneOfScale(perf.condition)) +
      metric('体能', fmtNum(perf.fitness,1), '', '有氧基础', toneOfScale(perf.fitness)) +
      '</div>');
    if(perf.ranking!=null) h.push('<div class="notice" style="margin-top:10px">超过 <b>' + fmtNum(perf.ranking,1) + '%</b> 的跑者</div>');
    var pt = perf.predictedTimes || {};
    var preds = [['1 km',pt.km1],['3 km',pt.km3],['5 km',pt.km5],['10 km',pt.km10],
                 ['半马',pt.halfMarathon],['全马',pt.marathon]].filter(function(x){ return x[1]; });
    if(preds.length){
      h.push('<div style="margin-top:2px">' + preds.map(function(x){
        return '<div class="kv"><span class="k">预测 ' + esc(x[0]) + '</span><span class="v">' + esc(fmtRaceTime(x[1])) + '</span></div>';
      }).join('') + '</div>');
      h.push('<div class="muted" style="font-size:11px;margin-top:6px">' +
        '预测依据：华为按跑力指数（' + fmtNum(perf.runningAbility,1) + '）与体能/疲劳状态推算的' +
        '「理想发挥成绩」，不是最近的实测配速，所以通常偏乐观</div>');
    }
    h.push('</div></div>');
  }

  // --- 心率区间（标准 5 区 + 乳酸阈 + 最大）---
  if(DATA.zones && Object.keys(DATA.zones).length){
    var z = DATA.zones;
    var g = function(k){ var v = z[k]; return (v==null) ? null : num2(v); };
    // 华为返回 11 个阈值；这里只取标准五区边界 + 乳酸阈 + 最大
    var ZONES = [
      {n:'热身', range:'50-60%', from:g('rest'),    to:g('warm_up')},
      {n:'燃脂', range:'60-70%', from:g('warm_up'), to:g('fat_burn')},
      {n:'有氧', range:'70-80%', from:g('fat_burn'),to:g('aerobic')},
      {n:'无氧', range:'80-90%', from:g('aerobic'), to:g('anaerobic')},
      {n:'极限', range:'90-100%',from:g('anaerobic'), to:g('max')}
    ].filter(function(x){ return x.from || x.to; });

    var lactic = g('lactic_acid');
    var maxHr = g('max');
    var restHr = g('rest');

    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">' +
      '心率区间 <span class="muted" style="font-weight:400">bpm</span></div>');

    // 关键两个值单独突出
    h.push('<div class="sumrow" style="margin:10px 0 4px">' +
      (lactic ? '<div><div class="sv" style="color:#7C6CFF">' + lactic +
        '<small> bpm</small></div><div class="sk">乳酸阈值</div></div>' : '') +
      (maxHr ? '<div><div class="sv" style="color:#FF6B8B">' + maxHr +
        '<small> bpm</small></div><div class="sk">最大心率</div></div>' : '') +
      (restHr ? '<div><div class="sv" style="color:#4CC2FF">' + restHr +
        '<small> bpm</small></div><div class="sk">静息心率</div></div>' : '') +
      '</div>');

    // 五区条形
    ZONES.forEach(function(zz, i){
      var v = zz.to || zz.from;
      if(!v) return;
      var pct = maxHr ? Math.min(100, v/maxHr*100) : 0;
      h.push('<div class="cmp" style="padding:6px 0;border:none">' +
        '<div class="ct"><span>' + esc(zz.n) +
          ' <span class="muted" style="font-size:10.5px">' + esc(zz.range) + '</span></span>' +
        '<b>' + v + ' bpm</b></div>' +
        '<div class="cb"><i style="width:' + pct.toFixed(1) + '%;background:' +
          HChart.palette[i % HChart.palette.length] + '"></i></div></div>');
    });
    h.push('</div>');
  }

  // --- 个人纪录 ---
  if(DATA.pb && Array.isArray(DATA.pb.sportReports)){
    var pbLines = [];
    var NAMES = {bestRunDistance:'最长跑步距离', bestRunPace:'最佳配速',
      bestRunPartTime5KM:'5 公里最快', bestRunPartTime3KM:'3 公里最快',
      accumulatedRunDistance:'累计跑量'};
    DATA.pb.sportReports.forEach(function(rep){
      ['personalBest','accumulate'].forEach(function(seg){
        (rep[seg]||[]).forEach(function(it){
          pbLines.push([NAMES[it.name]||it.name, fmtPb(it.name, it.value)]);
        });
      });
    });
    if(pbLines.length){
      h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">个人纪录</div>');
      h.push(pbLines.map(function(r){
        return '<div class="kv"><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></div>';
      }).join(''));
      h.push('</div>');
    }
  }
  h.push('</div>');

  // --- 分组切换 + 列表 ---
  if(DATA.acts.length){
    var byType = groupActsByType();
    // 模式切换
    h.push('<div class="section" style="padding-bottom:0"><div class="filterrow">');
    h.push('<span class="fchip' + (SPORT_GROUP==='date'?' on':'') +
      '" onclick="setSportGroup(\'date\')">按日期</span>');
    h.push('<span class="fchip' + (SPORT_GROUP==='type'?' on':'') +
      '" onclick="setSportGroup(\'type\')">按类型</span>');
    h.push('</div></div>');

    // 类型模式才有二级筛选
    if(SPORT_GROUP === 'type'){
      var typeNames = ['all'].concat(byType.map(function(g){ return g.type; }));
      h.push('<div class="section" style="padding-bottom:0;padding-top:0"><div class="filterrow">');
      typeNames.forEach(function(t){
        var cnt = t==='all' ? DATA.acts.length
                : byType.filter(function(g){ return g.type===t; })[0].list.length;
        h.push('<span class="fchip' + (SPORT_FILTER===t?' on':'') +
          '" onclick="setSportFilter(\'' + esc(t) + '\')">' + esc(t==='all'?'全部':t) +
          ' ' + cnt + '</span>');
      });
      h.push('</div></div>');
    }

    h.push('<div class="section" style="padding-top:4px">');
    var shown = 0;
    if(SPORT_GROUP === 'date'){
      // 按日期：每组 = 一天
      groupActsByDate().forEach(function(g){
        var dist = g.list.reduce(function(a,b){ return a + num2(normAct(b).distance); }, 0);
        var mins = g.list.reduce(function(a,b){ return a + num2(normAct(b).activeMs); }, 0) / 60000;
        var bits = [g.list.length + ' 次'];
        if(dist >= 100) bits.push(fmtNum(dist/1000,1) + ' 公里');
        if(mins >= 1) bits.push(Math.round(mins) + ' 分钟');
        h.push('<h2 style="margin-top:2px">' + esc(g.type) +
          (g.wd ? '<span class="muted" style="font-weight:400;font-size:12px"> ' + g.wd + '</span>' : '') +
          '<span class="hint">' + esc(bits.join(' · ')) + '</span></h2>');
        g.list.forEach(function(a){ h.push(actCardHTML(a)); shown++; });
      });
    } else {
      // 按类型
      byType.forEach(function(g){
        if(SPORT_FILTER !== 'all' && SPORT_FILTER !== g.type) return;
        var dist = g.list.reduce(function(a,b){ return a + num2(normAct(b).distance); }, 0);
        h.push('<h2 style="margin-top:2px">' + esc(g.type) +
          '<span class="hint">' + g.list.length + ' 次' +
          (dist >= 100 ? ' · ' + fmtNum(dist/1000,1) + ' 公里' : '') + '</span></h2>');
        g.list.forEach(function(a){ h.push(actCardHTML(a)); shown++; });
      });
      if(!shown) h.push('<div class="empty">该类型暂无记录</div>');
    }
    h.push('</div>');
  } else if(!DATA.errors.acts){
    h.push('<div class="empty"><div class="big">🏃</div>这段时间没有运动记录<br>' +
      '<span class="muted">确认这 ' + HOME_DAYS() + ' 天确实没运动，或到「我的」把查询天数调大</span></div>');
  } else {
    h.push('<div class="empty"><div class="big">⚠️</div>运动记录<b>没取到</b><br>' +
      '<span class="muted">' + esc((DATA.errors.acts||'').slice(0,120)) + '</span><br>' +
      '<button class="btn sm" style="margin-top:12px" onclick="reloadAll(true)">重新取数</button></div>');
  }

  host.innerHTML = h.join('');
  updateSelBar();
}

/* ---------- 运动多选与 FIT 导出 ---------- */
var PRESS_TIMER = null;

function actPressStart(ev, key){
  actPressEnd();
  PRESS_TIMER = setTimeout(function(){
    PRESS_TIMER = null;
    enterSelect(key);
  }, 550);
}
function actPressEnd(){
  if(PRESS_TIMER){ clearTimeout(PRESS_TIMER); PRESS_TIMER = null; }
}
/** 刷新底部多选操作栏（悬浮在 tabbar 上方，不用滚回顶部） */
function updateSelBar(){
  var bar = document.getElementById('selBar');
  if(!bar) return;
  if(!SELECT_MODE || CUR_TAB !== 'sport'){
    bar.className = 'selbar hidden';
    bar.innerHTML = '';
    if(document.body && document.body.classList) document.body.classList.remove('selbar-on');
    return;
  }
  if(document.body && document.body.classList) document.body.classList.add('selbar-on');
  var n = Object.keys(SELECTED).length;
  bar.className = 'selbar';
  bar.innerHTML =
    '<div class="sb-count">已选 <b>' + n + '</b> 项</div>' +
    '<button class="btn ghost" onclick="selectAllActs()">全选</button>' +
    '<button class="btn" onclick="exportSelectedActs()">导出 FIT(zip)</button>' +
    '<button class="btn ghost" onclick="exitSelect()">取消</button>';
}

/** 通用确认面板 */
function openConfirm(title, msg, okLabel, onOk){
  var el = document.getElementById('cfMask');
  if(!el){
    el = document.createElement('div');
    el.id = 'cfMask';
    el.className = 'confirm-mask hidden';
    el.innerHTML = '<div class="confirm-box"><div class="cf-title"></div>' +
      '<div class="cf-msg"></div><div class="cf-actions">' +
      '<button class="btn ghost cf-cancel">取消</button>' +
      '<button class="btn cf-ok">确定</button></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', function(e){ if(e.target === el) closeConfirm(); });
    el.querySelector('.cf-cancel').addEventListener('click', closeConfirm);
  }
  el.querySelector('.cf-title').textContent = title || '确认';
  el.querySelector('.cf-msg').textContent = msg || '';
  var okBtn = el.querySelector('.cf-ok');
  okBtn.textContent = okLabel || '确定';
  // 每次重建监听，避免句柄串台
  var fresh = okBtn.cloneNode(true);
  okBtn.parentNode.replaceChild(fresh, okBtn);
  fresh.addEventListener('click', function(){
    closeConfirm();
    try{ onOk && onOk(); }catch(e){}
  });
  el.classList.remove('hidden');
}
/** 通用输入对话框（用于城市等文本设置） */
function openInput(title, value, placeholder, onOk){
  var el = document.getElementById('inpMask');
  if(!el){
    el = document.createElement('div');
    el.id = 'inpMask';
    el.className = 'confirm-mask hidden';
    el.innerHTML = '<div class="confirm-box input-box"><div class="cf-title"></div>' +
      '<input type="text" autocomplete="off"><div class="cf-actions">' +
      '<button class="btn ghost cf-cancel">取消</button>' +
      '<button class="btn cf-ok">确定</button></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', function(e){ if(e.target === el) closeInput(); });
    el.querySelector('.cf-cancel').addEventListener('click', closeInput);
  }
  el.querySelector('.cf-title').textContent = title || '输入';
  var input = el.querySelector('input');
  input.value = value || '';
  input.placeholder = placeholder || '';
  var okBtn = el.querySelector('.cf-ok');
  var fresh = okBtn.cloneNode(true);
  okBtn.parentNode.replaceChild(fresh, okBtn);
  fresh.addEventListener('click', function(){
    var v = input.value.trim();
    closeInput();
    try{ onOk && onOk(v); }catch(e){}
  });
  el.classList.remove('hidden');
  setTimeout(function(){ try{ input.focus(); }catch(e){} }, 80);
}
function closeInput(){
  var el = document.getElementById('inpMask');
  if(el) el.classList.add('hidden');
}

function closeConfirm(){
  var el = document.getElementById('cfMask');
  if(el) el.classList.add('hidden');
}

function enterSelect(key){
  var y = window.scrollY;      // 记住当前位置：长按不该把页面弹回顶部
  SELECT_MODE = true;
  if(key) SELECTED[key] = 1;
  renderSportList();
  window.scrollTo(0, y);
}
function exitSelect(){
  var y = window.scrollY;
  SELECT_MODE = false;
  SELECTED = {};
  renderSportList();
  window.scrollTo(0, y);
}
function toggleSelect(key){
  var y = window.scrollY;
  if(SELECTED[key]) delete SELECTED[key];
  else SELECTED[key] = 1;
  renderSportList();
  window.scrollTo(0, y);
}
function selectAllActs(){
  var all = sortedActs().map(actKey);
  var allOn = all.length && all.every(function(k){ return SELECTED[k]; });
  var y = window.scrollY;
  SELECTED = {};
  if(!allOn) all.forEach(function(k){ SELECTED[k] = 1; });
  renderSportList();
  window.scrollTo(0, y);
}

/** 把一条活动组装成 FIT 导出规格（含可用的逐点采样） */
function actToFitSpec(raw){
  var n = normAct(raw);
  var samples = [];
  try{
    var sm = parseSamples([raw]);
    // 以心率为准对齐时间轴，其余按时间就近取值
    var byT = function(key){
      var arr = sm[key] || [];
      var map = {};
      arr.forEach(function(p){ map[Math.round(p.t / 1000)] = p.v; });
      return map;
    };
    var hrMap = byT('hr'), spMap = byT('speed'), cadMap = byT('cadence'), altMap = byT('altitude');
    var times = Object.keys(hrMap).concat(Object.keys(spMap)).map(Number);
    times = times.filter(function(v, i, a){ return a.indexOf(v) === i; }).sort(function(a,b){ return a-b; });
    var t0 = n.start ? Math.round(n.start.getTime() / 1000) : (times[0] || 0);
    times.forEach(function(tSec, i){
      var s = { t: tSec * 1000 };
      if(hrMap[tSec] != null) s.hr = hrMap[tSec];
      if(cadMap[tSec] != null) s.cadence = cadMap[tSec];
      if(altMap[tSec] != null) s.altitude = altMap[tSec];
      if(spMap[tSec] != null){
        s.speed = spMap[tSec];
        if(n.activeMs && n.distance != null){
          // 用时间比例估算累计距离（无 GPS 时的近似）
          s.distance = n.distance * Math.min(1, (tSec - t0) * 1000 / Math.max(1, n.activeMs));
        }
      }
      samples.push(s);
    });
  }catch(e){ samples = []; }

  return {
    activityType: n.type,
    startTime: n.start ? n.start.getTime() : 0,
    endTime: n.end ? n.end.getTime() : 0,
    distance: n.distance || 0,
    avgHr: n.avgHr || 0,
    maxHr: n.maxHr || 0,
    calories: n.calories || 0,
    ascent: n.ascent || 0,
    descent: n.descent || 0,
    samples: samples
  };
}

/** 导出 FIT 压缩包 */
/** 导出当前选中的活动 */
function exportSelectedActs(){
  var keys = Object.keys(SELECTED);
  if(!keys.length){ toast2('先选择要导出的记录'); return; }
  var acts = DATA.acts.filter(function(a){ return SELECTED[actKey(a)]; });
  openConfirm('导出运动数据',
    '将把选中的 ' + acts.length + ' 条运动记录导出为 FIT，打包成 zip 压缩包。\n' +
    '文件会保存到手机的 Download 目录。',
    '确认导出', function(){
      exportFit(acts, 'selected');
      exitSelect();
    });
}

function exportFit(acts, label){
  if(!acts || !acts.length){ toast2('没有可导出的记录'); return; }
  var specs = acts.map(actToFitSpec).filter(function(x){ return x.startTime > 0; });
  if(!specs.length){ toast2('这些记录缺少时间信息'); return; }
  var ts = new Date();
  var stamp = ts.getFullYear() + pad(ts.getMonth()+1) + pad(ts.getDate()) + '_' + pad(ts.getHours()) + pad(ts.getMinutes());
  var spec = { name: 'tricy-' + (label || 'fit') + '-' + stamp, activities: specs };
  toast2('正在生成 FIT（' + specs.length + ' 个）…');
  if(!has()){ toast2('不在 App 内，无法写文件'); return; }
  var id = 'f' + (++asyncSeq);
  asyncWaiters[id] = {
    resolve: function(r){
      if(r && r.ok){
        toast2('已导出 ' + r.count + ' 个 FIT');
        showExportResult(r.path, r.count);
        if(SELECT_MODE) exitSelect();
      } else {
        toast2((r && r.error) || '导出失败');
      }
    },
    reject: function(e){ toast2('导出失败：' + (e && e.message || e)); }
  };
  try{ window.TricyBridge.exportFit(JSON.stringify(spec), id); }
  catch(e){ delete asyncWaiters[id]; toast2('导出失败'); }
}

function showExportResult(path, count){
  var el = document.getElementById('exportHint');
  var html = '<div class="card"><div style="font-size:13px;font-weight:700">导出完成（zip 压缩包）</div>' +
    '<div class="muted" style="font-size:11.5px;margin-top:6px;word-break:break-all">' +
    esc(path) + '<br>内含 ' + count + ' 个标准 .fit 文件</div></div>';
  if(el) el.innerHTML = html;
  else toast2('文件：' + path);
}

function setSportGroup(g){
  SPORT_GROUP = g;
  if(g === 'date') SPORT_FILTER = 'all';
  renderSportList();
}
function setSportFilter(t){
  SPORT_FILTER = t;
  renderSportList();
}

function openSportDetail(key){
  var raw = actById(key);
  if(!raw) return;
  // 防止上一页残留的多选态把详情页画成「已选中」
  if(typeof SELECT_MODE !== 'undefined' && SELECT_MODE) exitSelect();
  // 从「总览」点卡片时，当前不在运动页 —— 必须先切页，
  // 否则详情写进隐藏容器，看起来就是「点不进去」。
  var sportPage = document.getElementById('page-sport');
  if(sportPage && sportPage.classList.contains('hidden')) go('sport');
  openSportDetailInner(raw);
}

function openSportDetailInner(raw){
  var key = actKey(raw);
  var host = document.getElementById('sportDetail');
  var list = document.getElementById('sportList');
  if(!host) return;
  var n = normAct(raw);
  var h = [];

  // 头部：返回 + 类型 + 时间
  h.push('<div class="subhead"><div class="back" onclick="closeSportDetail()">‹</div>' +
    '<div class="sh-main"><div class="sh-t">' + actIconOf(raw) + ' ' +
    esc(actNameOf(raw)) + '</div>' +
    '<div class="sh-s">' + esc(n.start ? ((n.start.getMonth()+1)+'月'+n.start.getDate()+'日 ' +
      WD[n.start.getDay()]+' ' + hm(n.start)) : '') +
    (n.device ? ' · ' + esc(n.device) : '') + '</div></div></div>');

  // 主指标大数字
  h.push('<div class="card center">');
  if(n.distance != null){
    h.push('<div class="bignum">' +
      (n.distance>=1000 ? fmtNum(n.distance/1000,2) : Math.round(n.distance)) +
      '<small>' + (n.distance>=1000?'公里':'米') + '</small></div>');
    h.push('<div class="hu">总距离</div>');
  } else if(n.activeMs){
    h.push('<div class="bignum">' + fmtDurMs(n.activeMs) + '</div>');
    h.push('<div class="hu">总时长</div>');
  }
  // 三格汇总
  var cells3 = [];
  if(n.activeMs) cells3.push([fmtDurMs(n.activeMs), '运动时长']);
  if(n.avgHr != null) cells3.push([Math.round(n.avgHr) + '<small> bpm</small>', '平均心率']);
  if(n.calories != null) cells3.push([Math.round(n.calories) + '<small> 千卡</small>', '总消耗']);
  if(cells3.length){
    h.push('<div class="sumrow" style="margin-top:14px">' + cells3.map(function(c){
      return '<div><div class="sv">' + c[0] + '</div><div class="sk">' + c[1] + '</div></div>';
    }).join('') + '</div>');
  }
  h.push('</div>');

  // 详细指标网格
  var cells = [];
  if(n.avgPace) cells.push(['平均配速', fmtPaceSec(n.avgPace), '']);
  if(n.bestPace) cells.push(['最快配速', fmtPaceSec(n.bestPace), '']);
  if(n.maxHr != null) cells.push(['最高心率', Math.round(n.maxHr), 'bpm']);
  if(n.minHr != null) cells.push(['最低心率', Math.round(n.minHr), 'bpm']);
  if(n.steps != null) cells.push(['步数', Math.round(n.steps), '步']);
  if(n.stepsRate != null) cells.push(['平均步频', Math.round(n.stepsRate), '步/分']);
  if(n.stepsRateMax != null) cells.push(['最高步频', Math.round(n.stepsRateMax), '步/分']);
  if(n.avgSpeed != null) cells.push(['平均速度', fmtNum(n.avgSpeed*3.6,1), 'km/h']);
  if(n.maxSpeed != null) cells.push(['最高速度', fmtNum(n.maxSpeed*3.6,1), 'km/h']);
  if(n.ascent) cells.push(['累计爬升', fmtNum(n.ascent,1), 'm']);
  if(n.descent) cells.push(['累计下降', fmtNum(n.descent,1), 'm']);
  if(n.altMax != null) cells.push(['最高海拔', fmtNum(n.altMax,1), 'm']);
  if(n.caloriesBase) cells.push(['基础消耗', Math.round(n.caloriesBase), '千卡']);
  if(n.vo2Max) cells.push(['最大摄氧量', n.vo2Max, 'ml/kg']);
  if(n.recoveryTime){
    // 华为 recoveryTime 单位是**分钟**（如 1020 = 17 小时）
    var recMin = Math.round(n.recoveryTime);
    var recTxt = recMin >= 60 ? (fmtNum(recMin/60, 1) + ' 小时') : (recMin + ' 分钟');
    cells.push(['建议恢复', recTxt, '']);
  }
  if(n.loadPeak) cells.push(['训练负荷', n.loadPeak, '']);
  if(n.aerobicStress) cells.push(['有氧训练压力', fmtNum(n.aerobicStress,1), '']);
  if(n.stride) cells.push(['平均步幅', fmtNum(n.stride,0), 'cm']);
  if(n.gct) cells.push(['触地时间', fmtNum(n.gct,0), 'ms']);
  if(cells.length){
    h.push('<div class="section" style="padding:0"><div class="kv2">');
    cells.forEach(function(c){
      h.push('<div class="cell"><div class="ck">' + esc(c[0]) + '</div><div class="cv">' +
        c[1] + (c[2] ? '<small>' + c[2] + '</small>' : '') + '</div></div>');
    });
    h.push('</div></div>');
  }

  // 心率区间时长分布
  if(n.zones && n.zones.length){
    var tot = n.zones.reduce(function(a,b){ return a+b.sec; }, 0);
    if(tot > 0){
      h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:8px">' +
        '心率区间时长 <span class="muted" style="font-weight:400">共 ' + Math.round(tot/60) + ' 分钟</span></div>');
      h.push('<div class="seglist">');
      n.zones.forEach(function(z, i){
        var pct = z.sec/tot*100;
        h.push('<div class="segrow"><span class="sw" style="background:' +
          HChart.palette[i % HChart.palette.length] + '"></span>' +
          '<span class="sn">' + esc(z.name) + '</span>' +
          '<span class="sm">' + fmtDurSec(z.sec) + '</span>' +
          '<span class="sp">' + fmtNum(pct,0) + '%</span></div>');
      });
      h.push('</div></div>');
    }
  }

  // 分段配速（paceMap）—— 用 HTML 行渲染，避免 SVG 里文字右侧被裁
  if(n.paceMap){
    var keys = Object.keys(n.paceMap);
    if(keys.length > 1){
      var parsed = keys.map(function(k){
        return { km: Number(k), sec: Number(n.paceMap[k]) };
      }).filter(function(x){ return isFinite(x.km) && isFinite(x.sec) && x.sec > 0; })
        .sort(function(a,b){ return a.km - b.km; });
      if(parsed.length > 1){
        var totalKm = n.distance != null ? n.distance/1000 : parsed[parsed.length-1].km;
        var maxSec = Math.max.apply(null, parsed.map(function(x){ return x.sec; }));
        var minSec = Math.min.apply(null, parsed.map(function(x){ return x.sec; }));
        h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:10px">' +
          '分段配速 <span class="muted" style="font-weight:400">每公里用时</span></div>');
        parsed.forEach(function(x, i){
          // 最后一节若不满 1km：标注实际距离
          var isLast = (i === parsed.length - 1);
          var label;
          if(i === 0){
            label = '第 1 km';
          } else {
            var prevKm = parsed[i-1].km;
            var segLen = x.km - prevKm;
            if(isLast && segLen < 0.995 && segLen > 0.01){
              label = '最后 ' + (Math.round(segLen*100)/100) + ' km';
            } else {
              label = '第 ' + Math.round(x.km) + ' km';
            }
          }
          // 条长按配速归一（配速越快条越长更直观 → 用反向）
          var span = Math.max(0.001, maxSec - minSec);
          var pct = 55 + 45 * (1 - (x.sec - minSec) / span);   // 55~100%
          var tone = x.sec === minSec ? '#3EE0A0' : (x.sec === maxSec ? '#FF6E90' : '#4CC2FF');
          h.push('<div style="display:flex;align-items:center;gap:9px;margin:7px 0">' +
            '<div style="flex:none;width:66px;font-size:11.5px;color:var(--tx2);text-align:right">' +
              esc(label) + '</div>' +
            '<div style="flex:1;height:9px;background:rgba(255,255,255,.06);border-radius:5px;overflow:hidden">' +
              '<i style="display:block;height:100%;width:' + pct.toFixed(1) + '%;background:' + tone +
              ';border-radius:5px"></i></div>' +
            '<div style="flex:none;width:52px;font-size:12px;font-weight:600;color:var(--tx)">' +
              esc(fmtPaceSec(x.sec)) + '</div>' +
          '</div>');
        });
        if(totalKm && parsed[parsed.length-1].km < totalKm - 0.005){
          h.push('<div class="muted" style="margin-top:8px;font-size:11.5px">' +
            '总距离 ' + (Math.round(totalKm*100)/100) + ' km</div>');
        }
        h.push('</div>');
      }
    }
  }

  // 当前运动能力（跑力等）
  if(DATA.perf && !DATA.perf.error){
    var pf2 = DATA.perf;
    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">当前运动能力</div>' +
      '<div class="kv"><span class="k">跑力指数</span><span class="v">' + fmtNum(pf2.runningAbility,1) + '</span></div>' +
      '<div class="kv"><span class="k">体能</span><span class="v">' + fmtNum(pf2.fitness,1) + '</span></div>' +
      '<div class="kv"><span class="k">疲劳</span><span class="v">' + fmtNum(pf2.fatigue,1) + '</span></div>' +
      '</div>');
  }

  // 与其他运动对比
  var others = DATA.acts.filter(function(x){ return actKey(x) !== key; }).map(normAct)
    .filter(function(x){ return x.type === n.type && x.activeMs; });
  if(others.length >= 2){
    var avgDur = others.reduce(function(a,b){ return a+b.activeMs; }, 0)/others.length;
    var diff = (n.activeMs - avgDur)/60000;
    h.push('<div class="notice"><b>与你近期的 ' + actNameOf(raw) + ' 对比</b><br>' +
      '本次时长 ' + fmtDurMs(n.activeMs) + '，平均 ' + fmtDurMs(avgDur) + '，' +
      (diff>=0 ? '多 ' : '少 ') + Math.abs(Math.round(diff)) + ' 分钟</div>');
  }

  // 心率 / 配速曲线容器（异步拉详情后填充）
  h.push('<div id="detailCharts"></div>');

  h.push('<div class="muted center" style="margin-top:10px">数据来自华为运动健康云</div>');

  host.innerHTML = h.join('');
  host.className = '';
  if(list) list.className = 'hidden';
  window.scrollTo(0, 0);
  loadDetailCharts(raw, n);
}

/** 拉取单次运动的高频采样点，画心率/配速曲线 */
function loadDetailCharts(raw, n){
  var box = document.getElementById('detailCharts');
  if(!box || !raw) return;

  // 1) 记录本身可能就带 detailData（华为列表接口有时直接给采样点）
  var local = parseSamples([raw]);
  if(local.hr.length >= 3 || local.speed.length >= 3 || local.cadence.length >= 3){
    renderDetailCharts(box, [raw], n);
    return;
  }

  // 2) 本地没有 → 拉详情接口
  if(!raw.startTime || !raw.endTime){ box.innerHTML = ''; return; }
  box.innerHTML = '<div class="card center muted"><span class="spin"></span> 正在加载曲线…</div>';
  var key = n.type + ':' + Number(raw.startTime) + ':' + Number(raw.endTime);
  callAsync('detail:' + key, 1).then(function(r){
    if(!r || r.ok === false){ box.innerHTML = ''; return; }
    renderDetailCharts(box, r.data, n);
  }).catch(function(){ box.innerHTML = ''; });
}


/** 从详情响应里抽心率/步频/配速采样序列 */
function parseSamples(list){
  var series = { hr: [], cadence: [], speed: [], altitude: [], calories: [], power: [], track: [] };
  if(!Array.isArray(list)) return series;
  var byT = function(a,b){ return a.t - b.t; };

  var walk = function(sp){
    var t = Number(sp && sp.startTime);
    if(!isFinite(t)) return;
    if(t > 1e17) t = t / 1e6;        // 纳秒 → 毫秒
    else if(t > 1e14) t = t / 1e3;
    var dn = String((sp && sp.dataTypeName) || '');
    (sp.value || []).forEach(function(v){
      var fv = (v.floatValue != null) ? Number(v.floatValue)
             : (v.integerValue != null) ? Number(v.integerValue)
             : (v.longValue != null) ? Number(v.longValue) : null;
      if(fv == null || !isFinite(fv)) return;
      var fn = String(v.fieldName || '');
      var bucket = null;
      if(/exercise_heart_rate|recovery_heart_rate/.test(dn) && /bpm|heartRate/i.test(fn)) bucket = 'hr';
      else if(/steps\.rate/.test(dn) && fn === 'avg') bucket = 'cadence';
      else if(/\.speed(\.|$)/.test(dn) && /avg|speed/i.test(fn)) bucket = 'speed';
      else if(/altitude/.test(dn) && /altitude|avg/i.test(fn)) bucket = 'altitude';
      else if(/calories/.test(dn) && /total|calories/i.test(fn)) bucket = 'calories';
      else if(/analog_power|\.power/.test(dn) && /power|avg/i.test(fn)) bucket = 'power';
      if(bucket) series[bucket].push({ t: t, v: fv });

      // GPS 轨迹：经纬度成对出现
      if(/location\.sample|gps|location/i.test(dn)){
        if(/^latitude$|lat/i.test(fn) && Math.abs(fv) <= 90) series.track.push({ t: t, lat: fv, lon: null });
        else if(/^longitude$|lon|lng/i.test(fn) && Math.abs(fv) <= 180) series.track.push({ t: t, lat: null, lon: fv });
      }
    });
  };

  list.forEach(function(item){
    if(!item) return;
    // 采样容器：details（详情接口）/ detailData（列表接口）都支持
    var containers = [];
    if(Array.isArray(item.details)) containers = containers.concat(item.details);
    if(Array.isArray(item.detailData)) containers = containers.concat(item.detailData);
    containers.forEach(function(det){
      (det.samplePoints || []).forEach(walk);
    });
  });

  Object.keys(series).forEach(function(k){ series[k].sort(byT); });

  // 合并 GPS 点为 {t, lat, lon}
  if(series.track.length){
    var pts = [], cur = null;
    series.track.forEach(function(p){
      if(p.lat != null){
        cur = { t: p.t, lat: p.lat, lon: null };
        pts.push(cur);
      } else if(p.lon != null && cur && cur.lon == null && Math.abs(p.t - cur.t) < 3000){
        cur.lon = p.lon;
      }
    });
    series.track = pts.filter(function(p){ return p.lat != null && p.lon != null; });
  }
  return series;
}

/** 把一组采样画成曲线卡片 */
function chartCard(title, sub, pts, color, unit, startMs, extra, invert){
  if(!pts || pts.length < 3) return '';
  var vals = pts.map(function(p){ return p.v; });
  var labels = pts.map(function(p){
    var m = Math.max(0, Math.round((p.t - startMs) / 60000));
    return m + '分';
  });
  var mx = Math.max.apply(null, vals), mn = Math.min.apply(null, vals);
  var agg = '<div class="muted" style="margin-top:6px;font-size:11.5px">' +
    '最高 ' + fmtNum(mx, 1) + ' · 最低 ' + fmtNum(mn, 1) +
    (unit ? ' ' + unit : '') + (extra ? ' · ' + extra : '') + '</div>';
  return '<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:8px">' +
    esc(title) + (sub ? ' <span class="muted" style="font-weight:400">' + esc(sub) + '</span>' : '') +
    '</div>' + HChart.area({points: vals, labels: labels, color: color, height: 140, invert: !!invert}) + agg + '</div>';
}

/** 用华为心率阈值生成 5 个分区（含颜色/名称），用于曲线着色 */
function buildHrZones(){
  var z = DATA.zones;
  // 没有华为阈值但手动设了最大心率时，也能按百分比分区
  if((!z || !Object.keys(z).length) && !myMaxHr()) return null;
  if(!z) z = {};
  var g = function(k){ var v = z[k]; return (v==null) ? null : num2(v); };
  var warm = g('warm_up'), fat = g('fat_burn'), aero = g('aerobic'),
      anaer = g('anaerobic'), mx = g('max');
  if(!mx){ var mm = myMaxHr(); if(mm) mx = mm.v; }
  if(!mx) return null;
  var defs = [
    {max: warm || fat || mx*0.6, color: '#4CC2FF', name: '热身'},
    {max: fat || aero || mx*0.7, color: '#3EE0A0', name: '燃脂'},
    {max: aero || anaer || mx*0.8, color: '#FFB454', name: '有氧'},
    {max: anaer || mx*0.9, color: '#FF8C5A', name: '无氧'},
    {max: mx, color: '#FF6E90', name: '极限'}
  ].filter(function(d){ return d.max > 0; });
  // 保证单调递增
  var last = 0;
  defs.forEach(function(d){
    if(d.max <= last) d.max = last + 1;
    last = d.max;
  });
  return defs;
}

function renderDetailCharts(box, data, n){
  var sm = parseSamples(data);
  var startMs = n.start ? n.start.getTime() : 0;
  var h = [];

  // 1) 心率（按分区着色）
  if(sm.hr.length >= 3){
    var zoneDefs = buildHrZones();
    var hrVals = sm.hr.map(function(p){ return p.v; });
    var hrLabels = sm.hr.map(function(p){
      return Math.max(0, Math.round((p.t - startMs) / 60000)) + '分';
    });
    var chart = (zoneDefs && zoneDefs.length && window.HChart.zoneLine)
      ? HChart.zoneLine({points: hrVals, labels: hrLabels, zones: zoneDefs, height: 150})
      : HChart.area({points: hrVals, labels: hrLabels, color: '#FF6E90', height: 150});
    var legend = (zoneDefs && zoneDefs.length)
      ? '<div class="lgd" style="margin-top:6px">' + zoneDefs.map(function(z){
          return '<span><i style="background:' + z.color + '"></i>' + esc(z.name) + '</span>';
        }).join('') + '</div>' : '';
    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:8px">' +
      '心率曲线 <span class="muted" style="font-weight:400">bpm · ' + sm.hr.length + ' 个采样</span></div>' +
      chart + legend +
      '<div class="muted" style="margin-top:6px;font-size:11.5px">最高 ' +
      Math.round(Math.max.apply(null, hrVals)) + ' · 最低 ' +
      Math.round(Math.min.apply(null, hrVals)) + ' bpm</div></div>');
  }

  // 2) 步频
  h.push(chartCard('步频曲线', '步/分', sm.cadence, '#3EE0A0', '步/分', startMs));

  // 3) 配速（把速度 m/s 转成 分'秒"/km，画「越快越靠上」）
  if(sm.speed.length >= 3){
    // 速度 m/s → 每公里用时。过滤静止/极慢段：低于 0.8 m/s 基本是停下，
    // 直接换算会得到 20 分/公里这种离谱值（截图里的 1798 秒）。
    var MIN_SPEED = 0.8, MAX_PACE = 1200;
    var pacePts = [];
    sm.speed.forEach(function(p){
      if(!(p.v >= MIN_SPEED)) return;
      var pace = 1000 / p.v;
      if(!isFinite(pace) || pace <= 0 || pace > MAX_PACE) return;
      pacePts.push({ t: p.t, v: pace });
    });
    if(pacePts.length >= 3){
      var avgPace = pacePts.reduce(function(a,b){ return a + b.v; }, 0) / pacePts.length;
      var labelsP = pacePts.map(function(p){
        return Math.max(0, Math.round((p.t - startMs) / 60000)) + '分';
      });
      var valsP = pacePts.map(function(p){ return p.v; });
      var mxP = Math.max.apply(null, valsP), mnP = Math.min.apply(null, valsP);
      h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:8px">' +
        '配速曲线 <span class="muted" style="font-weight:400">每公里用时 · 越靠上越快</span></div>' +
        HChart.area({points: valsP, labels: labelsP, color: '#4CC2FF', height: 140, invert: true,
          yFormat: function(v){ return fmtPaceSec(v); }}) +
        '<div class="muted" style="margin-top:6px;font-size:11.5px">最快 ' + fmtPaceSec(mnP) +
        ' · 最慢 ' + fmtPaceSec(mxP) + ' · 平均 ' + fmtPaceSec(avgPace) + '</div></div>');
    }
  }

  // 4) 海拔
  h.push(chartCard('海拔曲线', 'm', sm.altitude, '#FFB454', 'm', startMs));

  // 4b) 功率（华为 analog_power，骑行/部分跑步有）
  if(sm.power && sm.power.length >= 3){
    h.push(chartCard('功率曲线', 'W', sm.power, '#8B7CFF', 'W', startMs));
  }

  // 4c) GPS 轨迹（无底图，只画路线形状）
  if(sm.track && sm.track.length >= 5 && window.HChart && HChart.track){
    h.push('<div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">' +
      'GPS 轨迹 <span class="muted" style="font-weight:400">' + sm.track.length + ' 个点</span></div>' +
      HChart.track({ points: sm.track, height: 190 }) +
      '<div class="muted" style="margin-top:4px;font-size:11px">无地图底图，仅显示路线形状；' +
      '<span style="color:var(--green,#3EE0A0)">绿=起点</span> / ' +
      '<span style="color:var(--pink,#FF6E90)">红=终点</span></div></div>');
  }

  // 5) 累计消耗
  h.push(chartCard('累计消耗', '千卡', sm.calories, '#B98BFF', '千卡', startMs));

  if(!h.filter(Boolean).length){
    h = ['<div class="notice">这次运动没有高频采样数据。' +
         '华为只为部分运动类型 / 设备保存逐点曲线（跑步机、力量训练通常没有）。</div>'];
  }
  box.innerHTML = h.filter(Boolean).join('');
}

function closeSportDetail(){
  var det = document.getElementById('sportDetail');
  var list = document.getElementById('sportList');
  if(det) det.className = 'hidden';
  if(list) list.className = '';
  window.scrollTo(0, 0);
}

function fmtPb(name, v){
  if(v==null) return '-';
  name = String(name);
  if(name.indexOf('Distance')>=0) return (Number(v)/1000).toFixed(2)+' 公里';
  if(name.indexOf('Pace')>=0) return fmtPace(v);
  if(name.indexOf('Time')>=0) return fmtDurMs(Number(v)*1000);
  return String(v);
}
/** 比赛用时：<1h → 26'53"；≥1h → 2:00:01 */
function fmtRaceTime(sec){
  var n = Number(sec);
  if(!isFinite(n) || n <= 0) return '—';
  n = Math.round(n);
  var hh = Math.floor(n/3600), mm = Math.floor((n%3600)/60), ss = n % 60;
  var p2 = function(v){ return v < 10 ? '0'+v : ''+v; };
  if(hh > 0) return hh + ':' + p2(mm) + ':' + p2(ss);
  return mm + "'" + p2(ss) + '"';
}

function fmtPace(sec){
  var n = Number(sec);
  if(!isFinite(n)) return '-';
  var m = Math.floor(n/60), s2 = Math.round(n%60);
  return m+"'"+(s2<10?'0'+s2:s2)+"\"";
}

/* ============ AI 问答 ============ */
var CHAT = [];

/** 复制文本：剪贴板 API → execCommand → prompt 兜底 */
function copyText(t){
  var done = function(){ toast2('已复制到剪贴板'); };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(t).then(done, function(){ legacy(); });
    return;
  }
  legacy();
  function legacy(){
    var ta = document.createElement('textarea');
    ta.value = t; ta.style.position='fixed'; ta.style.opacity='0';
    document.body.appendChild(ta); ta.select();
    try{ document.execCommand('copy'); done(); }
    catch(e){ window.prompt('复制以下内容：', t); }
    document.body.removeChild(ta);
  }
}
function toast2(msg){
  if(window.TricyBridge && window.TricyBridge.toast){
    try{ window.TricyBridge.toast(msg); return; }catch(e){}
  }
  var t = document.createElement('div');
  t.textContent = msg;
  t.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:96px;' +
    'background:#222E3B;color:#E6EAF0;padding:9px 16px;border-radius:999px;font-size:13px;' +
    'z-index:99;box-shadow:0 4px 16px rgba(0,0,0,.4)';
  document.body.appendChild(t);
  setTimeout(function(){ t.remove && t.remove(); }, 1800);
}

/** 从最近 28 天活动估算「周跑量（km）」，用于训练计划起点 */
function recentWeeklyKm(){
  var acts = DATA.acts || [];
  if(!acts.length) return null;
  var cutoff = Date.now() - 28 * 86400e3;
  var total = 0, days = {};
  acts.forEach(function(a){
    var n = normAct(a);
    if(!n.start || n.start.getTime() < cutoff) return;
    if(n.distance == null || n.distance <= 0) return;
    total += n.distance / 1000;
    days[n.start.toDateString()] = 1;
  });
  if(total <= 0) return null;
  // 用实际跨度天数归一（至少 7 天），避免刚开始用 App 时虚高
  var span = Math.max(7, Math.min(28, Object.keys(days).length * 2));
  return Math.round(total / span * 7 * 10) / 10;
}

/** 账号脱敏：13800138000 → 138****8000 */
function maskAccount(acc){
  var a = String(acc || '');
  if(a.length <= 6) return a;
  return a.slice(0, 3) + '****' + a.slice(-4);
}

function renderMe(){
  var host = $('#meBody'); if(!host) return;
  var h = [];
  h.push('<div class="section">');

  // 账号
  h.push('<h2>华为账号</h2><div class="card">');
  if(has() && window.TricyBridge.getToken && window.TricyBridge.getToken()){
    var at = 0;
    try{ at = Number(window.TricyBridge.getTokenAt()) || 0; }catch(e){}
    h.push('<div class="kv"><span class="k">登录状态</span><span class="v tone-good">已登录</span></div>');
    if(at) h.push('<div class="kv"><span class="k">登录时间</span><span class="v">'+esc(new Date(at).toLocaleString())+'</span></div>');
    // 自动登录凭据状态
    var credOn = false, credAcc = '', credOk = false;
    try{
      credOn = !!(has() && window.TricyBridge.credEnabled && window.TricyBridge.credEnabled());
      credAcc = (has() && window.TricyBridge.credAccount) ? (window.TricyBridge.credAccount() || '') : '';
      credOk = !!(has() && window.TricyBridge.credAvailable && window.TricyBridge.credAvailable());
    }catch(e){}
    // 会话固化状态（Cookie + 令牌 + refresh_token）
    var sess = null;
    try{ if(has() && window.TricyBridge.sessionStatus) sess = JSON.parse(window.TricyBridge.sessionStatus() || '{}'); }catch(e){}
    // 真正的「可免登录」= SSO 票据 + 未过期 token；
    // 只有 Cookie 但无 SSO 票据，说明续期能力不可靠，不能报「已固化」（之前就是误报）
    var sessOk = !!(sess && sess.hasSso && sess.hasToken && !sess.maybeExpired);
    var sessPart = !!(sess && (sess.hasSso || sess.hasToken));
    h.push('<div class="kv" style="margin-top:8px"><span class="k">免登录</span>' +
      '<span class="v ' + (sessOk ? 'tone-good' : (sessPart ? 'tone-warn' : '')) + '">' +
      (sessOk ? '已固化登录态' : (sessPart ? '不完整，需重新登录' : '未固化')) + '</span></div>');
    if(sess){
      h.push('<div class="muted" style="font-size:11px;line-height:1.8;margin-top:2px">' +
        '· SSO 票据 ' + (sess.hasSso ? '已保存（可免密自动登录）' : '未保存') + '<br>' +
        '· 登录 Cookie ' + (sess.hasCookie ? '已保存' : '未保存') + '<br>' +
        '· 当前令牌 ' + (sess.hasToken ? (sess.maybeExpired ? '可能已过期（点右上角「点击登录」）' : '有效') : '无') +
        '</div>');
    }
    // 自检：token 到底能不能被取数代码读到（回答「是不是真固化了」）
    var chk = null;
    try{ if(has() && window.TricyBridge.verifySession) chk = JSON.parse(window.TricyBridge.verifySession() || '{}'); }catch(e){}
    if(chk){
      var okAll = chk.ok && chk.same && chk.hasSso;
      h.push('<div class="kv" style="margin-top:6px"><span class="k">自检</span>' +
        '<span class="v ' + (okAll ? 'tone-good' : 'tone-warn') + '">' +
        (okAll ? '通过（取数可读到 token）' : '未通过，需重新登录') + '</span></div>');
      h.push('<div class="muted" style="font-size:10.5px;line-height:1.7;margin-top:2px">' +
        '· 取数读取长度 ' + (chk.bridgePrefLen || 0) + ' 字符' +
        ((chk.bridgePrefLen || 0) > 20 ? ' ✅' : ' ❌ 读不到') + '<br>' +
        '· 存储一致性 ' + (chk.same ? '✅ 两边一致' : '❌ 不一致') + '<br>' +
        '· SSO 票据 ' + (chk.hasSso ? '✅' : '❌') +
        ' · 令牌' + (chk.maybeExpired ? '可能过期' : '有效') +
        '</div>');
    }
    h.push('<div class="help" style="margin-top:4px">' +
      '华为 access_token 约 1 小时过期；App 会把登录 Cookie（CASTGC 等）固化并在每次启动时注入，' +
      '配合「信任设备」可免密自动登录。</div>');
    // 登录入口统一为顶栏右上角的「点击登录」按钮，
    // 这里只保留状态展示，避免出现多个重复的登录/续期/重试入口。
    h.push('<div class="help" style="margin-top:4px">' +
      '需要重新登录时，点右上角「点击登录」：会先尝试后台自动登录，' +
      '失败后会提示你打开华为登录页；已记住的账号密码会自动填入，点一下「登录」即可。</div>');

    // 次要操作：列表式，避免挤成一排
    h.push('<div class="act-list">');
    h.push('<div class="act-item" onclick="P.showLoginDump()">' +
      '<div class="ai-main"><div class="ai-t">登录诊断</div>' +
      '<div class="ai-s">查看网页端保存了哪些登录信息</div></div>' +
      '<span class="ai-arr">›</span></div>');
    h.push('<div class="act-item" onclick="P.showLog()">' +
      '<div class="ai-main"><div class="ai-t">调试日志</div>' +
      '<div class="ai-s">记录取数/登录过程，可导出，3 天后自动清理</div></div>' +
      '<span class="ai-arr">›</span></div>');
    h.push('<div class="act-item" onclick="P.checkUpdate(true)">' +
      '<div class="ai-main"><div class="ai-t">检查更新</div>' +
      '<div class="ai-s" id="verLine">当前版本 ' + esc(curVersion()) + '</div></div>' +
      '<span class="ai-arr">›</span></div>');
    if(credOk){
      h.push('<div class="act-item" onclick="P.clearCred()">' +
        '<div class="ai-main"><div class="ai-t">清除保存的密码</div>' +
        '<div class="ai-s">下次需要手动输入密码</div></div>' +
        '<span class="ai-arr">›</span></div>');
    } else {
      h.push('<div class="act-item" onclick="P.saveCredNow()">' +
        '<div class="ai-main"><div class="ai-t">保存账号密码</div>' +
        '<div class="ai-s">保存后可自动填入，免手动输入</div></div>' +
        '<span class="ai-arr">›</span></div>');
    }
    h.push('</div>');

    // 危险操作单独放到底部，弱化呈现
    h.push('<div class="act-danger">' +
      '<button class="btn danger sm" onclick="P.logout()">退出登录</button></div>');
  } else {
    h.push('<div class="muted" style="margin-bottom:10px">还没登录华为账号。点右上角「点击登录」会先尝试后台自动登录，失败再打开华为官方登录页，' +
      '已保存的账号密码会自动填入，完成登录后自动拿回访问令牌。所有数据只存本机。</div>');
    // 未登录也可以先录入，登录页会自动填入
    var credSaved = false;
    try{ credSaved = !!(has() && window.TricyBridge.credAvailable && window.TricyBridge.credAvailable()); }catch(e){}
    if(!credSaved){
      h.push('<div class="act-list" style="margin-top:12px">' +
        '<div class="act-item" onclick="P.saveCredNow()">' +
          '<div class="ai-main"><div class="ai-t">先录入账号密码</div>' +
          '<div class="ai-s">登录页会自动填入，省去手动输入</div></div>' +
          '<span class="ai-arr">›</span></div></div>');
    }
  }
  h.push('</div>');

  // 数据项
  h.push('<h2>数据项</h2><div class="card">');
  var items = [
    ['睡眠', DATA.sleep.length ? DATA.sleep.length+' 条' : (DATA.errors.sleep?'失败':'无')],
    ['静息心率', DATA.heart ? '有' : (DATA.errors.heart?'失败':'无')],
    ['睡眠 HRV', DATA.hrv ? '有' : (DATA.errors.hrv?'失败':'无')],
    ['压力', DATA.stress ? '有' : (DATA.errors.stress?'失败':'无')],
    ['心率区间', DATA.zones ? '有' : (DATA.errors.zones?'失败':'无')],
    ['运动记录', DATA.acts.length ? DATA.acts.length+' 条' : (DATA.errors.acts?'失败':'无')],
    ['运动能力', DATA.perf ? '有' : (DATA.errors.perf?'失败':'无')],
    ['体重', DATA.weight ? '有' : (DATA.errors.weight?'失败':'无')]
  ];
  h.push(items.map(function(it){
    var tone = it[1]==='失败' ? ' tone-bad' : (it[1]==='无' ? '' : ' tone-good');
    return '<div class="kv"><span class="k">'+esc(it[0])+'</span><span class="v'+tone+'">'+esc(it[1])+'</span></div>';
  }).join(''));
  if(Object.keys(DATA.errors).length) h.push(errBox());
  var dh = parseInt(gs('days','7'),10)||7;
  h.push('<div class="form-row" style="margin:12px 0 0"><label>查询天数（近 N 天）</label>' +
    '<button class="fake-select" onclick="P.pickDays()">' +
      '<span class="fs-val">近 ' + dh + ' 天</span><span class="fs-arrow">▾</span></button></div>');
  h.push('</div>');

  // AI 模型
  h.push('<h2 id="aiModelSec">AI 模型</h2><div class="card">');
  var prov = gs('aiProvider','openai');
  h.push('<div class="form-row"><label>协议</label>' +
    '<button class="fake-select" onclick="P.pickProvider()">' +
      '<span class="fs-val">' + (prov==='anthropic' ? 'Anthropic（Claude，/v1/messages）' : 'OpenAI 兼容（/chat/completions）') +
      '</span><span class="fs-arrow">▾</span></button>' +
    '<div class="help">OpenAI 兼容可接 OpenAI / DeepSeek / Moonshot / 通义 / 智谱 / Ollama 等</div></div>');
  h.push('<div class="form-row"><label>接口地址 Base URL</label><input id="aiBase" value="'+esc(gs('aiBase',''))+'" placeholder="https://api.openai.com/v1"></div>');
  h.push('<div class="form-row"><label>API Key</label><input id="aiKey" type="password" value="'+esc(gs('aiKey',''))+'" placeholder="sk-..."><div class="help">只存本机，不会上传到别处</div></div>');
  h.push('<div class="form-row"><label>模型</label>' +
    '<button class="fake-select" onclick="P.pickModel()">' +
      '<span class="fs-val" id="modelVal">' + esc(gs('aiModel','') || '点击选择模型') + '</span>' +
      '<span class="fs-arrow">▾</span></button>' +
    '<div class="rowend" style="margin-top:8px">' +
      '<button class="btn ghost sm" onclick="P.fetchModels()" id="fetchModelBtn">从接口获取模型列表</button>' +
    '</div>' +
    '<div class="help" id="modelHelp">填好 Base URL 与 API Key 后可点上面按钮自动拉取</div></div>');
  h.push('<div class="notice" style="margin:12px 0;font-size:11.5px;line-height:1.65">' +
    '提示词已内置：自动带上你的数据和运动健康知识库（心率区间、睡眠分期、' +
    '训练负荷、跑力、营养、损伤防护等），说清目标距离与成绩就能排课表。</div>');
  h.push('<div class="help" style="margin:-4px 0 10px">若已关闭思考仍长时间等待：可能是模型较慢，或该接口不认关闭思考的参数。' +
    'AI 设置里可查看发给模型的数据，调试日志会记录实际发送的关闭参数。</div>');
  h.push('<div class="rowend"><button class="btn ghost" onclick="P.testAi()">测试连通</button>'+
    '<button class="btn" onclick="P.saveAi()">保存</button></div>');
  h.push('</div>');

  // 个人资料（年龄 / 最大心率）——AI 心率区间需要
  h.push('<h2>个人资料</h2><div class="card">');
  var ageV = myAge();
  var mxInfo = myMaxHr();
  var hwMx = hwMaxHr();
  h.push('<div class="kv"><span class="k">年龄</span><span class="v">' +
    (ageV != null ? (ageV + ' 岁') : '<span class="muted">未填写</span>') + '</span></div>');
  h.push('<div class="form-row" style="margin-top:6px">' +
    '<button class="fake-select" onclick="P.editAge()">' +
      '<span class="fs-val">' + (ageV != null ? '修改年龄' : '填写年龄') + '</span>' +
      '<span class="fs-arrow">▾</span></button></div>');
  h.push('<div class="kv" style="margin-top:10px"><span class="k">最大心率</span><span class="v">' +
    (mxInfo ? (mxInfo.v + ' bpm') : '<span class="muted">未知</span>') + '</span></div>');
  h.push('<div class="muted" style="font-size:11.5px;margin-top:2px">' +
    (mxInfo ? ('来源：' + esc(mxInfo.src)) : '未取到') +
    (hwMx ? ('　华为实测：' + hwMx + ' bpm') : '') + '</div>');
  h.push('<div class="rowend" style="margin-top:10px">' +
    '<button class="btn ghost sm" onclick="P.editMaxHr()">手动设置最大心率</button>' +
    (myMaxHrManual() ? '<button class="btn ghost sm" onclick="P.clearMaxHr()">恢复自动</button>' : '') +
    '</div>');
  h.push('<div class="help" style="margin-top:8px">最大心率会优先用华为心率区间接口的值，' +
    '手动设置优先生效。用于给 AI 计算心率区间与训练强度。</div>');
  h.push('</div>');

  h.push('<h2>天气与定位</h2><div class="card">');
  var c0 = cityName();
  h.push('<div class="kv"><span class="k">定位</span><span class="v" id="geoVal">' +
    esc(geoText()) + '</span></div>');
  h.push('<div class="kv"><span class="k">当前天气</span><span class="v" id="wxVal">' +
    (WEATHER && WEATHER.ok ? esc(weatherLine()) : '—') + '</span></div>');
  h.push('<div class="help" style="margin-top:4px">定位和天气每 30 分钟自动刷新；回到 App 或点「重新定位并取天气」会立即刷新。</div>');
  h.push('<div class="rowend" style="margin-top:10px">' +
    '<button class="btn ghost sm" onclick="P.relocate()">重新定位并取天气</button></div>');
  h.push('<div class="form-row" style="margin-top:12px"><label>手动指定城市（备用）</label>' +
    '<button class="fake-select" onclick="P.editCity()">' +
      '<span class="fs-val">' + esc(c0 || '不指定（定位失败时用）') + '</span>' +
      '<span class="fs-arrow">▾</span></button>' +
    '<div class="help">默认自动定位，无需填写。定位不可用时可在这里指定城市。</div></div>');
  h.push('</div>');

  h.push('<h2>对话</h2><div class="card">');
  h.push('<div class="kv"><span class="k">本地历史</span><span class="v">'+CHAT.length+' 条</span></div>');
  h.push('<div class="rowend" style="margin-top:10px">'+
    '<button class="btn danger" onclick="P.clearChat()">清空对话记录</button></div>');
  h.push('</div>');

  // 数据导出（FIT 标准格式）
  h.push('<h2>导出运动数据</h2><div class="card">');
  h.push('<div class="muted" style="font-size:11.5px;margin-bottom:10px;line-height:1.6">' +
    '导出为 <b>zip 压缩包</b>，里面每个活动一个标准 <b>.fit</b> 文件' +
    '（Garmin Connect / Strava / Komoot 都能直接导入）。' +
    '当前本地共 ' + DATA.acts.length + ' 次运动。</div>');
  h.push('<div class="rowend" style="gap:8px;flex-wrap:wrap">');
  h.push('<button class="btn ghost sm" onclick="P.exportRange(\'day\')">今天</button>');
  h.push('<button class="btn ghost sm" onclick="P.exportRange(\'week\')">本周</button>');
  h.push('<button class="btn ghost sm" onclick="P.exportRange(\'month\')">本月</button>');
  h.push('<button class="btn sm" onclick="P.exportRange(\'all\')">全部</button>');
  h.push('</div>');
  h.push('<div id="exportHint" style="margin-top:10px"></div>');
  h.push('</div>');

  // 原始数据导出（排障用：看清华为到底返回了哪些字段）
  h.push('<h2>排障</h2><div class="card">');
  h.push('<div class="muted" style="margin-bottom:10px">导出华为云原始响应片段（JSON），用于排查字段/结构问题。内容会写进剪贴板。</div>');
  h.push('<div class="rowend">');
  h.push('<button class="btn ghost sm" onclick="P.exportRaw(\'sleep\')">导出睡眠原数据</button>');
  h.push('<button class="btn ghost sm" onclick="P.exportRaw(\'acts\')">导出运动原数据</button>');
  h.push('</div></div>');

  // 时区
  h.push('<h2>其他</h2><div class="card">');
  var curTz = gs('tz','+0800');
  h.push('<div class="form-row"><label>时区</label>' +
    '<input id="tzInp" value="' + esc(curTz) + '" oninput="P.tzPreview(this.value)">' +
    '<div class="help" id="tzHelp">当前：' + esc(tzLabel(curTz)) +
    ' · 按天取数用，例如 +0800</div></div>');
  h.push('<div class="rowend"><button class="btn ghost" onclick="P.saveTz()">保存时区</button></div>');
  h.push('</div>');

  h.push('<div class="notice" style="margin-top:14px"><b>关于</b><br>轻跑 v' + esc(curVersion()) +
    ' · 数据来自华为运动健康云（你的账号、你的数据），本地读取与打分，不经过第三方服务器。' +
    '评分算法参考 OpenVitals / WHOOP / Garmin Body Battery 的公开口径。</div>');
  h.push('</div>');
  host.innerHTML = h.join('');
}

var PROV_BASE = {openai:'https://api.openai.com/v1', anthropic:'https://api.anthropic.com'};
var MODEL_CACHE = [];

/** 把「我的」页里当前输入框的值先存下来（重绘前必调，否则选完模型 Base URL 会丢） */
function preserveAiForm(){
  var g = function(id){ var e = document.getElementById(id); return e ? e.value : null; };
  var base = g('aiBase'); if(base != null) ss('aiBase', base.trim());
  var key  = g('aiKey');  if(key  != null) ss('aiKey', key.trim());
}

/** 拉取模型列表（走原生桥，避免 CORS） */
function callAiModels(prov, base, key){
  if(!has()) return Promise.reject(new Error('没有原生桥'));
  var id = 'm' + (++asyncSeq);
  return new Promise(function(resolve, reject){
    asyncWaiters[id] = {resolve:resolve, reject:reject};
    try{ window.TricyBridge.aiModels(prov, base, key, id); }
    catch(e){ delete asyncWaiters[id]; reject(e); }
    setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; reject(new Error('请求超时')); } }, 30000);
  });
}

/** 思考模式：默认关闭（推理模型很慢、易把 token 花光导致空回答） */
function aiThinking(){
  return gs('aiThinking','0') === '1';
}

/** AI 设置面板里的天气状态：自动定位/天气也算已配置，不能只说“未设置” */
function aiWeatherLabel(){
  if(weatherUsable()){
    var g = savedGeo();
    return weatherLine() + (g && g.lat ? ' · 自动定位' : ' · 备用城市');
  }
  if(WEATHER && WEATHER.ok) return weatherLine() + '（数据已过期，正在刷新）';
  var g2 = savedGeo();
  if(g2 && g2.lat) return '已定位，正在获取天气…';
  var c = cityName();
  if(c) return c + ' · 备用城市（定位失败时使用）';
  return '未获取（定位失败时可手动指定备用城市）';
}

function aiCfg(){
  return { provider: gs('aiProvider','openai'), baseUrl: gs('aiBase',''),
    apiKey: gs('aiKey',''), model: gs('aiModel',''),
    temperature: 0.6,     // 固定：既要稳定也要有一点表达
    maxTokens: styleTokens(),
    thinking: aiThinking() };   // false → 请求里让服务端关掉思考
}

/* ---------------- 天气 ----------------
 * 用 open-meteo / wttr（免密钥）。
 * 天气与定位都只缓存 30 分钟：回到前台、打开首页、定时刷新、重新定位
 * 都会按新鲜度自动重新获取，而不是一直用旧坐标。
 */
var WEATHER = null;
var WEATHER_TTL_MS = 30 * 60 * 1000;
var GEO_TTL_MS = 30 * 60 * 1000;
var GEO_DENIED_SKIP_MS = 24 * 3600 * 1000;
var WEATHER_LOADING = null;
var WEATHER_FAIL_AT = 0;
var WEATHER_FAIL_SKIP_MS = 5 * 60 * 1000;
var LOCATING = null;
var GEO_FAIL_SKIP_MS = 5 * 60 * 1000;

function cityName(){ return (gs('city','') || '').trim(); }

function weatherCacheKey(){
  var d = new Date();
  return 'wx_' + d.getFullYear() + pad(d.getMonth()+1) + pad(d.getDate()) + pad(d.getHours());
}

function savedGeo(){
  try{ return JSON.parse(gs('geo','') || 'null'); }catch(e){ return null; }
}

function geoText(){
  var g = savedGeo();
  if(!g || !g.lat) return '未定位';
  var age = g.at ? (Date.now() - g.at) : 0;
  return '已定位 · 精度 ' + Math.round(g.acc || 0) + 'm' +
    (g.at ? (' · ' + hm(new Date(g.at)) + ' 更新') : '') +
    (g.at && age >= GEO_TTL_MS ? '（定位较旧，会自动重试）' : '');
}

function geoFresh(g){
  return !!(g && g.lat && g.lon && g.at && (Date.now() - g.at) < GEO_TTL_MS);
}

/** 自动定位失败后的冷却：避免每分钟都等一次 12 秒定位 */
function geoRetryBlocked(g){
  return !!(g && g.fail && g.triedAt &&
    (Date.now() - g.triedAt) < GEO_FAIL_SKIP_MS);
}

/** 记录一次定位失败（保留上次位置用于显示，但不再把它当新鲜定位） */
function markGeoFailure(){
  var g = savedGeo();
  if(!g || !g.lat) return;
  g.triedAt = Date.now();
  g.fail = 1;
  try{ ss('geo', JSON.stringify(g)); }catch(e){}
  renderGeoInfo();
}

function renderGeoInfo(){
  var el = document.getElementById('geoVal');
  if(el) el.textContent = geoText();
}

function weatherLine(){
  if(!WEATHER || !WEATHER.ok) return '—';
  return Math.round(WEATHER.temp) + '℃ ' + (WEATHER.text || '') +
    (WEATHER.city ? (' · ' + WEATHER.city) : '');
}

function renderWeatherValue(){
  var el = document.getElementById('wxVal');
  if(el) el.textContent = weatherLine();
}

/** 天气数据本身是否新鲜（用于 AI/界面，不要求定位也新鲜） */
function weatherUsable(){
  var w = WEATHER;
  if(!w || !w.ok) return false;
  var wt = Number(w.at) || 0;
  return wt > 0 && (Date.now() - wt) < WEATHER_TTL_MS;
}

/**
 * 是否需要（重新）定位和取天气：
 * 天气过期，或天气还新但定位已过期（可能换了城市）。
 * 自动定位失败/被拒后在冷却期内视为可用，避免每分钟重复弹权限或等 12 秒。
 */
function weatherFresh(){
  if(!weatherUsable()) return false;
  var g = savedGeo();
  if(!g || !g.lat || !g.lon) return true;
  if(geoFresh(g)) return true;
  if(geoRetryBlocked(g)) return true;
  var denied = Number(gs('geoDeniedAt','0')) || 0;
  if(denied && (Date.now() - denied) < GEO_DENIED_SKIP_MS) return true;
  return false;
}

/** 取坐标：30 分钟内直接用；过期自动向系统重新定位（带失败冷却） */
function getCoords(force){
  var saved = savedGeo();
  if(!force && saved && saved.lat && saved.lon){
    if(geoFresh(saved) || geoRetryBlocked(saved)) return Promise.resolve(saved);
    var denied0 = Number(gs('geoDeniedAt','0')) || 0;
    if(denied0 && (Date.now() - denied0) < GEO_DENIED_SKIP_MS) return Promise.resolve(saved);
  }
  if(!has()) return Promise.resolve(saved && saved.lat ? saved : null);
  if(LOCATING) return LOCATING;
  var id = 'g' + (++asyncSeq);
  LOCATING = new Promise(function(resolve){
    var finish = function(val){
      LOCATING = null;
      resolve(val);
    };
    asyncWaiters[id] = {
      resolve: function(r){
        if(r && r.ok && r.lat && r.lon){
          // ⚠️ 必须用系统给的定位时间，不能写 Date.now()：
          // 强制刷新失败时原生会退回旧位置；写成当前时间会让旧位置看起来“刚更新”。
          var fixedAt = Number(r.at) || 0;
          if(!fixedAt || fixedAt > Date.now() + 60000) fixedAt = Date.now();
          var stale = (Date.now() - fixedAt) >= GEO_TTL_MS;
          var g = { lat:r.lat, lon:r.lon, acc:r.acc, at:fixedAt,
                    triedAt:Date.now(), fail: stale ? 1 : 0 };
          try{ ss('geo', JSON.stringify(g)); }catch(e){}
          ss('geoDeniedAt','');
          renderGeoInfo();
          finish(g);
        } else {
          var em = String((r && r.error) || '');
          if(/权限|denied|permission/i.test(em)) ss('geoDeniedAt', String(Date.now()));
          markGeoFailure();
          // 定位失败：退回上次坐标，至少还能显示大致天气
          finish(saved && saved.lat ? saved : null);
        }
      },
      reject: function(){
        markGeoFailure();
        finish(saved && saved.lat ? saved : null);
      }
    };
    try{
      // 优先用强制刷新接口，绕开原生 30 分钟最近位置缓存
      if(window.TricyBridge.locateFreshAsync) window.TricyBridge.locateFreshAsync(id);
      else window.TricyBridge.locateAsync(id);
    }catch(e){
      delete asyncWaiters[id];
      markGeoFailure();
      finish(saved && saved.lat ? saved : null);
    }
    setTimeout(function(){
      if(asyncWaiters[id]){
        delete asyncWaiters[id];
        markGeoFailure();
        finish(saved && saved.lat ? saved : null);
      }
    }, 30000);
  });
  return LOCATING;
}

/** 按坐标请求天气 */
function fetchWeatherByCoord(lat, lon){
  var id = 'w' + (++asyncSeq);
  return new Promise(function(resolve){
    asyncWaiters[id] = {
      resolve: function(r){ resolve(r && r.ok ? r : null); },
      reject: function(){ resolve(null); }
    };
    try{ window.TricyBridge.weatherByCoordAsync(lat, lon, id); }
    catch(e){ delete asyncWaiters[id]; resolve(null); }
    setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 20000);
  });
}

/** 按手动城市请求天气 */
function fetchWeatherByCity(city){
  var id = 'w' + (++asyncSeq);
  return new Promise(function(resolve){
    asyncWaiters[id] = {
      resolve: function(r){ resolve(r && r.ok ? r : null); },
      reject: function(){ resolve(null); }
    };
    try{ window.TricyBridge.weatherAsync(city, id); }
    catch(e){ delete asyncWaiters[id]; resolve(null); }
    setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 20000);
  });
}

function saveWeather(r){
  r._day = weatherCacheKey();
  WEATHER = r;
  try{ ss(weatherCacheKey(), JSON.stringify(r)); ss('wx_last', JSON.stringify(r)); }catch(e){}
  renderWeatherChip();
  renderGeoInfo();
}

/** 取天气：自动定位 → 按坐标查；定位失败退回手动城市。force=true 时强制刷新定位和天气。 */
function loadWeather(force){
  // 先把上次保存的天气显示出来（避免定位/网络慢时天气条空白）
  if(!WEATHER){
    try{
      var initTxt = gs('wx_last','') || gs(weatherCacheKey(),'');
      if(initTxt){
        var ini = JSON.parse(initTxt);
        if(ini && ini.ok){
          ini._day = weatherCacheKey();
          WEATHER = ini;
          renderWeatherChip();
          renderGeoInfo();
        }
      }
    }catch(e){}
  }
  if(!force && weatherFresh()) return Promise.resolve(WEATHER);
  // 天气源失败后 5 分钟内不自动重试，避免每分钟请求一次
  if(!force && WEATHER_FAIL_AT && (Date.now() - WEATHER_FAIL_AT) < WEATHER_FAIL_SKIP_MS){
    return Promise.resolve(WEATHER);
  }
  if(!has()) return Promise.resolve(WEATHER);
  if(WEATHER_LOADING) return WEATHER_LOADING;

  WEATHER_LOADING = getCoords(force).then(function(g){
    // 只有“新鲜”的位置才用来取天气。若强制刷新失败退回了旧位置，
    // 继续用旧坐标取天气会得到“新时间戳的旧地点天气”，看起来就像定位永远不刷新。
    if(g && g.lat != null && g.lon != null && geoFresh(g)){
      return fetchWeatherByCoord(g.lat, g.lon).then(function(w){
        if(w){ w.city = w.city || '当前位置'; return w; }
        return null;
      });
    }
    return null;
  }).then(function(w){
    if(w) return w;
    // 没有定位权限/定位失败 → 手动城市兜底
    var city = cityName();
    if(!city) return null;
    return fetchWeatherByCity(city);
  }).then(function(r){
    if(r && r.ok){
      r._day = weatherCacheKey();
      WEATHER = r;
      try{ ss(weatherCacheKey(), JSON.stringify(r)); ss('wx_last', JSON.stringify(r)); }catch(e){}
      renderWeatherChip();
      renderGeoInfo();
      WEATHER_FAIL_AT = 0;
    } else {
      WEATHER_FAIL_AT = Date.now();
    }
    WEATHER_LOADING = null;
    return r;
  }).catch(function(){
    WEATHER_FAIL_AT = Date.now();
    WEATHER_LOADING = null;
    return null;
  });
  return WEATHER_LOADING;
}

/** 首页顶部的天气小条 */
function renderWeatherChip(){
  var el = document.getElementById('wxChip');
  if(!el) return;
  var w = WEATHER;
  if(!w || !w.ok){ el.innerHTML = ''; return; }
  var code = Number(w.code);
  var icon = code === 0 ? '☀️' : (code >= 95 ? '⛈️' : (code >= 61 ? '🌧️' : (code <= 3 ? '⛅' : '🌤️')));
  el.innerHTML = '<div class="wx">' +
    '<span class="wx-ic">' + icon + '</span>' +
    '<span class="wx-t">' + Math.round(w.temp) + '°</span>' +
    '<span class="wx-s">' + esc(w.city) + ' · ' + esc(w.text) + '</span>' +
    '</div>';
  renderWeatherValue();
}

/** 给 AI 的天气摘要 */
function weatherDigest(){
  var w = WEATHER;
  if(!w || !w.ok) return '';
  var when = w.at ? ('（' + hm(new Date(w.at)) + ' 获取' +
    ((Date.now() - w.at) >= WEATHER_TTL_MS ? '，可能已过期' : '') + '）') : '';
  return '【当地天气（' + w.city + '）】' + when + '\n' +
    '现在 ' + w.temp + '℃（体感 ' + w.feels + '℃），' + w.text +
    '，湿度 ' + w.humidity + '%，风速 ' + w.wind + ' km/h，' +
    '今日 ' + w.tMin + '~' + w.tMax + '℃，降水概率 ' + w.precipProb + '%。\n' +
    '户外适宜性：' + w.advice;
}

/* ============================================================
   AI 数据访问层
   模型读不到手机里的数据，必须由 App 把相关记录转成文本。
   这里按「问题里提到的时间范围」去检索，而不是给一个固定摘要，
   这样问「昨天」「上周」「12 月 1 日那次跑步」都能真正拿到数据。
   ============================================================ */

/* ---------------- 个人资料：年龄 / 最大心率 ----------------
 * 最大心率优先用华为心率区间接口给的值（DATA.zones.max），
 * 用户手动填的覆盖它；都没有时用 220-年龄 粗估。
 */
function myAge(){
  var v = parseInt(gs('age',''), 10);
  return (isFinite(v) && v >= 8 && v <= 100) ? v : null;
}
function myMaxHrManual(){
  var v = parseInt(gs('maxHr',''), 10);
  return (isFinite(v) && v >= 100 && v <= 230) ? v : null;
}
function hwMaxHr(){
  if(!DATA.zones) return null;
  var v = num2(DATA.zones.max);
  return (isFinite(v) && v >= 100 && v <= 230) ? Math.round(v) : null;
}
/** 最终采用的最大心率：手动 > 华为 > 220-年龄 */
function myMaxHr(){
  var man = myMaxHrManual();
  if(man) return { v: man, src: '手动设置' };
  var hw = hwMaxHr();
  if(hw) return { v: hw, src: '华为心率区间' };
  var age = myAge();
  if(age) return { v: 220 - age, src: '按年龄估算（220-年龄）' };
  return null;
}

/** 心率区间（bpm）：优先华为阈值，否则按最大心率百分比推算 */
function myHrZones(){
  var z = DATA.zones || {};
  var g = function(k){ var v = z[k]; return (v == null) ? null : num2(v); };
  var mx = myMaxHr();
  var maxV = mx ? mx.v : null;
  var out = [];
  var pairs = [
    ['热身', 0.50, 0.60, g('rest'), g('warm_up')],
    ['燃脂', 0.60, 0.70, g('warm_up'), g('fat_burn')],
    ['有氧', 0.70, 0.80, g('fat_burn'), g('aerobic')],
    ['无氧', 0.80, 0.90, g('aerobic'), g('anaerobic')],
    ['极限', 0.90, 1.00, g('anaerobic'), g('max')]
  ];
  // 手动设了最大心率就整体按百分比重算（否则会和手填值矛盾）
  var manual = myMaxHrManual();
  pairs.forEach(function(p){
    var lo = manual ? null : p[3];
    var hi = manual ? null : p[4];
    if(lo == null && maxV) lo = Math.round(maxV * p[1]);
    if(hi == null && maxV) hi = Math.round(maxV * p[2]);
    if(lo != null || hi != null) out.push({ n:p[0], lo:lo, hi:hi, pct:p[1]*100 + '-' + p[2]*100 + '%' });
  });
  return out;
}

/** 从问题中解析时间范围；没提到就返回 null（表示用默认窗口） */
function rangeFromQuestion(q){
  var t = String(q || '');
  var now = new Date();
  var day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var add = function(d, n){ var x = new Date(d); x.setDate(x.getDate() + n); return x; };
  var mk = function(from, to, label){ return { from: from.getTime(), to: to.getTime(), label: label }; };
  var endOfDay = function(d){ var x = new Date(d); x.setHours(23,59,59,999); return x; };

  if(/(今天|今日|今早|今晚)/.test(t)) return mk(day0, endOfDay(day0), '今天');
  if(/(昨天|昨日|昨晚)/.test(t)){ var y = add(day0,-1); return mk(y, endOfDay(y), '昨天'); }
  if(/(前天)/.test(t)){ var q2 = add(day0,-2); return mk(q2, endOfDay(q2), '前天'); }
  if(/(本周|这周|这个星期)/.test(t)){
    var wd = (now.getDay()+6)%7;   // 周一为一周开始
    var mon = add(day0, -wd);
    return mk(mon, endOfDay(day0), '本周');
  }
  if(/(上周|上个星期)/.test(t)){
    var wd2 = (now.getDay()+6)%7;
    var mon2 = add(day0, -wd2 - 7);
    return mk(mon2, endOfDay(add(mon2, 6)), '上周');
  }
  if(/(本月|这个月|当月)/.test(t)){
    return mk(new Date(now.getFullYear(), now.getMonth(), 1), endOfDay(day0), '本月');
  }
  var mDay = t.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if(mDay){
    var d = new Date(now.getFullYear(), parseInt(mDay[1],10)-1, parseInt(mDay[2],10));
    return mk(d, endOfDay(d), (d.getMonth()+1)+'月'+d.getDate()+'日');
  }
  // 「N 天前」= 指定的那一天
  var mAgo = t.match(/(\d{1,3})\s*天前/);
  if(mAgo){
    var na = Math.min(365, parseInt(mAgo[1],10));
    var da = add(day0, -na);
    return mk(da, endOfDay(da), na + '天前');
  }
  var mDays = t.match(/最近\s*(\d{1,3})\s*天/);
  if(mDays){
    var n = Math.min(365, parseInt(mDays[1],10));
    return mk(add(day0, -(n-1)), endOfDay(day0), '最近'+n+'天');
  }
  if(/(全部|所有|历史)/.test(t)) return { from: 0, to: endOfDay(day0).getTime(), label: '全部' };
  return null;
}

/** 单晚睡眠 → 一行紧凑文本 */
function sleepLineOf(rec){
  var t = mergedNight(rec);
  if(!t) return null;
  var d = t.start || t.end;
  var dp = function(x){ return x < 10 ? '0'+x : ''+x; };
  var date = d ? ((d.getMonth()+1)+'-'+dp(d.getDate())) : '—';
  var hhmm = function(x){ return x ? (dp(x.getHours())+':'+dp(x.getMinutes())) : '—'; };
  var parts = [];
  parts.push(date + ' ' + hhmm(t.start) + '→' + hhmm(t.end));
  if(t.totalMin) parts.push('睡' + fmtMinStr(t.totalMin));
  if(t.deepMin != null) parts.push('深' + fmtMinStr(t.deepMin));
  if(t.lightMin != null) parts.push('浅' + fmtMinStr(t.lightMin));
  if(t.remMin != null) parts.push('REM' + fmtMinStr(t.remMin));
  if(t.awakeMin != null) parts.push('醒' + fmtMinStr(t.awakeMin));
  if(t.eff != null) parts.push('效率' + Math.round(t.eff) + '%');
  if(t.hwScore != null) parts.push('评分' + t.hwScore);
  if(t.latencyMin != null) parts.push('入睡' + fmtMinStr(t.latencyMin));
  if(t.wakeupCount != null) parts.push('夜醒' + t.wakeupCount + '次');
  if(t.mergedMin) parts.push('含早晨续睡' + fmtMinStr(t.mergedMin));
  return parts.join(' ');
}

/** 单次运动 → 一行紧凑文本 */
function actLineOf(a){
  var n = normAct(a);
  if(!n.start) return null;
  var d = n.start;
  var dp = function(x){ return x < 10 ? '0'+x : ''+x; };
  var when = (d.getMonth()+1) + '-' + dp(d.getDate()) + ' ' + dp(d.getHours()) + ':' + dp(d.getMinutes());
  var parts = [when, actNameOf(a)];
  if(n.distance != null && n.distance > 0) parts.push(fmtDist(n.distance));
  if(n.activeMs) parts.push(fmtDurMs(n.activeMs));
  if(n.distance > 0 && n.activeMs){
    var paceSec = (n.activeMs/1000) / (n.distance/1000);
    if(isFinite(paceSec) && paceSec > 0 && paceSec < 1800) parts.push('配速' + fmtPaceSec(paceSec) + '/km');
  }
  if(n.avgHr != null) parts.push('均心率' + Math.round(n.avgHr));
  if(n.maxHr != null) parts.push('最高' + Math.round(n.maxHr));
  if(n.cadence != null) parts.push('步频' + Math.round(n.cadence));
  if(n.calories != null) parts.push(Math.round(n.calories) + '千卡');
  if(n.ascent != null && n.ascent > 0) parts.push('爬升' + Math.round(n.ascent) + 'm');
  if(n.steps != null) parts.push('步数' + Math.round(n.steps));
  if(n.vo2Max != null) parts.push('VO2max' + fmtNum(n.vo2Max,1));
  return parts.join(' ');
}

/**
 * 构建给 AI 的数据文本。
 * 总是包含：身体状态 + 最近 10 晚睡眠 + 最近 21 天运动
 * 问题里点了时间范围：额外把该范围全部记录列出来
 */
function buildDataContext(q){
  var lines = ['【我的运动健康数据（来自华为运动健康云，App 本地整理）】'];
  var now = new Date();
  lines.push('当前时间：' + now.getFullYear() + '-' + (now.getMonth()+1) + '-' + now.getDate() +
    ' ' + (now.getHours()<10?'0':'') + now.getHours() + ':' + (now.getMinutes()<10?'0':'') + now.getMinutes());

  // 身体状态
  var m = computeMetrics();
  if(m.sleepScore && m.sleepScore.score != null)
    lines.push('睡眠评分：' + m.sleepScore.score + '/100（' + m.sleepScore.grade.text + '）');
  if(m.readiness && m.readiness.score != null)
    lines.push('身体准备度：' + m.readiness.score + '/100（' + m.readiness.grade.text + '）');
  if(m.rhr != null) lines.push('静息心率：' + Math.round(m.rhr) + ' bpm' +
    (m.rhrTrend && m.rhrTrend.text ? '（' + m.rhrTrend.text + '）' : ''));
  if(m.hrv != null) lines.push('夜间 HRV：' + Math.round(m.hrv) + ' ms');
  if(DATA.perf && DATA.perf.runningAbility != null)
    lines.push('跑力指数：' + fmtNum(DATA.perf.runningAbility,1) +
      '（状态 ' + fmtNum(DATA.perf.condition,1) + '，体能 ' + fmtNum(DATA.perf.fitness,1) + '）');

  // 今日活动（按今天的运动记录汇总；华为无全天步数接口）
  var dnow2 = new Date();
  var todayA = (DATA.acts || []).filter(function(a){
    var n = normAct(a);
    return n.start && n.start.getFullYear() === dnow2.getFullYear()
      && n.start.getMonth() === dnow2.getMonth() && n.start.getDate() === dnow2.getDate();
  });
  if(todayA.length){
    var ag = { steps:0, cal:0, dist:0, ms:0 };
    todayA.forEach(function(a){
      var n = normAct(a);
      if(n.steps) ag.steps += Number(n.steps) || 0;
      if(n.calories) ag.cal += Number(n.calories) || 0;
      if(n.distance) ag.dist += Number(n.distance) || 0;
      if(n.activeMs) ag.ms += Number(n.activeMs) || 0;
    });
    lines.push('今日活动（按运动记录汇总）：' + todayA.length + ' 次' +
      (ag.dist > 0 ? ('，距离 ' + fmtNum(ag.dist/1000, 1) + ' 公里') : '') +
      (ag.ms > 0 ? ('，时长 ' + Math.round(ag.ms/60000) + ' 分钟') : '') +
      (ag.cal > 0 ? ('，消耗 ' + Math.round(ag.cal) + ' 千卡') : '') +
      (ag.steps > 0 ? ('，步数 ' + Math.round(ag.steps)) : ''));
  }

  // 个人资料 + 心率区间（最大心率可自动从华为取到）
  var age = myAge();
  var mx = myMaxHr();
  lines.push('个人资料：年龄 ' + (age != null ? (age + ' 岁') : '未填写（需要时可按 220-年龄 估算）') +
    '；最大心率 ' + (mx ? (mx.v + ' bpm（来源：' + mx.src + '）') : '未知'));
  var zs = myHrZones();
  if(zs.length){
    lines.push('心率区间：' + zs.map(function(z){
      return z.n + ' ' + (z.lo != null ? z.lo : '?') + '-' + (z.hi != null ? z.hi : '?');
    }).join('，') + ' bpm');
  }
  var lactic = DATA.zones ? num2(DATA.zones.lactic_acid) : null;
  var restZ = DATA.zones ? num2(DATA.zones.rest) : null;
  if(lactic) lines.push('乳酸阈心率：' + Math.round(lactic) + ' bpm');
  if(restZ) lines.push('华为静息心率：' + Math.round(restZ) + ' bpm');

  // 默认窗口：最近 7 天（睡眠与运动同一口径；问题里提到范围时另行单列）
  var WIN_DAYS = 7;
  var cutoffWin = now.getTime() - WIN_DAYS * 86400e3;
  var inWinStart = function(r){
    var t = normSleep(r);
    var st = t && t.start ? t.start : (t && t.end ? t.end : null);
    return st && st.getTime() >= cutoffWin;
  };
  var byStartDesc = function(a,b){
    var ta = normSleep(a), tb = normSleep(b);
    return (tb && tb.start ? tb.start.getTime() : 0) - (ta && ta.start ? ta.start.getTime() : 0);
  };

  var nights = (DATA.sleep || []).filter(function(r){ return !isNap(r) && inWinStart(r); })
    .sort(byStartDesc);
  var naps = (DATA.sleep || []).filter(function(r){ return isNap(r) && inWinStart(r); })
    .sort(byStartDesc);

  lines.push('');
  lines.push('【睡眠记录】本地共 ' + (DATA.sleep||[]).length + ' 条（含午睡），最近 ' + WIN_DAYS + ' 天 ' + nights.length + ' 晚：');
  if(!nights.length){
    lines.push('  （没有睡眠数据）');
  } else {
    nights.forEach(function(r){
      var l = sleepLineOf(r);
      if(l) lines.push('  · ' + l);
    });
  }
  if(naps.length){
    lines.push('  其中午睡/零星小睡 ' + naps.length + ' 条：');
    naps.forEach(function(r){
      var t = normSleep(r);
      if(!t || !t.start) return;
      lines.push('  · ' + (t.start.getMonth()+1) + '-' + t.start.getDate() + ' ' +
        hm(t.start) + '→' + hm(t.end) + ' ' + fmtMinStr(t.totalMin || 0));
    });
  }

  // 运动：同样最近 7 天
  var cutoff21 = cutoffWin;
  var acts = (DATA.acts || []).slice().sort(function(a,b){
    var na = normAct(a), nb = normAct(b);
    return (nb.start ? nb.start.getTime() : 0) - (na.start ? na.start.getTime() : 0);
  });
  var recentActs = acts.filter(function(a){
    var n = normAct(a);
    return n.start && n.start.getTime() >= cutoff21;
  });
  lines.push('');
  lines.push('【运动记录】本地共 ' + acts.length + ' 条，最近 ' + WIN_DAYS + ' 天 ' + recentActs.length + ' 次：');
  if(!recentActs.length){
    lines.push('  （最近 ' + WIN_DAYS + ' 天没有运动记录）');
  } else {
    recentActs.forEach(function(a){
      var l = actLineOf(a);
      if(l) lines.push('  · ' + l);
    });
  }
  // 用户常问「上次跑步是什么时候」；即使那条记录不在 7 天窗口里，
  // 也要把最近一次运动（以及按运动类型追问时对应类型最近一次）给模型。
  if(acts.length){
    var lu = actLineOf(acts[0]);
    if(lu) lines.push('最近一次运动（不限 ' + WIN_DAYS + ' 天）：' + lu);
  }
  var typeAsk = [
    ['跑步', /跑步|慢跑|晨跑|夜跑|马拉松|跑了/],
    ['步行', /步行|走路|散步/],
    ['骑行', /骑行|骑车|单车/],
    ['力量训练', /力量|撸铁|练腿|深蹲/],
    ['游泳', /游泳/]
  ];
  var qs = String(q || '');
  typeAsk.forEach(function(tp){
    if(!tp[1].test(qs)) return;
    for(var i=0;i<acts.length;i++){
      if(actNameOf(acts[i]).indexOf(tp[0]) >= 0){
        var lt = actLineOf(acts[i]);
        if(lt) lines.push('最近一次' + tp[0] + '（你问的类型）：' + lt);
        break;
      }
    }
  });

  // 问题里点了具体时间范围 → 再单列一段
  var rg = rangeFromQuestion(q);
  if(rg){
    var inRangeSleep = (DATA.sleep||[]).filter(function(r){
      var t = normSleep(r);
      return t && t.start && t.start.getTime() >= rg.from && t.start.getTime() <= rg.to;
    }).sort(function(a,b){
      var ta = normSleep(a), tb = normSleep(b);
      return (tb && tb.start ? tb.start.getTime() : 0) - (ta && ta.start ? ta.start.getTime() : 0);
    });
    var inRangeActs = acts.filter(function(a){
      var n = normAct(a);
      return n.start && n.start.getTime() >= rg.from && n.start.getTime() <= rg.to;
    });
    lines.push('');
    lines.push('【你问的「' + rg.label + '」的完整记录】');
    if(!inRangeSleep.length && !inRangeActs.length){
      lines.push('  该时间段没有任何睡眠或运动记录（可能是那天没戴表，或数据还没同步到云端）。');
    } else {
      if(inRangeActs.length){
        lines.push('  运动 ' + inRangeActs.length + ' 次：');
        inRangeActs.forEach(function(a){ var l = actLineOf(a); if(l) lines.push('    · ' + l); });
      }
      if(inRangeSleep.length){
        lines.push('  睡眠 ' + inRangeSleep.length + ' 条：');
        inRangeSleep.forEach(function(r){ var l = sleepLineOf(r); if(l) lines.push('    · ' + l); });
      }
    }
  }
  return lines.join('\n');
}

function healthDigest(){
  var m = computeMetrics();
  var lines = ['【我的实时运动健康数据（App 本地计算）】'];
  if(m.sleepScore && m.sleepScore.score!=null){
    lines.push('睡眠评分：'+m.sleepScore.score+'/100（'+m.sleepScore.grade.text+'）');
    if(m.sleepScore.parts){
      var pp = m.sleepScore.parts;
      var pv = function(x){ return (x && typeof x === 'object') ? x.score : x; };
      lines.push('  构成：时长 '+pv(pp.duration)+'/40，质量 '+pv(pp.quality)+'/40，HRV '+
        (pp.hrv ? pv(pp.hrv)+'/20' : '无数据'));
    }
    if(m.sleepScore.reasons && m.sleepScore.reasons.length) lines.push('  提示：'+m.sleepScore.reasons.join('；'));
  }
  if(m.readiness && m.readiness.score!=null) lines.push('身体准备度：'+m.readiness.score+'/100（'+m.readiness.grade.text+'）');
  if(m.rhr!=null) lines.push('静息心率：'+Math.round(m.rhr)+' bpm'+(m.rhrTrend&&m.rhrTrend.text?'（'+m.rhrTrend.text+'）':''));
  if(m.hrv!=null) lines.push('夜间 HRV：'+Math.round(m.hrv)+' ms');
  if(m.total!=null) lines.push('昨晚睡眠：'+Math.floor(m.total/60)+' 小时 '+(m.total%60)+' 分'+(m.hwEff!=null?'（效率 '+Math.round(m.hwEff)+'%）':''));
  if(m.deep!=null||m.rem!=null) lines.push('睡眠结构：深睡 '+(m.deep||0)+' 分 / 浅睡 '+(m.light||'-')+' 分 / REM '+(m.rem||0)+' 分 / 清醒 '+(m.awake||'-')+' 分');
  // 运动数据：按时间倒序，先单独说「今天」，再列最近几次
  var actsSorted = (DATA.acts || []).slice().sort(function(a,b){
    var na = normAct(a), nb = normAct(b);
    return (nb.start ? nb.start.getTime() : 0) - (na.start ? na.start.getTime() : 0);
  });
  var cutoff = Date.now() - HOME_DAYS() * 86400e3;
  var inWin = actsSorted.filter(function(a){
    var n = normAct(a);
    return n.start && n.start.getTime() >= cutoff;
  });
  var d0 = new Date();
  var isToday = function(n){
    return n.start && n.start.getFullYear() === d0.getFullYear()
      && n.start.getMonth() === d0.getMonth() && n.start.getDate() === d0.getDate();
  };
  var todayActs = actsSorted.filter(function(a){ return isToday(normAct(a)); });

  lines.push('今天是 ' + (d0.getMonth()+1) + ' 月 ' + d0.getDate() + ' 日 ' +
    ['周日','周一','周二','周三','周四','周五','周六'][d0.getDay()] + ' ' + hm(d0));
  var descOne = function(a){
    var n = normAct(a), b = [];
    if(n.distance != null) b.push(fmtDist(n.distance));
    if(n.activeMs) b.push(fmtDurMs(n.activeMs));
    if(n.avgHr != null) b.push('均心率 '+Math.round(n.avgHr)+' bpm');
    if(n.calories != null) b.push(Math.round(n.calories)+' 千卡');
    return actNameOf(a) + (b.length ? ('（'+b.join('，')+'）') : '');
  };
  if(todayActs.length){
    var tKm = 0, tMin = 0;
    todayActs.forEach(function(a){
      var n = normAct(a);
      if(n.distance) tKm += n.distance / 1000;
      if(n.activeMs) tMin += n.activeMs / 60000;
    });
    lines.push('今天已有运动 ' + todayActs.length + ' 次' +
      (tKm > 0 ? ('，合计 ' + (Math.round(tKm*10)/10) + ' 公里') : '') +
      (tMin > 0 ? ('、' + Math.round(tMin) + ' 分钟') : '') + '：');
    todayActs.forEach(function(a){
      var n = normAct(a);
      lines.push('  · ' + (n.start ? hm(n.start) : '—') + ' ' + descOne(a));
    });
  } else {
    lines.push('今天还没有运动记录。');
  }
  if(inWin.length){
    lines.push('近 ' + HOME_DAYS() + ' 天运动共 ' + inWin.length + ' 次，最近几次：');
    inWin.slice(0, 6).forEach(function(a){
      var n = normAct(a);
      var when = n.start ? ((n.start.getMonth()+1)+'-'+n.start.getDate()+' '+hm(n.start)) : '—';
      lines.push('  · ' + when + ' ' + descOne(a));
    });
  } else if(!todayActs.length){
    lines.push('近 ' + HOME_DAYS() + ' 天没有运动记录。');
  }
  if(DATA.perf && DATA.perf.runningAbility!=null) lines.push('跑力指数：'+fmtNum(DATA.perf.runningAbility,1)+'（状态 '+fmtNum(DATA.perf.condition,1)+'，体能 '+fmtNum(DATA.perf.fitness,1)+'）');
  lines.push('数据时间：'+new Date(DATA.at||Date.now()).toLocaleString());
  return lines.join('\n');
}

var CHAT_MAX = 60;
/**
 * 落地对话历史。
 * 以前只写 localStorage，而且**只在用户消息后调用**，
 * AI 回复根本没存进去 —— 所以重装/重开后只剩问题、没有回答。
 * 现在：用户消息、AI 回复、失败提示都写，且同时落原生 SharedPreferences。
 */
function persistChat(){
  var arr = CHAT.slice(-CHAT_MAX);
  var txt;
  try{ txt = JSON.stringify(arr); }catch(e){ return; }
  try{ localStorage.setItem('chat', txt); }catch(e){}
  if(has()){ try{ window.TricyBridge.putPref('chat', txt); }catch(e){} }
}
function restoreChat(){
  var raw = null;
  try{ raw = localStorage.getItem('chat'); }catch(e){}
  if(!raw && has()){ try{ raw = window.TricyBridge.getPref('chat',''); }catch(e){} }
  if(!raw) return;
  try{
    var arr = JSON.parse(raw);
    if(!Array.isArray(arr)) return;
    CHAT = arr.filter(function(m){ return m && (m.role === 'user' || m.role === 'bot') && m.text; })
      .map(function(m){ return { role:m.role, text:m.text, err: !!m.err }; });
    var log = $('#chatLog');
    if(log){
      log.innerHTML = '';
      CHAT.forEach(function(m){
        var el = pushMsg(m.role, m.text, m.err ? 'err' : null);
        if(el && m.err) el.classList.add('err');
      });
      log.scrollTop = log.scrollHeight;
    }
  }catch(e){}
}
function clearChat(){
  CHAT = [];
  try{ localStorage.removeItem('chat'); }catch(e){}
  if(has()){ try{ window.TricyBridge.putPref('chat',''); }catch(e){} }
  // 关键：清空后不要塞占位气泡，否则 .chatlog 非空 → 引导卡被隐藏，
  // 看起来就"回不到最初的提示词"。真正清空 DOM 即可。
  var log = $('#chatLog');
  if(log) log.innerHTML = '';
  renderAiStarter();
}

/* ---------- 轻量 Markdown → HTML（AI 回复用） ----------
 * 模型常输出 ## 标题 / **粗体** / 列表 / 代码块，直接 textContent 会显示成原文。
 * 先整体转义 HTML，再做有限语法替换，避免 XSS。
 */
function mdToHtml(src){
  var t = String(src == null ? '' : src);
  if(!t) return '';
  // 1) 先转义
  var escHtml = function(x){
    return x.replace(/&/g, '&' + 'amp;')
            .replace(/</g, '&' + 'lt;')
            .replace(/>/g, '&' + 'gt;')
            .replace(/"/g, '&' + 'quot;');
  };
  t = escHtml(t);

  // 2) 代码块 ```lang ... ```
  t = t.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, function(_, lang, code){
    return '<pre class="md-pre"><code>' + code.replace(/\n$/, '') + '</code></pre>';
  });

  // 3) 按行处理标题/列表/引用/分隔线
  var lines = t.split('\n');
  var out = [], inList = null;
  var closeList = function(){
    if(inList){ out.push(inList === 'ul' ? '</ul>' : '</ol>'); inList = null; }
  };
  lines.forEach(function(line){
    var l = line;
    if(/^\s*$/.test(l)){ closeList(); out.push(''); return; }
    var h = l.match(/^(#{1,4})\s+(.*)$/);
    if(h){ closeList(); var lv = h[1].length; out.push('<div class="md-h md-h' + lv + '">' + h[2] + '</div>'); return; }
    if(/^\s*(---+|\*\*\*+)\s*$/.test(l)){ closeList(); out.push('<hr class="md-hr">'); return; }
    var ul = l.match(/^\s*[-*+]\s+(.*)$/);
    if(ul){ if(inList !== 'ul'){ closeList(); out.push('<ul class="md-ul">'); inList='ul'; } out.push('<li>' + ul[1] + '</li>'); return; }
    var ol = l.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if(ol){ if(inList !== 'ol'){ closeList(); out.push('<ol class="md-ol">'); inList='ol'; } out.push('<li>' + ol[2] + '</li>'); return; }
    var bq = l.match(/^&gt;\s?(.*)$/);
    if(bq){ closeList(); out.push('<div class="md-quote">' + bq[1] + '</div>'); return; }
    closeList();
    out.push('<div class="md-p">' + l + '</div>');
  });
  closeList();
  t = out.join('');

  // 4) 行内样式
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  t = t.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>');
  t = t.replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>');
  return t;
}

function pushMsg(role, text, cls){
  var log = $('#chatLog'); if(!log) return null;
  var d = document.createElement('div');
  d.className = 'msg ' + (cls || role);
  var who = role==='user' ? '我' : '健康助手';
  // 用户消息保持纯文本（避免自己打的符号被当成语法）；助手消息渲染 Markdown
  var body = (role === 'user') ? esc(text) : mdToHtml(text);
  d.innerHTML = '<div class="who">'+who+'</div><div class="bubble">'+body+'</div>';
  log.appendChild(d);
  chatToBottom();
  return d;
}

/** 输出预算（不再按风格硬压，给足空间） */
function styleTokens(){ return 3000; }

/**
 * 判断模型是否把「思考过程」当正文输出了。
 * 有些服务会把 chain-of-thought 塞进 content 本身，结构上看不出来，
 * 只能用内容特征兜底：出现多条"元信息"标记（限制检查、草稿、字数核对）就判定泄漏。
 */
function looksLikeThinking(text){
  var t = String(text || '');
  if(t.length < 120) return false;          // 短回答不可能是思考泄漏
  var marks = [
    /输出方式：?(简洁|标准|详细)/,
    /输出纪律/,
    /字数(控制|检查|统计)/,
    /(草稿|检查|核对)[：:]/,
    /用户要求我/,
    /本提示词/,
    /总长度\s*[≤<]/,
    /行数[：:]\s*\d+/,
    /依据每条\s*[≤<]/
  ];
  var hits = 0;
  marks.forEach(function(re){ if(re.test(t)) hits++; });
  return hits >= 2;
}

function slimMessages(msgs){
  var out = [];
  var sys = '你是运动健康教练。用中文简洁回答，给可执行建议。';
  try{
    var m = computeMetrics();
    var bits = [];
    if(m && m.sleepScore && m.sleepScore.score != null) bits.push('睡眠分 ' + m.sleepScore.score);
    if(m && m.readiness && m.readiness.score != null) bits.push('准备度 ' + m.readiness.score);
    if(m && m.rhr != null) bits.push('静息心率 ' + Math.round(m.rhr));
    if(m && m.hrv != null) bits.push('HRV ' + Math.round(m.hrv));
    if(bits.length) sys += ' 当前数据：' + bits.join('，') + '。';

    // 精简重试只去掉知识库长文，**不能把真实运动记录丢掉**。
    // 之前这里只保留了睡眠分/准备度/心率/HRV，模型因此在重试后
    // 说「不知道上次跑步日期」，看起来就是获取不到运动数据。
    var acts = (DATA.acts || []).slice().sort(function(a,b){
      var na = normAct(a), nb = normAct(b);
      return (nb.start ? nb.start.getTime() : 0) - (na.start ? na.start.getTime() : 0);
    });
    var cutoff = Date.now() - 7 * 86400e3;
    var recent = acts.filter(function(a){
      var n = normAct(a);
      return n.start && n.start.getTime() >= cutoff;
    }).slice(0, 8);
    if(recent.length){
      sys += '\n最近 7 天运动记录：';
      recent.forEach(function(a){
        var l = actLineOf(a);
        if(l) sys += '\n· ' + l;
      });
    }
    if(acts.length){
      var l0 = actLineOf(acts[0]);
      if(l0) sys += '\n最近一次运动（不限 7 天）：' + l0;
    }
    var wx = '';
    try{ wx = weatherDigest(); }catch(e){}
    if(wx) sys += '\n' + wx;
  }catch(e){}
  out.push({ role:'system', content: sys });
  (msgs || []).filter(function(x){ return x && x.role !== 'system'; })
              .slice(-2)
              .forEach(function(x){ out.push({ role: x.role, content: x.content }); });
  return out;
}

var AI_BUSY = false;
var AI_MAX_WAIT_MS = 125000;      // 单次提问（含自动重试）的总等待上限，与原生 110 秒预算对齐
var LAST_AI_Q = '';

function sendChat(text){
  var input = $('#chatInput');
  var q = (text != null ? text : (input ? input.value : '')).trim();
  if(!q) return;
  if(AI_BUSY){ toast2('上一条还在回答，请稍等'); return; }
  if(input && text == null){ input.value = ''; autoGrow(); }
  AI_BUSY = true;
  LAST_AI_Q = q;
  var startedAt = Date.now();
  pushMsg('user', q);
  // 本地知识库：按问题检索相关条目，注入提示词
  var kbHits = (window.HKB && HKB.retrieve) ? HKB.retrieve(q, 3) : [];
  var kbText = kbHits.length
    ? ('\n\n【可引用的专业知识（来自内置知识库，回答时优先采用）】\n' +
       kbHits.map(function(k){ return '· ' + k.title + '：' + k.content; }).join('\n'))
    : '';

  // 训练目标识别：如「全马破3」「半马进110分」→ 现场算配速与课表
  // （不能把某个目标的课表写死在知识库里，任何距离/成绩都要能算）
  var goalPlanText = '';
  try{
    if(window.HPlan && HPlan.parseGoal){
      var goal = HPlan.parseGoal(q);
      if(goal){
        var wk = recentWeeklyKm();
        var plan = HPlan.buildPlan(goal, { weeklyKm: wk, weeks: 12 });
        goalPlanText = '\n\n' + HPlan.planToText(plan);
      }
    }
  }catch(e){ goalPlanText = ''; }

  // 先取历史（不含本次提问），再 push 当前问题，避免把当前问题当历史重复发给模型
  var historyMsgs = CHAT.filter(function(m){ return m && !m.err; }).slice(-6);
  CHAT.push({role:'user', text:q});
  persistChat();

  var bubble = pushMsg('bot', '正在请求模型…');
  bubble.classList.add('pending');
  var btn = $('#sendBtn'); if(btn) btn.disabled = true;
  // 等待计时：让用户知道是模型慢还是网络卡住，避免“卡死”的感觉。
  // 注意：不写“正在思考”，因为思考模式可能已关闭，这会让用户误以为开关没生效。
  var pB = bubble.querySelector('.bubble');
  var waited = 0;
  var tick = setInterval(function(){
    waited += 1;
    if(pB) pB.textContent = '正在请求模型…（已等待 ' + waited + ' 秒）';
  }, 1000);

  // 提问时同步补一次天气（最多等 2.5 秒）：
  // 之前天气只在打开首页/我的时加载，直接进 AI 页提问会拿到空天气。
  var wxPromise = null;
  if(has() && !weatherUsable()){
    wxPromise = WEATHER_LOADING || loadWeather();
    wxPromise = wxPromise.then(function(){ renderWeatherChip(); renderAiStarter(); });
  }
  var wxWait = wxPromise
    ? Promise.race([wxPromise, new Promise(function(res){ setTimeout(res, 2500); })])
    : Promise.resolve();
  wxWait.catch(function(){}).then(function(){
    var sysText =
      '你是我的运动健康助手。结合下面的真实数据和知识回答，用中文。\n'
      + '要求：结论先说，简洁准确；给建议要具体（配速/心率/时长/距离）；'
      + '数据缺失就说明；不要输出思考过程，也不要复述本提示词。\n'
      + '排训练或判断今天适不适合出门时，必须结合天气（下雨/高温/大风时要给出替代方案）。'
      + kbText
      + goalPlanText
      + '\n\n' + buildDataContext(q)
      + '\n\n' + (weatherDigest() || '【天气】暂未获取（定位失败或仍在获取），不要编造天气');
    var msgs = [{role:'system', content: sysText}];
    // 最近 6 轮历史。⚠️ 必须排除失败记录（如"模型返回空内容"），
    // 否则模型会把报错当成自己上一轮的回答，回答质量明显变差。
    historyMsgs.forEach(function(m){
      msgs.push({role: m.role === 'user' ? 'user' : 'assistant', content: m.text});
    });
    msgs.push({role:'user', content: q});

    var budget = Math.max(20000, AI_MAX_WAIT_MS - (Date.now() - startedAt));
    var cfg = aiCfg();
    callAi(cfg, {messages: msgs}, budget).catch(function(e){
      return { ok:false, error: errMsg(e) || String(e) };
    }).then(function(r){
      // 推理型模型（nemotron / o 系列等）会把 token 先花在思考上，
      // 正文可能为空或被长度截断。用「精简提示词 + 更大预算」重试一次。
      var em = errMsg(r) || '';
      // 思考过程泄漏（模型把 CoT 当正文返回）同样触发重试
      var leaked = !!(r && r.ok && looksLikeThinking(r.text));
      var needRetry = leaked || (!(r && r.ok) && (/截断|空内容|length|reasoning|思考过程/.test(em)));
      if(!needRetry) return r;
      var left = AI_MAX_WAIT_MS - (Date.now() - startedAt);
      if(left < 8000) return r;    // 不为自动重试再让用户多等两分钟
      var cfg2 = aiCfg();
      cfg2.maxTokens = Math.max(cfg2.maxTokens || 4096, 4096);
      return callAi(cfg2, {messages: slimMessages(msgs)}, left).catch(function(e2){
        return { ok:false, error: errMsg(e2) || String(e2) };
      }).then(function(r2){
        if(r2 && r2.ok && looksLikeThinking(r2.text)){
          return { ok:false, error:'模型把思考过程当成了回答（换了精简提示词仍然如此）。' +
            '请在「AI 问答 → 设置」改用非推理模型，如 deepseek-chat / gpt-4o-mini / qwen-plus。' };
        }
        return (r2 && r2.ok) ? r2 : (r2 || r);
      });
    }).then(function(r){
      clearInterval(tick);
      AI_BUSY = false;
      if(btn) btn.disabled = false;
      bubble.classList.remove('pending');
      if(r && r.ok && looksLikeThinking(r.text)){
        // 双保险：即使走到这里也不展示思考过程
        bubble.classList.remove('bot');
        bubble.classList.add('err');
        bubble.querySelector('.bubble').textContent =
          '模型把思考过程当成了回答。请改用非推理模型（如 deepseek-chat / gpt-4o-mini）。';
        return;
      }
      if(r && r.ok){
        bubble.querySelector('.bubble').innerHTML = mdToHtml(r.text);
        CHAT.push({role:'bot', text:r.text});
        persistChat();                       // ← 关键：AI 回复也要落盘
      } else {
        bubble.classList.remove('bot');
        bubble.classList.add('err');
        var emText = errMsg(r) || '请求失败';
        bubble.querySelector('.bubble').textContent = emText;
        CHAT.push({role:'bot', text:emText, err:true});
        persistChat();
      }
      chatToBottom(true);
    }).catch(function(e){
      clearInterval(tick);
      AI_BUSY = false;
      if(btn) btn.disabled = false;
      bubble.classList.remove('pending');
      bubble.classList.remove('bot');
      bubble.classList.add('err');
      var em2 = errMsg(e) || '请求失败';
      bubble.querySelector('.bubble').textContent = em2;
      CHAT.push({role:'bot', text:em2, err:true});
      persistChat();
      var log = $('#chatLog'); if(log) log.scrollTop = log.scrollHeight;
    });
  }).catch(function(e){
    // 兜底：构建上下文/思考预算等同步异常也不能让 AI_BUSY 永远卡住
    clearInterval(tick);
    AI_BUSY = false;
    if(btn) btn.disabled = false;
    bubble.classList.remove('pending');
    bubble.classList.remove('bot');
    bubble.classList.add('err');
    var em3 = errMsg(e) || (e && e.message) || '请求失败';
    bubble.querySelector('.bubble').textContent = em3;
    CHAT.push({role:'bot', text:em3, err:true});
    persistChat();
  });
}

/** AI 页空状态：引导卡（有对话时自动隐藏） */
// img: 用高清图标（Fluent Emoji）；没有对应图标的保留 emoji
var AI_STARTERS = [
  { img:'icons/yoga.png', ic:'🌙', t:'我昨晚睡得怎么样？', q:'分析一下我昨晚的睡眠质量，指出问题' },
  { img:'icons/running.png', ic:'🏃', t:'今天适合跑步吗？', q:'根据我的心率、HRV 和天气，今天适合跑步吗？' },
  { img:'icons/generic.png', ic:'📅', t:'帮我排这周的训练', q:'根据我最近的数据和天气，帮我安排这周的跑步训练' },
  { img:null, ic:'⚡', t:'如何提升配速？', q:'根据我最近的跑步数据，怎么提升配速？' }
];

function renderAiStarter(){
  var box = document.getElementById('aiStarter');
  if(!box) return;
  var configured = !!gs('aiModel','');
  var h = '<div class="st-hero">' +
    '<div class="st-ic"><img class="st-ic-img" src="icons/running.png" alt="" ' +
      'onerror="this.style.display=\'none\';this.parentNode.textContent=\'🏃\';"></div>' +
    '<div class="st-t">今天想练点什么？</div>' +
    '<div class="st-s">我会结合你的睡眠、心率、HRV、运动记录' +
      (weatherUsable() ? '和当地天气' : '') + '来回答</div>' +
    '</div>';
  if(!configured){
    h += '<div class="notice" style="margin:0 2px 12px">还没配置 AI 模型，先点右上角 ⚙ 选模型</div>';
  }
  h += '<div class="st-title">试试这样问</div><div class="st-grid">' +
    AI_STARTERS.map(function(x){
      var icHtml = x.img
        ? '<img class="sc-ic-img" src="' + x.img + '" alt="" ' +
          'onerror="this.style.display=\'none\';this.parentNode.textContent=\'' + x.ic + '\';">'
        : esc(x.ic);
      var icCls = x.img ? 'sc-ic has-img' : 'sc-ic';
      return '<div class="st-card" onclick="askQuick(\'' + esc(x.q).replace(/'/g, "\\'") + '\')">' +
        '<span class="' + icCls + '">' + icHtml + '</span>' +
        '<span class="sc-t">' + esc(x.t) + '</span>' +
        '<span class="sc-a">›</span></div>';
    }).join('') + '</div>';
  box.innerHTML = h;
}

/** 右上角 ⚙：一个面板装下所有 AI 相关设置，避免页面顶部堆一排控件 */
function openAiSheet(){
  var th = aiThinking();
  var model = gs('aiModel','');
  // 打开面板时如果天气还没取到，补一次；拿到后只刷新这一行文字
  if(has() && !weatherUsable() && !WEATHER_LOADING){
    loadWeather().then(function(){
      var row = document.querySelector('#pkMask .pk-item[data-v="weather"] .pk-sub');
      if(row) row.textContent = aiWeatherLabel();
      renderAiStarter();
    });
  }
  openPicker('AI 设置', [
    { value:'think', label:'思考模式：' + (th ? '开' : '关'),
      sub: th ? '模型先思考再答，慢一些' : '直接回答，更快更省（推荐）' },
    { value:'model', label:'模型设置', sub: model || '还没选模型' },
    { value:'weather', label:'天气城市', sub: aiWeatherLabel() },
    { value:'data', label:'查看 AI 能看到的数据', sub:'按最近一次提问生成（没有则展示当前数据）' },
    { value:'clear', label:'清空对话记录' }
  ], null, function(v){
    if(v === 'think'){ 
      ss('aiThinking', th ? '0' : '1');
      toast2(th ? '思考已关闭' : '思考已开启');
    } else if(v === 'model'){
      go('me');
      // 之前滚到「我的」页顶部，而模型设置在中下部，点了等于没跳。
      setTimeout(function(){
        var el = document.getElementById('aiModelSec') ||
          document.querySelector('#meBody');
        if(el){
          var y = el.getBoundingClientRect().top + window.pageYOffset - 12;
          window.scrollTo(0, Math.max(0, y));
        }
      }, 80);
    } else if(v === 'weather'){
      P.editCity();
    } else if(v === 'data'){
      showAiData();
    } else if(v === 'clear'){
      openConfirm('清空对话', '会删除本机保存的全部问答记录，不可恢复。', '清空', function(){
        clearChat();
      });
    }
  });
}

/** 通用文本查看器（AI 数据 / 登录诊断共用） */
function showTextViewer(title, text){
  var el = document.getElementById('viewMask');
  if(!el){
    el = document.createElement('div');
    el.id = 'viewMask';
    el.className = 'view-mask hidden';
    el.innerHTML = '<div class="view-box"><div class="vw-head">' +
      '<div class="vw-title"></div><button class="vw-close">关闭</button></div>' +
      '<div class="vw-body"><pre></pre></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', function(e){ if(e.target === el) el.classList.add('hidden'); });
    el.querySelector('.vw-close').addEventListener('click', function(){ el.classList.add('hidden'); });
  }
  el.querySelector('.vw-title').textContent = title || '查看';
  el.querySelector('pre').textContent = text == null ? '' : text;
  el.classList.remove('hidden');
}

/** 展示「模型这次能看到什么数据」——排查回答不对时非常有用 */
function showAiData(){
  var q = typeof LAST_AI_Q === 'string' ? LAST_AI_Q : '';
  var show = function(){
    var txt = '';
    try{
      txt = (q ? ('提问：' + q + '\n\n') : '') +
        buildDataContext(q) + '\n\n' +
        (weatherDigest() || '【天气】未获取：定位失败，且没有设置备用城市');
    }catch(e){ txt = '生成失败：' + (e && e.message || e); }
    showTextViewer('AI 能看到的数据', txt);
  };
  if(has() && !weatherUsable() && !WEATHER_LOADING){
    // 先给现有内容，同时后台补天气；不阻塞用户查看
    show();
    loadWeather().then(function(){ renderWeatherChip(); renderAiStarter(); });
  } else show();
}

function closeAiData(){
  var el = document.getElementById('viewMask');
  if(el) el.classList.add('hidden');
}

function askQuick(t){ go('ai'); sendChat(t); }
function autoGrow(){
  var i = $('#chatInput'); if(!i) return;
  i.style.height = '44px';
  i.style.height = Math.min(110, i.scrollHeight) + 'px';
}

/* ============ 导航 ============ */
var CUR_TAB = 'home';

function go(p){
  CUR_TAB = p;
  ['home','sleep','sport','ai','me'].forEach(function(x){
    var el = document.getElementById('page-'+x);
    if(el) el.classList.toggle('hidden', x !== p);
  });
  document.querySelectorAll('.tabbar .tab').forEach(function(t){
    t.classList.toggle('on', t.getAttribute('data-p') === p);
  });
  if(p==='home') renderHome(computeMetrics());
  if(p==='sleep') renderSleepList();
  if(p==='sport') renderSportList();
  if(p==='me') renderMe();
  if(p==='ai'){
    var d=$('#aiDot'); if(d) d.classList.add('hidden');
    renderAiStarter();
    setTimeout(setVH, 0);
    setTimeout(chatToBottom, 60);
  }
  // AI 页自己算了 tabbar 高度，去掉 #app 的底部留白，避免叠加溢出
  try{
    var app = document.getElementById('app');
    if(app) app.style.paddingBottom = (p === 'ai') ? '0px' : '';
  }catch(e){}
  updateSelBar();
}

/**
 * 刷新数据。
 * 以前是「清空页面 → 显示 loading → 拿数据」，网络一慢就黑屏 + 弹提示。
 * 现在改为：
 *   - 页面上已有数据 → 原地不动，静默后台刷新
 *   - 页面为空 → 才显示一次加载态
 *   - 刷新失败 → 顶部小提示，不清空已有内容
 */
var REFRESHING = false;

function reloadAll(force){
  if(!has()){
    $('#homeBody').innerHTML = '<div class="empty"><div class="big">📱</div>不在 App 里运行<br><span class="muted">请在 轻跑 App 中打开</span></div>';
    setChip('off');
    return Promise.resolve();
  }
  if(REFRESHING) return Promise.resolve();
  REFRESHING = true;

  var curTab = document.querySelector('.tabbar .tab.on');
  var tab = curTab ? curTab.getAttribute('data-p') : 'home';
  var hasContent = (DATA.acts && DATA.acts.length) || (DATA.sleep && DATA.sleep.length) || DATA.at;

  if(!hasContent){
    // 只有首次完全没数据时才显示加载态
    $('#homeBody').innerHTML = '<div class="empty"><div class="big">⏳</div><span class="spin"></span>正在从华为运动健康云取数…<br><span class="muted">首次约 10~30 秒，之后都是后台刷新</span></div>';
  }
  setChip(hasContent ? 'on' : 'loading');

  return loadAll(force).then(function(){
    REFRESHING = false;
    // 原地重绘当前页，不跳页、不清屏
    go(tab);
    var ad = DATA.lastAdded;
    setChip('on');
    if(ad && (ad.addedSleep + ad.addedActs) > 0){
      var msg = '已更新：新增 ' + (ad.addedSleep + ad.addedActs) + ' 条';
      if(window.TricyBridge && window.TricyBridge.toast){ try{ window.TricyBridge.toast(msg); }catch(e){} }
    }
    // 记录上次刷新时间
    ss('lastRefresh', String(Date.now()));
  }).catch(function(e){
    REFRESHING = false;
    var msg = errMsg(e) || '取数失败';
    if(hasContent){
      // 有本地数据 → 只做顶部提示，绝不清空
      setChip('off');
      showRefreshTip('刷新失败：' + msg + '（显示的是本地数据）');
      go(tab);
    } else {
      setChip('off');
      $('#homeBody').innerHTML = '<div class="section"><div class="notice bad"><b>取数失败：</b>'+esc(msg)+
        '<br><span class="muted">登录过期的话，点右上角「点击登录」：会先自动尝试续期，失败再提示你打开登录页</span></div></div>';
    }
  });
}

/** 顶部临时提示条（不打断当前页面） */
function showRefreshTip(text){
  var el = document.getElementById('refreshTip');
  if(!el){
    el = document.createElement('div');
    el.id = 'refreshTip';
    el.className = 'refresh-tip';
    var host = document.getElementById('app') || document.body;
    host.insertBefore(el, host.firstChild);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(el.__t);
  el.__t = setTimeout(function(){ el.classList.remove('show'); }, 4200);
}

/** 定时后台刷新：默认 20 分钟一次，只在可见时刷 */
var AUTO_REFRESH_MS = 20 * 60 * 1000;
function startAutoRefresh(){
  setInterval(function(){
    if(document.hidden) return;              // 后台不刷，省电
    // 天气/定位单独按 30 分钟 TTL 自动刷新（不跟随数据刷新的 20 分钟判断）
    if(!weatherFresh()) loadWeather().then(function(){ renderWeatherChip(); });
    var last = Number(gs('lastRefresh','0')) || 0;
    if(Date.now() - last < AUTO_REFRESH_MS) return;
    if(REFRESHING) return;
    reloadAll();                              // 静默刷新，不显示 loading
  }, 60 * 1000);
}

/* ============ 暴露 ============
   页面上的 onclick="xxx()" 是在全局求值的，IIFE 内定义的函数
   必须挂到 window，否则真机点击会直接报 xxx is not a function。 */
window.go = go;
window.reloadAll = reloadAll;
window.sendChat = sendChat;
window.askQuick = askQuick;
window.ss = ss;
/**
 * Android 返回键回调（由 MainActivity.onBackPressed 调用）。
 * 返回 true = 已处理（留在 App 内）；false = 交给系统（退出 App）
 * 优先级：详情页 → 非首页 tab → 退出
 */
/* ============================================================
   准备度详情页
   把 readiness() 的黑盒计算过程完整展示出来：每一项的输入值、
   对分数的贡献、以及据此给出的今日训练建议。
   ============================================================ */

/**
 * 准备度分解：直接复用 readiness() 返回的 parts（同一份计算，不重复实现），
 * 避免「展示的公式」和「实际算的分」对不上。
 */
function readinessBreakdown(m){
  var out = { base:null, items: [], score: null, grade: null, weightsTotal:0 };
  if(!m || !m.readiness || m.readiness.score == null) return out;
  var r = m.readiness;
  out.score = m.readiness.score;
  out.grade = m.readiness.grade;
  var parts = r.parts || {};
  out.weightsTotal = parts.weightsTotal || 0;

  var ORDER = [
    ['hrv',   '夜间 HRV'],
    ['rhr',   '静息心率'],
    ['sleep', '昨晚睡眠'],
    ['stress','当前压力'],
    ['load',  '近期负荷']
  ];

  ORDER.forEach(function(pair){
    var k = pair[0], label = pair[1];
    var p = parts[k];
    if(!p) return;
    out.items.push({
      name: label,
      value: p.value || '',
      weight: p.weight,
      weightPct: out.weightsTotal > 0 ? Math.round(p.weight / out.weightsTotal * 100) : 0,
      score: p.score,
      delta: null,          // 新算法是加权平均，不再用加减分
      formula: scoreFormula(k, p, parts)
    });
  });
  return out;
}

/** 每一项的计分说明（与 score.js 的 readiness 实现一一对应） */
function scoreFormula(k, p, parts){
  if(k === 'hrv'){
    if(parts.hrv && p.score != null)
      return 'z = ln(HRV) − 基线均值 ÷ 标准差，得分 = 75 + z × 15（z 限 ±2.5）。本次得 ' + p.score + ' 分';
    return '得分 = 75 + z × 15（z 限 ±2.5）。本次得 ' + p.score + ' 分';
  }
  if(k === 'rhr') return '与基线相差 ≤3bpm 记 80 分；高 4-7bpm 每 bpm 扣 5；高 8-12bpm 扣更多；低于基线 3bpm 以上给 96 分。本次得 ' + p.score + ' 分';
  if(k === 'sleep') return '睡眠评分与时长加权（评分占 7 成，7-9 小时时长满分）。本次得 ' + p.score + ' 分';
  if(k === 'stress') return '压力越低越好：100 − 压力 × 0.8。本次得 ' + p.score + ' 分';
  if(k === 'load') return '近 3 天训练量 ÷ 近 21 天日均：≤0.6 记 95 分，≤1.2 记 85 分，>1.8 明显降分。本次得 ' + p.score + ' 分';
  return '';
}

/** 根据准备度给出今日训练建议 */
function readinessAdvice(score){
  if(score == null) return null;
  if(score >= 90) return {
    tone:'good', title:'状态很好，可以上强度',
    items:['质量课：间歇或节奏跑（T/I 区），可跑到 8-9 成力',
           '力量训练可以加重量或组数',
           '注意别连着两天高强度，明天转轻松']
  };
  if(score >= 75) return {
    tone:'good', title:'状态正常，按计划训练',
    items:['轻松有氧为主，可加一小段节奏跑',
           '长距离或中等强度课都可以承担',
           '热身做足 10 分钟，感觉不对就降级']
  };
  if(score >= 60) return {
    tone:'warn', title:'略有疲劳，建议降一级',
    items:['改为轻松跑（E 区，心率上限压低 5-8 bpm）',
           '缩短时长 20-30%，不追配速',
           '力量训练减半，避免力竭']
  };
  return {
    tone:'bad', title:'恢复不足，今天该休息',
    items:['完全休息，或只做 20-30 分钟散步/拉伸',
           '保证今晚睡足 8 小时',
           '若连续 2-3 天都这么低，检查是否过度训练']
  };
}

function openReadiness(){
  var host = document.getElementById('readinessDetail');
  var main = document.getElementById('homeBody');
  if(!host) return;
  var m = computeMetrics();
  var bd = readinessBreakdown(m);
  var h = [];

  h.push('<div class="subhead" style="display:flex;align-items:center;gap:10px;padding:4px 0 10px">' +
    '<div class="back" onclick="closeReadiness()">‹</div>' +
    '<div style="flex:1"><div style="font-size:16px;font-weight:750">准备度</div>' +
    '<div class="muted" style="font-size:11px">今天适合练多狠</div></div></div>');

  // 大分数
  if(bd.score != null){
    var col = bd.score >= 75 ? '#3EE0A0' : (bd.score >= 60 ? '#FFB454' : '#FF6E90');
    h.push('<div class="card center" style="padding:16px">' +
      '<div class="bignum" style="color:' + col + '">' + bd.score + '<small>/100</small></div>' +
      '<div class="muted" style="margin-top:2px">' + esc(bd.grade ? bd.grade.text : '') + '</div>' +
      '</div>');
  }

  // 计算过程
  h.push('<div class="section"><h2>怎么算出来的</h2><div class="card">');
  h.push('<div style="font-size:12px;color:var(--tx2);line-height:1.7;margin-bottom:10px">' +
    '每一项各自打分（0-100），再按权重加权平均。' +
    '缺某项时它的权重自动分给其他项，不会被当成 0 分拉低。</div>');

  bd.items.forEach(function(it){
    var s100 = it.score;
    var col = s100 >= 80 ? 'var(--green)' : (s100 >= 65 ? 'var(--orange)' : 'var(--pink)');
    h.push('<div style="padding:11px 0;border-top:1px solid var(--line)">');
    h.push('<div style="display:flex;align-items:center;gap:8px">' +
      '<b style="font-size:13px">' + esc(it.name) + '</b>' +
      '<span style="font-size:11px;color:var(--tx3)">权重 ' + it.weightPct + '%</span>' +
      '<span style="margin-left:auto;font-size:15px;font-weight:750;color:' + col + '">' +
        s100 + '</span><span style="font-size:10px;color:var(--tx3)">/100</span></div>');
    if(it.value) h.push('<div class="muted" style="font-size:11.5px;margin-top:3px">' + esc(it.value) + '</div>');
    h.push('<div class="muted" style="font-size:11px;margin-top:3px;line-height:1.6">' + esc(it.formula) + '</div>');
    h.push('</div>');
  });

  h.push('<div style="padding:11px 0;border-top:1px solid var(--line);display:flex;align-items:center">' +
    '<b style="font-size:13px">加权合计</b>' +
    '<span style="margin-left:auto;font-size:13px;font-weight:700">' +
    '总权重 ' + bd.weightsTotal + ' → ' + (bd.score != null ? bd.score : '—') + ' 分</span></div>');
  h.push('</div></div>');

  // 今日建议
  var adv = readinessAdvice(bd.score);
  if(adv){
    var ac = adv.tone === 'good' ? 'var(--green)' : (adv.tone === 'warn' ? 'var(--orange)' : 'var(--pink)');
    h.push('<div class="section"><h2>今日建议</h2><div class="card">');
    h.push('<div style="font-size:13.5px;font-weight:700;color:' + ac + ';margin-bottom:8px">' +
      esc(adv.title) + '</div>');
    h.push(adv.items.map(function(x){
      return '<div style="display:flex;gap:7px;font-size:12.5px;line-height:1.7;margin-bottom:5px">' +
        '<span style="color:' + ac + ';flex:none">·</span><span>' + esc(x) + '</span></div>';
    }).join(''));
    h.push('</div></div>');
  }

  // 依据说明
  h.push('<div class="section"><div class="card" style="padding:12px">' +
    '<div class="muted" style="font-size:11.5px;line-height:1.7">' +
    '准备度是<b style="color:var(--tx)">相对你自己的基线</b>算的，不和别人比。' +
    'HRV 用近 28 天 ln(RMSSD) 的均值与标准差做参照；静息心率同样对比你的近期基线。' +
    '这是自研算法（不是华为官方指标），仅供参考。</div></div></div>');

  h.push('<div style="height:20px"></div>');

  host.innerHTML = h.join('');
  host.className = '';
  if(main) main.classList.add('hidden');
  window.scrollTo(0, 0);
}

function closeReadiness(){
  var host = document.getElementById('readinessDetail');
  var main = document.getElementById('homeBody');
  if(host){ host.className = 'hidden'; host.innerHTML = ''; }
  if(main) main.classList.remove('hidden');
  window.scrollTo(0, 0);
}

/** 是否有弹层打开（选择器/确认框/查看器/输入框） */
function anyOverlayOpen(){
  var ids = ['pkMask', 'cfMask', 'inpMask', 'viewMask'];
  for(var i = 0; i < ids.length; i++){
    var el = document.getElementById(ids[i]);
    if(el && el.className.indexOf('hidden') < 0) return el;
  }
  return null;
}

/**
 * Android 返回键。优先级（从「最靠前」到「最靠后」）：
 *   1. 任何弹层 → 关掉弹层
 *   2. 运动多选态 → 取消选中（不是切页！）
 *   3. 详情页 → 回列表
 *   4. 非首页 tab → 回首页
 *   5. 都不是 → 交给系统退出
 */
window.__onBack = function(){
  var ov = anyOverlayOpen();
  if(ov){
    if(ov.id === 'pkMask') closePicker();
    else if(ov.id === 'cfMask') closeConfirm();
    else if(ov.id === 'inpMask'){ if(window.closeInput) closeInput(); else ov.className += ' hidden'; }
    else ov.className += ' hidden';
    return true;
  }
  // 多选态优先取消选中（这条以前漏了，导致返回直接跳页）
  if(typeof SELECT_MODE !== 'undefined' && SELECT_MODE){
    exitSelect();
    return true;
  }
  var rd2 = document.getElementById('readinessDetail');
  if(rd2 && rd2.className.indexOf('hidden') < 0){ closeReadiness(); return true; }
  var sd = document.getElementById('sleepDetail');
  var pd = document.getElementById('sportDetail');
  if(sd && sd.className.indexOf('hidden') < 0){ closeSleepDetail(); return true; }
  if(pd && pd.className.indexOf('hidden') < 0){ closeSportDetail(); return true; }
  if(CUR_TAB !== 'home'){ go('home'); return true; }
  return false;
};

window.openSleepDetail = openSleepDetail;
window.closeSleepDetail = closeSleepDetail;
window.openSportDetail = openSportDetail;
window.closeSportDetail = closeSportDetail;
window.setSportFilter = setSportFilter;
window.openPicker = openPicker;
window.closePicker = closePicker;
window.setSportGroup = setSportGroup;
window.enterSelect = enterSelect;
window.exitSelect = exitSelect;
window.toggleSelect = toggleSelect;
window.selectAllActs = selectAllActs;
window.actPressStart = actPressStart;
window.actPressEnd = actPressEnd;
window.exportFit = exportFit;
window.exportSelectedActs = exportSelectedActs;
window.openConfirm = openConfirm;
window.openInput = openInput;
window.loadWeather = loadWeather;
window.weatherDigest = weatherDigest;
window.weatherDigestForTest = function(){ return weatherDigest(); };
window.weatherFresh = weatherFresh;
window.weatherUsable = weatherUsable;
window.geoFresh = geoFresh;
window.aiWeatherLabel = aiWeatherLabel;
window.healthDigest = healthDigest;
window.buildDataContext = buildDataContext;
window.rangeFromQuestion = rangeFromQuestion;
window.myAge = myAge;
window.maskAccount = maskAccount;
window.myMaxHr = myMaxHr;
window.hwMaxHr = hwMaxHr;
window.myMaxHrManual = myMaxHrManual;
window.myHrZones = myHrZones;
window.showAiData = showAiData;
window.showTextViewer = showTextViewer;
window.renderWeatherChip = renderWeatherChip;
window.closeConfirm = closeConfirm;
window.updateSelBar = updateSelBar;
window.actKey = actKey;
window.normAct = normAct;
window.renderSleepList = renderSleepList;
window.renderSportList = renderSportList;
window.copyText = copyText;
window.mdToHtml = mdToHtml;
window.slimMessages = slimMessages;
window.aiThinking = aiThinking;
window.renderAiStarter = renderAiStarter;
window.computeMetrics = computeMetrics;
window.openReadiness = openReadiness;
window.closeReadiness = closeReadiness;
window.readinessBreakdown = readinessBreakdown;
window.readinessAdvice = readinessAdvice;
window.setVH = setVH;

// 回到前台：按 TTL 自动刷新天气/定位（原生 onResume 调用）
window.__onResume = function(){
  try{
    if(!has() || document.hidden) return;
    loadWeather().then(function(){ renderWeatherChip(); renderAiStarter(); });
  }catch(e){}
};
try{
  document.addEventListener('visibilitychange', function(){
    if(!document.hidden && window.__onResume) window.__onResume();
  });
}catch(e){}

// 原生续期成功后通知前端刷新（否则页面会一直停在「登录已失效」）
window.__onRenewed = function(){
  try{
    jlog('INFO', 'Renew', '原生续期成功，前端刷新');
    setChip('ok');
    reloadAll(true);
  }catch(e){}
};
window.__onRenewFailed = function(){
  try{
    jlog('WARN', 'Renew', '原生续期失败');
    setChip('off');
    showRefreshTip('自动登录失败，点右上角「点击登录」重试，仍失败可按提示打开登录页');
  }catch(e){}
};
window.plainNotes = plainNotes;
window.curVersion = curVersion;

/**
 * 启动时静默检查更新：每天最多一次，不打扰用户，
 * 有更新才在顶部提示条显示（不弹窗）。
 */
function autoCheckUpdate(){
  try{
    if(!has()) return;
    var last = Number(gs('lastUpdateCheck', '0')) || 0;
    if(Date.now() - last < 24 * 3600 * 1000) return;   // 24 小时内不重复
    ss('lastUpdateCheck', String(Date.now()));
    var id = 'uc' + (++asyncSeq);
    asyncWaiters[id] = {
      resolve: function(r){
        try{
          if(r && r.ok && r.hasUpdate){
            showRefreshTip('发现新版本 ' + r.latest + '，可到「我的 → 检查更新」升级');
          }
        }catch(e){}
      },
      reject: function(){}
    };
    try{ window.TricyBridge.checkUpdate(id); }catch(e){ delete asyncWaiters[id]; }
    setTimeout(function(){ if(asyncWaiters[id]) delete asyncWaiters[id]; }, 30000);
  }catch(e){}
}

// 前端异常也写进日志，方便排查
try{
  window.addEventListener('error', function(ev){
    jlog('ERROR', 'JS', (ev.message || 'error') + ' @' + (ev.filename || '') + ':' + (ev.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function(ev){
    var r = ev.reason;
    jlog('ERROR', 'JS', 'Promise: ' + ((r && (r.message || r)) || 'unknown'));
  });
}catch(e){}
window.clearChat = clearChat;
window.openLoginPage = openLoginPage;
window.openAiSheet = openAiSheet;
window.restoreChat = restoreChat;
window.persistChat = persistChat;
window.looksLikeThinking = looksLikeThinking;
window.styleTokens = styleTokens;
window.recKey = recKey;
window.__DATA = DATA;
window.fmtRaceTime = fmtRaceTime;
window.tzLabel = tzLabel;
window.mergeIntoStore = mergeIntoStore;
window.loadStore = loadStore;
window.applyStoreToData = applyStoreToData;
window.fmtMinStr = fmtMinStr;
window.fmtPaceSec = fmtPaceSec;
window.fmtDurMs = fmtDurMs;
window.fmtDurSec = fmtDurSec;
window.fmtMinShort = fmtMinShort;
window.parseSamples = parseSamples;
window.normAct = normAct;
/** 打开华为登录页（原生登录界面：已保存账号密码会预填）。保留为独立入口。 */
function openLoginPage(){
  if(!has()) return;
  try{ window.TricyBridge.login(); }catch(e){}
}

/**
 * 点击「点击登录」：先尝试后台自动登录，不打扰用户；
 * 成功就直接刷新数据；失败 / 需要验证码时，再明确提示并让用户打开登录页。
 * 注意：后台登录使用原生 backgroundLogin()，打开登录页仍用 login()。
 */
function loginFlow(){
  if(!has()) return;
  if(typeof window.TricyBridge.backgroundLogin !== 'function'){
    // 旧版原生 / 测试环境没有后台入口 → 直接打开登录页
    openLoginPage();
    return;
  }
  if(window.__loginBusy){
    toast2('正在尝试自动登录，请稍候…');
    return;
  }
  window.__loginBusy = true;
  toast2('正在尝试后台自动登录…');
  jlog('INFO', 'Login', '点击登录 → 先试后台自动登录');
  var id = 'lg' + (++asyncSeq);
  var p = new Promise(function(resolve){
    asyncWaiters[id] = {
      resolve: resolve,
      reject: function(){ resolve(null); }
    };
    try{ window.TricyBridge.backgroundLogin(id); }
    catch(e){ delete asyncWaiters[id]; resolve(null); }
    // 先验证 token（取数）+ 静默续期（最长 25 秒），与旧版一样给足 90 秒；
    // 超时不能谎称成功，按失败处理，让用户决定是否打开登录页。
    setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 90000);
  });
  p.then(function(r){
    window.__loginBusy = false;
    if(r && r.ok){
      toast2(r.reused ? '登录态仍有效，已刷新' : '已在后台自动登录');
      jlog('INFO', 'Login', r.reused ? '后台登录：复用有效 token' : '后台登录成功');
      setChip('loading');
      reloadAll(true);
      setTimeout(function(){ try{ renderMe(); }catch(e){} }, 800);
      return;
    }
    // 后台失败：不偷偷弹登录页，先明确告诉用户，再由用户点「打开登录页」
    jlog('WARN', 'Login', '后台自动登录失败，提示手动登录');
    setChip('off');
    showRefreshTip('自动登录未成功，需要验证码或密码才能继续');
    openConfirm('需要手动登录',
      '后台自动登录没有成功（可能是登录态已过期，或华为要求验证码 / 密码）。\n\n' +
      '点「打开登录页」进入华为登录页；已保存的账号密码会自动填好，点一下登录即可。',
      '打开登录页', function(){ openLoginPage(); });
  }).catch(function(e){
    window.__loginBusy = false;
    jlog('WARN', 'Login', '后台自动登录异常：' + ((e && e.message) || e));
    setChip('off');
    openConfirm('需要手动登录', '后台自动登录没有成功，请打开登录页登录。',
      '打开登录页', function(){ openLoginPage(); });
  });
}

window.P = {
  /**
   * 登录入口（顶栏「点击登录」）：先后台自动登录，失败后再引导打开登录页。
   * 真正打开登录页的接口保留为 P.openLoginPage() / TricyBridge.login()。
   */
  login: function(){ loginFlow(); },
  /** 直接打开登录页（不经过后台尝试）；用于提示对话框里的「打开登录页」 */
  openLoginPage: openLoginPage,
  logout: function(){
    try{ if(has() && window.TricyBridge.sessionClear) window.TricyBridge.sessionClear(); }catch(e){}
    if(has()){ try{ window.TricyBridge.clearToken(); }catch(e){} }
    DATA.overview = null; DATA.sleep = []; DATA.acts = [];
    setChip('off'); renderMe();
  },
  saveAi: function(){
    var g = function(id, d){ var e = document.getElementById(id); return e ? e.value : (d||''); };
    // 注意：模型名现在是**点选**（#modelVal），页面没有 #aiModel 输入框了。
    // 以前这里读 g('aiModel','') 会得到空串，把已保存的模型清掉，
    // 导致「点保存/测试连通后模型丢失、配置失败」。模型由 pickModel 直接落盘，这里不要动。
    ss('aiBase', g('aiBase', ''));
    ss('aiKey', g('aiKey', ''));
    preserveAiForm();
    var pr = document.getElementById('aiProv'); if(pr) ss('aiProvider', pr.value);
    if(window.TricyBridge && window.TricyBridge.toast){ try{ window.TricyBridge.toast('AI 配置已保存'); }catch(e){} }
    renderMe();
  },
  changeProv: function(v){
    ss('aiProvider', v);
    var b = document.getElementById('aiBase');
    if(b) b.value = PROV_BASE[v] || '';
    var m = document.getElementById('aiModel');
    if(m && !m.value) m.value = v==='anthropic' ? 'claude-3-5-sonnet-20241022' : 'gpt-4o-mini';
  },
  tzPreview: function(v){
    var el = document.getElementById('tzHelp');
    if(el) el.textContent = '当前：' + tzLabel(v) + ' · 按天取数用，例如 +0800';
  },
  saveTz: function(){
    var e = document.getElementById('tzInp');
    if(e) ss('tz', e.value || '+0800');
    if(window.TricyBridge && window.TricyBridge.toast){ try{ window.TricyBridge.toast('时区已保存'); }catch(e){} }
    renderMe();
  },
  testAi: function(){
    var self = this;
    self.saveAi();
    var btn = document.querySelector('[onclick="P.testAi()"]');
    if(btn){ btn.disabled = true; btn.textContent = '测试中…'; }
    callAi(aiCfg(), {messages:[{role:'user', content:'回复「ok」两个字'}]}).then(function(r){
      if(btn){ btn.disabled = false; btn.textContent = '测试连通'; }
      var ok = r && r.ok;
      if(window.TricyBridge && window.TricyBridge.toast){
        try{ window.TricyBridge.toast(ok ? ('成功：' + String(r.text).slice(0,30)) : ('失败：' + (errMsg(r)||'未知'))); }catch(e){}
      } else { alert(ok ? '成功：'+r.text : '失败：'+(errMsg(r)||'未知')); }
    }).catch(function(e){
      if(btn){ btn.disabled = false; btn.textContent = '测试连通'; }
      if(window.TricyBridge && window.TricyBridge.toast){ try{ window.TricyBridge.toast('失败：'+(errMsg(e)||'')); }catch(e2){} }
      else alert('失败：'+(errMsg(e)||''));
    });
  },
  clearChat: function(){ clearChat(); renderMe(); },

  exportRange: function(kind){
    var now = new Date();
    var from = null;
    if(kind === 'day'){
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    } else if(kind === 'week'){
      var wd = (now.getDay() + 6) % 7;   // 周一为一周开始
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - wd).getTime();
    } else if(kind === 'month'){
      from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    }
    var acts = (DATA.acts || []).filter(function(a){
      if(from == null) return true;
      var n = normAct(a);
      return n.start && n.start.getTime() >= from;
    });
    if(!acts.length){ toast2('这个范围内没有运动记录'); return; }
    var label = kind === 'day' ? 'today' : (kind === 'week' ? 'week' : (kind === 'month' ? 'month' : 'all'));
    var rangeName = kind === 'day' ? '今天' : (kind === 'week' ? '本周' : (kind === 'month' ? '本月' : '全部'));
    openConfirm('导出运动数据',
      '将把' + rangeName + '的 ' + acts.length + ' 条运动记录导出为 FIT，打包成 zip 压缩包。\n' +
      '文件会保存到手机的 Download 目录。',
      '确认导出', function(){ exportFit(acts, label); });
  },

  pickDays: function(){
    var cur = parseInt(gs('days','7'),10) || 7;
    openPicker('查询天数', [3,7,14,30].map(function(n){
      return { value: String(n), label: '近 ' + n + ' 天' };
    }), String(cur), function(v){
      ss('days', v);
      renderMe();
      reloadAll();
    });
  },

  pickProvider: function(){
    preserveAiForm();
    var cur = gs('aiProvider','openai');
    openPicker('接口协议', [
      { value:'openai', label:'OpenAI 兼容', sub:'/chat/completions · OpenAI / DeepSeek / Kimi / 通义 / 智谱 / Ollama' },
      { value:'anthropic', label:'Anthropic', sub:'/v1/messages · Claude 系列' }
    ], cur, function(v){
      ss('aiProvider', v);
      var b = document.getElementById('aiBase');
      if(b && !b.value) b.value = PROV_BASE[v] || '';
      ss('aiBase', (b && b.value) || gs('aiBase',''));
      renderMe();
    });
  },

  toggleThinking: function(){
    ss('aiThinking', aiThinking() ? '0' : '1');
    renderAiStarter();
    toast2(aiThinking() ? '思考已开启' : '思考已关闭');
  },
  openAiSheet: function(){ openAiSheet(); },
  editAge: function(){
    openInput('年龄', myAge() != null ? String(myAge()) : '', '例如：32', function(v){
      if(!v){ ss('age',''); toast2('已清除年龄'); renderMe(); return; }
      var n = parseInt(v, 10);
      if(!isFinite(n) || n < 8 || n > 100){ toast2('请输入 8-100 之间的年龄'); return; }
      ss('age', String(n));
      toast2('已保存年龄：' + n + ' 岁');
      renderMe();
    });
  },
  editMaxHr: function(){
    var cur = myMaxHrManual() || hwMaxHr() ||
      (myAge() ? (220 - myAge()) : null);
    openInput('最大心率（bpm）', cur != null ? String(cur) : '', '例如：188', function(v){
      if(!v){ ss('maxHr',''); toast2('已恢复自动获取'); renderMe(); return; }
      var n = parseInt(v, 10);
      if(!isFinite(n) || n < 100 || n > 230){ toast2('请输入 100-230 之间的心率'); return; }
      ss('maxHr', String(n));
      toast2('已设置最大心率：' + n + ' bpm');
      renderMe();
    });
  },
  clearMaxHr: function(){
    ss('maxHr', '');
    toast2('已恢复自动获取');
    renderMe();
  },
  /** 保存账号密码：用 App 原生弹框直接输入（不依赖网页表单） */
  saveCredNow: function(){
    if(!has()){ toast2('不在 App 内，无法保存'); return; }
    var id = 'c' + (++asyncSeq);
    var p = new Promise(function(resolve){
      asyncWaiters[id] = {
        resolve: function(r){ resolve(r); },
        reject: function(){ resolve(null); }
      };
      try{ window.TricyBridge.saveCredDialog(id); }
      catch(e){ delete asyncWaiters[id]; resolve(null); }
      setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 180000);
    });
    p.then(function(r){
      if(r && r.ok){
        toast2('已保存账号密码');
        renderMe();
      } else if(r && r.error && r.error !== '已取消'){
        toast2(r.error);
      }
    });
  },
  /**
   * 注意：登录诊断里的 castgc 字段来自 document.cookie，
   * 而 CASTGC 是 HttpOnly，JS 永远读不到 → 显示 false 属正常，
   * 真正权威的判断是原生侧 sessionStatus().hasSso。
   */
  /** 当前版本（原生读 package 信息） */
  /** 检查 GitHub 是否有新版本 */
  checkUpdate: function(manual){
    if(!has()){ if(manual) toast2('不在 App 内'); return; }
    if(manual) toast2('正在检查更新…');
    var id = 'u' + (++asyncSeq);
    var p = new Promise(function(resolve){
      asyncWaiters[id] = { resolve: resolve, reject: function(){ resolve(null); } };
      try{ window.TricyBridge.checkUpdate(id); }
      catch(e){ delete asyncWaiters[id]; resolve(null); }
      setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 30000);
    });
    p.then(function(r){
      if(!r || !r.ok){
        if(manual) toast2('检查失败：' + ((r && r.error) || '网络异常'));
        return;
      }
      if(!r.hasUpdate){
        if(manual) toast2('已是最新版本 ' + r.current);
        return;
      }
      // 有新版本 → 弹确认
      // 更新说明是 GitHub Release 的 Markdown 原文，直接塞进对话框会显示
      // 「## 标题」「**粗体**」这类符号，必须先转成纯文本并压缩长度。
      var notes = plainNotes(r.notes);
      openConfirm('发现新版本 ' + r.latest,
        '当前版本 ' + r.current + ' → 最新 ' + r.latest + '\n\n' +
        (notes ? notes + '\n\n' : '') +
        (r.apkUrl ? '点「立即更新」会下载并安装。' : '未找到安装包，请到 GitHub 页面下载。'),
        r.apkUrl ? '立即更新' : '去下载页',
        function(){
          if(r.apkUrl){
            P.downloadUpdate(r.apkUrl, r.apkName);
          } else if(r.page){
            try{ window.open(r.page, '_blank'); }catch(e){}
          }
        });
    });
  },
  /** 下载并安装更新 */
  downloadUpdate: function(url, name){
    toast2('开始下载…');
    var id = 'd' + (++asyncSeq);
    var p = new Promise(function(resolve){
      asyncWaiters[id] = { resolve: resolve, reject: function(){ resolve(null); } };
      try{ window.TricyBridge.downloadUpdate(url, name || '', id); }
      catch(e){ delete asyncWaiters[id]; resolve(null); }
      setTimeout(function(){ if(asyncWaiters[id]){ delete asyncWaiters[id]; resolve(null); } }, 180000);
    });
    p.then(function(r){
      if(r && r.ok){
        toast2('下载完成，正在安装…');
        setTimeout(function(){
          openConfirm('安装更新',
            '已下载并打开安装界面。\n\n' +
            '若没弹出安装界面，请确认系统已允许本应用\n「安装未知来源应用」。\n\n' +
            '安装包会在下次启动时自动清理。',
            '知道了', function(){});
        }, 1200);
      } else {
        toast2('下载失败：' + ((r && r.error) || '网络异常'));
      }
    });
  },
  /** 调试日志：查看 / 导出 / 清空 */
  showLog: function(){
    if(!has()){ toast2('不在 App 内，无法读取日志'); return; }
    var txt = '';
    try{ txt = window.TricyBridge.logText() || ''; }catch(e){ txt = '读取失败：' + (e.message||e); }
    var n = 0;
    try{ n = window.TricyBridge.logCount() || 0; }catch(e){}

    var el = document.getElementById('logMask');
    if(!el){
      el = document.createElement('div');
      el.id = 'logMask';
      el.className = 'view-mask hidden';
      el.innerHTML =
        '<div class="view-box"><div class="vw-head">' +
          '<div class="vw-title">调试日志</div>' +
          '<button class="vw-close">关闭</button>' +
        '</div>' +
        '<div class="log-actions">' +
          '<button class="btn ghost sm" id="logExport">导出到下载</button>' +
          '<button class="btn ghost sm" id="logCopy">复制</button>' +
          '<button class="btn danger sm" id="logClearBtn">清空</button>' +
        '</div>' +
        '<div class="vw-body"><pre id="logPre"></pre></div></div>';
      document.body.appendChild(el);
      el.addEventListener('click', function(e){ if(e.target === el) el.classList.add('hidden'); });
      el.querySelector('.vw-close').addEventListener('click', function(){ el.classList.add('hidden'); });
      el.querySelector('#logExport').addEventListener('click', function(){
        var p = null;
        try{ p = window.TricyBridge.logExport(); }catch(e){}
        if(p) toast2('已导出到：' + p);
        else toast2('导出失败');
      });
      el.querySelector('#logCopy').addEventListener('click', function(){
        try{
          var t = window.TricyBridge.logText() || '';
          if(navigator.clipboard && navigator.clipboard.writeText){
            navigator.clipboard.writeText(t).then(function(){ toast2('已复制'); },
              function(){ toast2('复制失败'); });
          } else { toast2('系统不支持复制'); }
        }catch(e){ toast2('复制失败'); }
      });
      el.querySelector('#logClearBtn').addEventListener('click', function(){
        openConfirm('清空日志', '会删除本机所有调试记录，无法恢复。', '清空', function(){
          try{ window.TricyBridge.logClear(); }catch(e){}
          document.getElementById('logPre').textContent = '（已清空）';
          toast2('日志已清空');
        });
      });
    }
    el.querySelector('.vw-title').textContent = '调试日志 · ' + n + ' 条';
    el.querySelector('#logPre').textContent = txt || '（暂无日志）';
    el.classList.remove('hidden');
  },
  /** 展示登录页的存储快照：看清网页端到底存了什么、有没有长效票据 */
  showLoginDump: function(){
    var raw = '';
    try{ if(has() && window.TricyBridge.loginDump) raw = window.TricyBridge.loginDump() || ''; }catch(e){}
    var ckDiag = '';
    try{ if(has() && window.TricyBridge.diagCookies) ckDiag = window.TricyBridge.diagCookies() || ''; }catch(e){}
    var txt;
    if(!raw){
      txt = '还没有探测数据。\n\n请点「登录华为账号」走一次登录流程，' +
        'App 会在登录过程中自动探测网页端存了哪些登录信息。';
    } else {
      try{
        var o = JSON.parse(raw);
        var keys = Object.keys(o);
        var lines = ['共探测到 ' + keys.length + ' 项登录信息：', ''];
        keys.sort().forEach(function(k){
          var v = String(o[k] || '');
          var show = v.length > 120 ? (v.slice(0,120) + '…') : v;
          var tag = /refresh/i.test(k) ? '  ← 长效票据'
                  : (/token|ticket|sso/i.test(k) ? '  ← 令牌类' : '');
          lines.push(k + tag + '\n  ' + show + '\n');
        });
        txt = lines.join('\n');
      }catch(e){ txt = raw.slice(0, 3000); }
    }
    if(ckDiag) txt = '=== Cookie 域诊断 ===\n' + ckDiag + '\n=== 页面存储快照 ===\n' + txt;
    showTextViewer('登录诊断', txt);
  },
  clearCred: function(){
    openConfirm('清除保存的密码',
      '会删除本机保存的华为账号密码，下次需要手动登录。已获取的运动健康数据不会删除。',
      '清除', function(){
        var ok = true;
        try{ if(has() && window.TricyBridge.credClear) ok = window.TricyBridge.credClear(); }catch(e){ ok = false; }
        toast2(ok ? '已清除保存的密码' : '清除失败');
        renderMe();
      });
  },
  relocate: function(){
    ss('geo','');
    ss('geoDeniedAt','');
    WEATHER = null;
    toast2('正在定位…');
    loadWeather(true).then(function(w){
      toast2(w ? ('已获取：' + (w.city||'当前位置') + ' ' + Math.round(w.temp) + '℃ ' + w.text)
               : '定位或天气获取失败，可在下方手动指定城市');
      renderMe();
    });
  },
  editCity: function(){
    openInput('天气城市', cityName(), '例如：杭州 / 北京 / 成都', function(v){
      ss('city', v);
      WEATHER = null;
      toast2(v ? ('已设置备用城市：' + v) : '已清除备用城市');
      loadWeather(true).then(function(){ renderWeatherChip(); renderMe(); });
    });
  },

  pickModel: function(){
    preserveAiForm();
    var cur = gs('aiModel','');
    var list = MODEL_CACHE;
    if(!list || !list.length){
      openPicker('选择模型', [], cur, function(){});
      var body = document.querySelector('#pkMask .pk-body');
      if(body) body.innerHTML = '<div class="pk-empty">还没有模型列表<br><span style="font-size:12px">先点「从接口获取模型列表」</span></div>';
      return;
    }
    openPicker('选择模型', list.map(function(m){
      return { value: m, label: m };
    }), cur, function(v){
      preserveAiForm();
      ss('aiModel', v);
      renderMe();
    }, { searchable: true });
  },

  fetchModels: function(){
    preserveAiForm();
    var btn = document.getElementById('fetchModelBtn');
    var help = document.getElementById('modelHelp');
    var base = (document.getElementById('aiBase')||{}).value || gs('aiBase','');
    var key  = (document.getElementById('aiKey')||{}).value || gs('aiKey','');
    var prov = gs('aiProvider','openai');
    if(!base){ toast2('先填 Base URL'); return; }
    if(!key){ toast2('先填 API Key'); return; }
    if(btn){ btn.disabled = true; btn.textContent = '获取中…'; }
    if(help) help.textContent = '正在向 ' + base + ' 请求模型列表…';
    callAiModels(prov, base, key).then(function(r){
      if(btn){ btn.disabled = false; btn.textContent = '从接口获取模型列表'; }
      if(!r || r.ok === false){
        if(help) help.textContent = '获取失败：' + ((r && r.error) || '未知错误') + '（可手动选择/输入）';
        toast2('获取模型列表失败');
        return;
      }
      var models = r.models || [];
      MODEL_CACHE = models;
      if(help) help.textContent = '已获取 ' + models.length + ' 个模型，点上面选择';
      toast2('已获取 ' + models.length + ' 个模型');
      if(models.length) P.pickModel();
    }).catch(function(e){
      if(btn){ btn.disabled = false; btn.textContent = '从接口获取模型列表'; }
      if(help) help.textContent = '获取失败：' + (e && e.message || e);
    });
  },

  exportRaw: function(kind){
    try{
      var payload;
      if(kind==='sleep'){
        payload = DATA.sleep.slice(-3);
      } else {
        payload = sortedActs().slice(0,2);
      }
      if(!payload.length){ P.toast && P.toast('暂无数据'); return; }
      var txt = JSON.stringify(payload, null, 1);
      copyText(txt);
    }catch(e){ alert('导出失败：'+(e && e.message || e)); }
  },
  reload: function(){ reloadAll(); }
};

/* ============ 启动 ============ */
function bindPullRefresh(){
  var page = document.getElementById('page-home');
  if(!page || page.__pull) return;
  page.__pull = true;
  var startY = 0, pulling = false;
  page.addEventListener('touchstart', function(e){
    if(window.scrollY <= 0){ startY = e.touches[0].clientY; pulling = true; }
  }, {passive:true});
  page.addEventListener('touchmove', function(e){
    if(!pulling) return;
    var dy = e.touches[0].clientY - startY;
    if(dy > 90){
      pulling = false;
      if(window.TricyBridge && window.TricyBridge.toast){
        try{ window.TricyBridge.toast('正在刷新…'); }catch(e){}
      }
      reloadAll(true);
    }
  }, {passive:true});
  page.addEventListener('touchend', function(){ pulling = false; }, {passive:true});
}

/**
 * 实测布局尺寸并写入 CSS 变量。
 * 为什么不用固定值：tabbar 高度 = padding + 图标 + 文字 + 安全区，
 * 不同机型/是否全屏手势都不一样，写死 76px 必然会遮挡（这就是输入框被挡的原因）。
 */
function setVH(){
  var h = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 0;
  try{
    var root = document.documentElement;
    if(!root || !root.style) return;
    if(h > 0) root.style.setProperty('--vh', (h / 100) + 'px');

    // 实测 tabbar 高度
    var tab = document.querySelector('.tabbar');
    if(tab && tab.getBoundingClientRect){
      var th = Math.round(tab.getBoundingClientRect().height);
      if(th > 0) root.style.setProperty('--tabbar-h', th + 'px');
    }
    // 实测顶栏高度
    var top = document.querySelector('.topbar');
    if(top && top.getBoundingClientRect){
      var ph = Math.round(top.getBoundingClientRect().height);
      if(ph > 0) root.style.setProperty('--topbar-h', ph + 'px');
    }
  }catch(e){}
}

/** 聊天滚到底（新消息、键盘弹出、切到 AI 页时都要） */
function chatToBottom(smooth){
  var log = document.getElementById('chatLog');
  if(!log) return;
  var run = function(){
    try{
      if(typeof log.scrollTo === 'function'){
        log.scrollTo({ top: log.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      } else { log.scrollTop = log.scrollHeight; }
    }catch(e){ log.scrollTop = log.scrollHeight; }
  };
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

function bindViewport(){
  setVH();
  // 首次渲染后再量一次（此时 tabbar 已布局完成）
  setTimeout(setVH, 60);
  setTimeout(setVH, 300);
  setTimeout(autoCheckUpdate, 4000);
  var on = function(target, ev, fn){
    if(target && typeof target.addEventListener === 'function') target.addEventListener(ev, fn);
  };
  on(window, 'resize', function(){ setVH(); chatToBottom(); });
  on(window, 'orientationchange', function(){ setTimeout(function(){ setVH(); chatToBottom(); }, 200); });
  if(window.visualViewport){
    on(window.visualViewport, 'resize', function(){ setVH(); chatToBottom(); });
    on(window.visualViewport, 'scroll', function(){ setVH(); });
  }
  on(document, 'focusin', function(e){
    if(e && e.target && e.target.id === 'chatInput'){ setTimeout(function(){ setVH(); chatToBottom(); }, 260); }
  });
  on(document, 'focusout', function(e){
    if(e && e.target && e.target.id === 'chatInput'){ setTimeout(function(){ setVH(); chatToBottom(); }, 200); }
  });
}

function boot(){
  var ci = $('#chatInput');
  if(ci){
    ci.addEventListener('input', autoGrow);
    ci.addEventListener('keydown', function(e){
      if(e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); sendChat(); }
    });
  }
  bindPullRefresh();
  bindViewport();
  startAutoRefresh();
  // 启动即尝试恢复/刷新天气；没有数据或未登录时也能显示天气条
  if(has()) loadWeather().then(renderWeatherChip);
  // 登录成功的回调（LoginActivity → MainActivity）
  window.__onLogin = function(ok){
  if(ok){
    setTimeout(function(){
      var saved = false;
      try{ saved = !!(has() && window.TricyBridge.credAvailable && window.TricyBridge.credAvailable()); }catch(e){}
      if(!saved){
        // 登录成功后主动问一次（之前只提示、不弹框，用户容易忽略）
        openConfirm('保存账号密码？',
          '下次打开 App 可以自动填入账号密码登录，不用手动输入。\n\n' +
          '· 密码用 AES-GCM 加密，只存本机，不上传\n' +
          '· 可在「我的」里随时清除\n\n' +
          '现在录入一次即可。',
          '去保存', function(){ P.saveCredNow(); });
      }
    }, 1200);
  }
    if(ok) reloadAll();
  };
  restoreChat();
  var token = '';
  if(has()){ try{ token = window.TricyBridge.getToken() || ''; }catch(e){} }
  // 先用手上的本地历史数据渲染（冷启动秒开，不用等网络）
  var hasLocal = applyStoreToData();
  if(hasLocal){
    renderHome(computeMetrics());
    var st = loadStore();
    var upd = st.updatedAt ? new Date(st.updatedAt) : null;
    if(upd){
      var s2 = $('#subline');
      if(s2) s2.textContent = '本地数据 · 截至 ' + (upd.getMonth()+1) + '-' + upd.getDate() +
        ' ' + hm(upd);
    }
  }
  if(has() && token){
    setChip('on');
    reloadAll();
  } else {
    setChip('off');
    $('#homeBody').innerHTML = '<div class="section"><div class="notice"><b>先登录华为账号</b><br>App 会打开华为官方登录页（health.cloud.huawei.com），你完成登录后它自动拿回访问令牌。所有数据与令牌只存本机，不经过任何第三方服务器。</div>'+
      (has() ? '<div class="muted center">点右上角「点击登录」：先自动登录，失败再打开登录页</div>'
              : '<div class="notice warn">当前不在 App 环境，无法调用原生登录与取数。</div>') +
      '<div class="muted center" style="margin-top:14px">需要华为运动健康云上已有数据（戴表并同步）</div></div>';
  }
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
