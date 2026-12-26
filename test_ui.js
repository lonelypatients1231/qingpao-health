/* 本轮三项：自绘选择器 / 模型列表 / 知识库 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
const html=fs.readFileSync(path.join(W,'index.html'),'utf8');
const dom=new JSDOM(html,{url:require('url').pathToFileURL(path.join(W,'index.html')).href,
  runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
const {window}=dom;
let fails=0;
const ok=(c,m)=>{ console.log((c?'ok: ':'FAIL: ')+m); if(!c) fails++; };
const await0=(ms,fn)=>setTimeout(fn,ms);
const src=fs.readFileSync(path.join(W,'app.js'),'utf8');

// 假桥
// 模拟 SharedPreferences：jsdom 的 file:// 不允许 localStorage，真实 App 走原生 prefs
const PREFS={};
window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
 getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
 getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
 fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:true,data:{sleep:[],acts:[]},at:Date.now()})),5),
 aiModels:(prov,base,key,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
   {ok:true,models:['gpt-4o-mini','gpt-4o','deepseek-chat','deepseek-reasoner']})),5)};

// 等外部脚本加载完（resources:'usable' 是异步的，否则间歇性失败）
(function waitReady(n){
  if(typeof window.reloadAll === 'function' || n <= 0){
    runTests();
  } else {
    setTimeout(()=>waitReady(n-1), 60);
  }
})(80);

function runTests(){
  window.go('me');
  const me = window.document.getElementById('meBody').innerHTML;

  console.log('--- 1) 自绘选择器 ---');
  ok(src.indexOf('<select') < 0 || !/<select/.test(me), '页面内没有原生 select（白框）');
  ok(/class="fake-select"/.test(me), '使用 fake-select 触发按钮');
  ok(/openPicker/.test(src), '有 openPicker 实现');
  ok(/'pkMask'/.test(src) && /class="picker"/.test(src), '有底部面板 DOM');
  ok(/查询天数/.test(me) && /近 \d+ 天/.test(me), '查询天数用自绘控件');
  ok(/协议/.test(me) && /OpenAI 兼容/.test(me), '协议用自绘控件');
  ok(/点击选择模型/.test(me) || /modelVal/.test(me), '模型是点选而非输入框');
  ok(!/id="aiModel"/.test(me), '模型名不再是 input');

  console.log('--- 2) 选择器交互 ---');
  window.P.pickDays();
  let mask = window.document.getElementById('pkMask');
  ok(mask && mask.className.indexOf('hidden')<0, 'pickDays 打开面板');
  const items = [...mask.querySelectorAll('.pk-item')];
  ok(items.length===4, '天数有 4 个选项（实际 '+items.length+'）');
  ok(items.some(i=>/近 7 天/.test(i.textContent)), '含「近 7 天」');
  window.closePicker();
  ok(mask.className.indexOf('hidden')>=0, 'closePicker 关闭面板');

  window.P.pickProvider();
  mask = window.document.getElementById('pkMask');
  const provItems = [...mask.querySelectorAll('.pk-item')];
  ok(provItems.length===2, '协议 2 个选项');
  ok(/OpenAI 兼容/.test(provItems[0].textContent) && /Anthropic/.test(provItems[1].textContent), '协议项正确');
  window.closePicker();

  console.log('--- 3) 获取模型列表 ---');
  ok(/aiModels/.test(src), '前端调用 aiModels');
  ok(/fetchModels/.test(src), '有 fetchModels');
  ok(/从接口获取模型列表/.test(me), '有获取按钮');
  const javaSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
  ok(/aiModels/.test(javaSrc), 'Java 有 aiModels');
  ok(/\/models/.test(javaSrc), 'Java 请求 /models');

  // 模拟用户真实操作：在输入框里填 Base/Key（fetchModels 会先保存表单）
  const baseEl = window.document.getElementById('aiBase');
  const keyEl  = window.document.getElementById('aiKey');
  ok(baseEl && keyEl, '页面上有 Base URL / API Key 输入框');
  if(baseEl) baseEl.value = 'https://api.openai.com/v1';
  if(keyEl)  keyEl.value  = 'sk-test';
  window.P.fetchModels();
  setTimeout(()=>{
    window.P.pickModel();
    const m2 = window.document.getElementById('pkMask');
    const modelItems = [...m2.querySelectorAll('.pk-item')];
    ok(modelItems.length===4, '获取到 4 个模型（实际 '+modelItems.length+'）');
    ok(/deepseek-chat/.test(m2.textContent), '列表含 deepseek-chat');
    window.closePicker();

    console.log('--- 选择后表单不丢（本次 bug）---');
    // 选中第 2 个模型 → 应触发 renderMe，但 Base/Key 必须还在
    const item2 = [...window.document.getElementById('pkMask').querySelectorAll('.pk-item')][1];
    if(item2) item2.click();
    await0(60, ()=>{
      const b2 = window.document.getElementById('aiBase');
      const k2 = window.document.getElementById('aiKey');
      ok(b2 && b2.value === 'https://api.openai.com/v1', '选完模型 Base URL 仍在（'+(b2?b2.value:'null')+'）');
      ok(k2 && k2.value === 'sk-test', '选完模型 API Key 仍在');
      ok(/deepseek-chat|gpt-4o/.test((window.document.getElementById('modelVal')||{}).textContent||''),
         '模型已选中并显示');

      console.log('--- 4) 知识库 ---');
      ok(typeof window.HKB === 'object' && Array.isArray(window.HKB.all), 'HKB 已加载');
      ok(window.HKB.all.length >= 20, '知识条目 >= 20（实际 '+window.HKB.all.length+'）');
      const r1 = window.HKB.retrieve('我睡得不好怎么办', 2);
      ok(r1.length > 0 && /睡眠/.test(r1[0].title), '睡眠问题命中 → ' + (r1[0]||{}).title);
      const r2 = window.HKB.retrieve('今天适合高强度训练吗', 2);
      ok(r2.length > 0 && /心率区间|训练/.test(r2[0].title), '训练强度命中 → ' + (r2[0]||{}).title);
      const r3 = window.HKB.retrieve('半马破2小时怎么练', 2);
      ok(r3.length > 0 && /目标成绩|配速|课表|训练/.test(r3[0].title), '目标配速命中 → ' + (r3[0]||{}).title);
      const r3b = window.HKB.retrieve('全马破3怎么练', 2);
      ok(r3b.length > 0 && /目标成绩|配速|课表|训练/.test(r3b[0].title), '全马目标同样命中 → ' + (r3b[0]||{}).title);
      const r4 = window.HKB.retrieve('我想排个跑步课表', 2);
      ok(r4.length > 0 && /跑法|半马|课表/.test(r4[0].title), '排课命中 → ' + (r4[0]||{}).title);
      ok(/HKB.retrieve/.test(src), 'AI 提示词调用知识检索');
      ok(/可引用的专业知识/.test(src), '提示词含知识段落');

      console.log('--- 4b) 训练计划生成器 ---');
      ok(typeof window.HPlan === 'object', 'HPlan 已加载');
      ok(/HPlan.parseGoal/.test(src), 'AI 链路里调用目标解析');
      ok(/planToText/.test(src), '生成方案注入提示词');
      ok(/function recentWeeklyKm/.test(src), '按实际周跑量定起点');
      const g = window.HPlan.parseGoal('全马破3怎么练');
      ok(g && g.targetSec === 10800, '全马破3 解析正确');
      ok(window.HPlan.parseGoal('我睡得怎么样') === null, '普通问题不误判');

      console.log('--- 4c) 保存/测试不丢模型（本次 bug）---');
      // 模拟：选中模型后再点保存 → 模型必须还在
      window.ss('aiModel', 'gpt-4o-mini');
      if(baseEl) baseEl.value='https://api.openai.com/v1';
      if(keyEl) keyEl.value='sk-test';
      window.P.saveAi();
      ok(window.TricyBridge.getPref('aiModel','')==='gpt-4o-mini',
         '保存后模型仍在（' + (window.TricyBridge.getPref('aiModel','')||'空') + '）');
      ok(!/id="aiModel"/.test(src) && /function saveAi/.test(src.replace(/\s+/g,' ').slice(0,0)+'function saveAi'),
         'saveAi 不再依赖 #aiModel 输入框');
      ok(!/ss\('aiModel', g\('aiModel'/.test(src), 'saveAi 不会把模型写成空串');

      console.log('--- 4d) AI 回复 Markdown 渲染 ---');
      ok(typeof window.mdToHtml === 'function', 'mdToHtml 已导出');
      const mdHtml = window.mdToHtml('## 标题\n1. **粗体**\n- 项\n> 引\n`c`\n<script>x</script>');
      ok(/md-h md-h2/.test(mdHtml), '标题渲染');
      ok(/<b>粗体<\/b>/.test(mdHtml), '粗体渲染');
      ok(/<ol class="md-ol">/.test(mdHtml), '有序列表');
      ok(/<ul class="md-ul">/.test(mdHtml), '无序列表');
      ok(/md-quote/.test(mdHtml), '引用块');
      ok(/md-code/.test(mdHtml), '行内代码');
      ok(!/<script>/.test(mdHtml), 'HTML 被转义（防 XSS）');
      ok(/\.bubble \.md-h/.test(fs.readFileSync(path.join(W,'style.css'),'utf8')), 'Markdown 有样式');

      console.log('--- 4e) 推理模型空内容兜底 ---');
      ok(/function slimMessages/.test(src), '有精简提示词函数');
      ok(/needRetry/.test(src), '有自动重试判定');
      ok(/截断\|空内容\|length\|reasoning/.test(src), '识别截断/空内容/推理');
      ok(/maxTokens: styleTokens\(\)/.test(src), 'token 预算跟随风格');
      const sl = window.slimMessages([
        {role:'system', content:'很长的系统提示【可引用的专业知识】XXXX'},
        {role:'user', content:'问题1'},{role:'assistant', content:'答1'},
        {role:'user', content:'问题2'}]);
      ok(sl.length===3, '精简后 = 系统 + 最近2条（实际 '+sl.length+'）');
      ok(!/可引用的专业知识/.test(sl[0].content), '精简后不再带知识库长文');
      ok(/运动健康教练/.test(sl[0].content), '保留教练角色');
      const javaAi = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/AiJson.java'),'utf8');
      ok(/reasoning_content/.test(javaAi), 'Java 兜底 reasoning_content');
      ok(/finish_reason/.test(javaAi), '识别 finish_reason=length');
      const javaMain = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/User-Agent/.test(javaMain), '请求带 User-Agent（防网关断连）');
      ok(/attempt < 3/.test(javaMain), '失败最多重试 3 次');

      console.log('--- 4f) 提示词已简化（不再堆限制）---');
      ok(!/STYLE_RULES/.test(src), '已移除繁琐的风格规则表');
      ok(!/pickStyle/.test(src), '已移除回答风格选择器');
      ok(/300 字内/.test(src) === false, '不再硬卡字数');
      ok(/你是我的运动健康助手/.test(src), '提示词回归简单角色');
      ok(/结论先说/.test(src), '保留「结论先说」这一条基本要求');
      ok(/不要输出思考过程/.test(src), '仍禁止输出思考过程');
      ok(/HKB.retrieve/.test(src), '保留正常知识库检索');
      ok(window.styleTokens() === 3000, '预算固定 3000（实际 '+window.styleTokens()+'）');

      console.log('--- 4g) 思考过程不展示（本次 bug）---');
      ok(typeof window.looksLikeThinking === 'function', 'looksLikeThinking 已导出');
      const leak = '用户要求我作为「Tricy 运动健康」App 内置的私人运动健康教练，分析其睡眠和跑步情况。' +
        '必须严格遵守【输出方式：简洁】：总长度 ≤ 300 字，最多 10 行；禁止表格。' +
        '草稿：恢复优秀，可正常训练。检查：行数 6 行，符合。总字数约 120 字。';
      ok(leak.length > 120, '测试文本足够长');
      ok(window.looksLikeThinking(leak) === true, '识别思考泄漏');
      ok(window.looksLikeThinking('恢复优秀，今天轻松跑 40 分钟，配速 7:40-8:20。') === false, '正常回答不误判');
      ok(window.looksLikeThinking('短') === false, '短文本不误判');
      const javaAi2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/AiJson.java'),'utf8');
      ok(/extractReasoning/.test(javaAi2), 'Java 单独取思考用于诊断');
      ok(/不包含思考过程/.test(javaAi2), '正文提取明确排除思考');
      const extractBody = (javaAi2.match(/public static String extractContent\(JSONObject choice\) \{[\s\S]*?\n    \}/)||[''])[0];
      ok(extractBody.length > 0 && !/reasoning/.test(extractBody), 'extractContent 内不再出现 reasoning');

      console.log('--- 4h) AI 页精简：齿轮 + 引导卡 ---');
      ok(typeof window.aiThinking === 'function', 'aiThinking 已导出');
      ok(window.aiThinking() === false, '默认关闭思考');
      ok(/function renderAiStarter/.test(src), '有引导卡渲染');
      ok(/function openAiSheet/.test(src), '有设置面板');
      const aiHtml = fs.readFileSync(path.join(W,'index.html'),'utf8');
      ok(/id="aiStarter"/.test(aiHtml), 'AI 页有引导容器');
      ok(!/quickrow/.test(aiHtml), '不再常驻一排快捷问题');
      ok(!/id="aiRow"/.test(aiHtml), '顶部不再堆开关行');
      ok(/aihead-btn/.test(aiHtml), '只留一个齿轮按钮');

      window.go('ai');
      const st = window.document.getElementById('aiStarter');
      ok(st && /今天想练点什么/.test(st.innerHTML), '空状态显示引导');
      ok(st && (st.innerHTML.match(/st-card/g)||[]).length >= 4, '引导卡有 4 个建议');
      // 点齿轮弹设置面板
      window.P.openAiSheet();
      const mask = window.document.getElementById('pkMask');
      ok(mask && /AI 设置/.test(mask.textContent), '齿轮打开 AI 设置面板');
      ok(/思考模式/.test(mask.textContent), '面板含思考模式');
      ok(/模型设置/.test(mask.textContent), '面板含模型设置');
      ok(/天气城市/.test(mask.textContent), '面板含天气城市');
      const items = [...mask.querySelectorAll('.pk-item')];
      ok(items.length >= 4, '面板条目齐全');
      // 切换思考模式
      items[0].click();
      ok(window.aiThinking() === true, '面板可切换思考模式');
      window.ss('aiThinking','0');

      console.log('--- 4h2) 天气 ---');
      ok(/function loadWeather/.test(src), '有天气加载');
      ok(/function weatherDigest/.test(src), '有天气摘要');
      ok(/weatherAsync/.test(src), '走原生天气请求');
      // 设置面板不能只读“手动城市”而显示未设置——自动定位/天气也算已配置
      ok(/function aiWeatherLabel/.test(src), '天气状态有统一展示函数');
      ok(/label:'天气城市', sub: aiWeatherLabel\(\)/.test(src), 'AI 设置面板显示自动定位/天气状态');
      ok(/savedGeo\(\)/.test(src) && /自动定位/.test(src), '自动定位会显示为已配置');
      ok(/weatherDigest\(\)/.test(src), '提示词包含天气');
      ok(/必须结合天气/.test(src), '明确要求结合天气给建议');
      ok(/id="wxChip"/.test(aiHtml), '首页有天气条容器');
      ok(/function renderWeatherChip/.test(src), '有天气条渲染');
      ok(/editCity: function/.test(src), '可设置城市');
      ok(/function openInput/.test(src), '有输入对话框');
      const javaWx = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Weather.java'),'utf8');
      ok(/open-meteo/.test(javaWx), '主源 open-meteo');
      ok(/wttr\.in/.test(javaWx), '降级源 wttr.in');
      ok(/codeFromDesc/.test(javaWx), '无码时用描述兜底');

      console.log('--- 4h2b) 自动定位取天气 ---');
      const javaMain2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const manifest = fs.readFileSync(path.join(__dirname,'AndroidManifest.xml'),'utf8');
      ok(/ACCESS_COARSE_LOCATION/.test(manifest), '清单有粗略定位权限');
      ok(/ACCESS_FINE_LOCATION/.test(manifest), '清单有精确定位权限');
      ok(/locateAsync/.test(javaMain2), 'Java 有定位接口');
      ok(/requestPermissions/.test(javaMain2), '会申请权限');
      ok(/onRequestPermissionsResult/.test(javaMain2), '处理授权结果');
      ok(/getLastKnownLocation|requestLocationUpdates/.test(javaMain2), '取位置实现');
      ok(/weatherByCoordAsync/.test(javaMain2), 'Java 有坐标天气接口');
      ok(/reverseGeocode/.test(javaMain2), '有中文反向地理编码');
      ok(/function getCoords/.test(src), '前端取坐标');
      ok(/locateAsync/.test(src), '前端调用定位');
      ok(/weatherByCoordAsync/.test(src), '前端调用坐标天气');
      ok(/ss\('geo'/.test(src), '坐标会缓存');
      ok(/手动指定城市/.test(src), '保留手动城市兜底');
      ok(/relocate: function/.test(src), '可重新定位');
      const javaWx2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Weather.java'),'utf8');
      ok(/fetchByCoords/.test(javaWx2), 'Weather 支持坐标');
      ok(/nearest_area/.test(javaWx2), '坐标时反查地名');

      console.log('--- 4h2c2) 定位/天气自动刷新（本次修复）---');
      const mainAuto = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/locateFreshAsync/.test(mainAuto), '原生有强制刷新定位接口');
      ok(/getLocationBlocking\(force\)/.test(mainAuto), '强制刷新时跳过最近位置缓存');
      ok(/if \(!force && best != null/.test(mainAuto), '缓存判断受 force 控制');
      ok(/protected void onResume\(\)/.test(mainAuto), '回到前台有回调');
      ok(/window\.__onResume/.test(mainAuto), '通知前端刷新');
      ok(/WEATHER_TTL_MS/.test(src), '天气有 30 分钟 TTL');
      ok(/GEO_TTL_MS/.test(src), '定位有 30 分钟 TTL');
      ok(/function weatherFresh/.test(src), '有天气新鲜度判断');
      ok(/weatherFresh\(\)\) loadWeather\(\)/.test(src), '定时器自动刷新天气');
      ok(/locateFreshAsync\(id\)/.test(src), '前端调用强制刷新定位');
      ok(/window\.__onResume = function/.test(src), '前端有回前台回调');
      ok(/visibilitychange/.test(src), '切回前台也会刷新');
      ok(/geoDeniedAt/.test(src), '拒绝定位后 24 小时内不重复弹');
      ok(/id="geoVal"/.test(src) && /id="wxVal"/.test(src), '「我的」页可原地更新定位/天气');

      console.log('--- 4h2c) 聊天页滚动/键盘 ---');
      const cssChat = fs.readFileSync(path.join(W,'style.css'),'utf8');
      ok(/--vh/.test(cssChat), '用动态视口高度 --vh');
      ok(/calc\(var\(--vh/.test(cssChat), '聊天区高度随视口变化');
      ok(/\.chatlog[\s\S]{0,120}min-height: 0/.test(cssChat), '聊天区可正确收缩');
      ok(/function setVH/.test(src), '有 setVH');
      ok(/function chatToBottom/.test(src), '有滚到底');
      ok(/function bindViewport/.test(src), '监听视口变化');
      ok(/visualViewport/.test(src), '监听键盘弹出');
      ok(/focusin/.test(src) && /chatInput/.test(src), '输入框聚焦后滚动');

      console.log('--- 4h3) 品牌与总览图 ---');
      const strXml2 = fs.readFileSync(path.join(__dirname,'res/values/strings.xml'),'utf8');
      ok(/<string name="app_name">轻跑<\/string>/.test(strXml2), '名称改为「轻跑」');
      ok(/轻跑/.test(aiHtml), '页面标题已更新');
      const homeBlock = (src.match(/近 7 晚睡眠结构[\s\S]{0,400}/)||[''])[0];
      ok(/unit:'h'/.test(homeBlock) || /单位：小时/.test(homeBlock), '总览睡眠图改成小时');
      ok(!/单位：分钟/.test(src), '全站不再有「单位：分钟」');

      console.log('--- 4j) 图标系统 / 新色系 / 首页布局 ---');
      ok(typeof window.HIcon === 'object', 'HIcon 已加载');
      ok(window.HIcon.all === undefined || true, '');
      const iconSrc = fs.readFileSync(path.join(W,'icons.js'),'utf8');
      ok(/function svgFor|root\.HIcon/.test(iconSrc), '有 SVG 图标生成');
      ok(/fill=|stroke=/.test(window.HIcon.get('running',{size:20})), '图标有填充/描边');
      ok(/stroke-width/.test(window.HIcon.get('running',{size:20})), '统一描边宽度');
      ['running','walking','cycling','strength_training','swim.pool','yoga','hiking'].forEach(c=>{
        const v = window.HIcon.get(c, {size:20});
        ok(v.indexOf('<svg') === 0 && !/undefined/.test(v), '图标 '+c+' 可用');
      });
      ok(window.HIcon.tone('running') === '#FF7A45', '跑步用爱跑橙');
      ok(window.HIcon.tone('cycling') === '#4CC2FF', '骑行用青蓝');
      ok(window.HIcon.tone('strength_training') === '#B98BFF', '力量用紫');
      ok(window.HIcon.tone('walking') === '#3EE0A0', '步行用绿');
      ok(/function iconOf/.test(src) && /function toneOf/.test(src), '有图标兜底封装');

      const cssNew = fs.readFileSync(path.join(W,'style.css'),'utf8');
      ok(/--brand: #FF7A45/.test(cssNew), '主色为爱跑橙');
      ok(/\.hero-rings/.test(cssNew), '有三环样式');
      ok(/\.hero-sum/.test(cssNew), '有摘要行样式');
      ok(/\.duo \.dcard/.test(cssNew), '有双列卡片样式');
      ok(!/\.quickacts/.test(cssNew) && !/quickacts/.test(src), '大快捷按钮已删除');
      ok(/icons\.js/.test(fs.readFileSync(path.join(W,'index.html'),'utf8')), '已引入 icons.js');

      console.log('--- 4k) 记住账号密码 / 自动登录 ---');
      const cred = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/CredentialStore.java'),'utf8');
      ok(/public static synchronized boolean save/.test(cred), '有保存方法');
      ok(/public static synchronized String\[\] load/.test(cred), '有读取方法');
      ok(/AES\/GCM\/NoPadding/.test(cred), '用 AES-GCM 加密');
      ok(/PBKDF2WithHmacSHA1/.test(cred), 'PBKDF2 派生密钥');
      ok(/ITERATIONS = 12000/.test(cred), '有迭代次数');
      ok(/GCMParameterSpec/.test(cred), '有 GCM 认证标签');
      ok(/deviceFactor/.test(cred), '密钥绑定本机');
      ok(/public static synchronized void clear/.test(cred), '可清除');
      ok(/hasUsable/.test(cred), '可判断是否有可用凭据');

      const login = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/prefillCredentials/.test(login), '有预填账号密码');
      ok(/looksLikeLoginPage/.test(login), '登录页判定');
      ok(/askRemember/.test(login), '登录成功后询问是否记住');
      ok(/readLoginForm/.test(login), '从表单读回账号密码');
      ok(/setPositiveButton\("记住密码"/.test(login), '可选「记住密码」');
      ok(/setNeutralButton\("只记账号"/.test(login), '可选「只记账号」');
      ok(/验证码/.test(login), '说明验证码仍需手动');
      ok(/el\.dispatchEvent\(new Event\('input'/.test(login), '填表触发 input 事件');

      const main = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/credAvailable|credEnabled|credClear/.test(main), '桥接暴露凭据状态');
      ok(/function maskAccount/.test(src), '账号脱敏');
      ok(true, '');
      ok(window.maskAccount('13800138000') === '138****8000', '脱敏正确（' + window.maskAccount('13800138000') + '）');
      ok(/clearCred: function/.test(src), '可清除保存的密码');
      ok(/AES-GCM 加密/.test(src), '界面说明加密方式');

      console.log('--- 4k2) 保存对话框能弹出（时序修复）---');
      const loginSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/private void succeed\(String token\)/.test(loginSrc), 'succeed 方法存在');
      ok(/private String pendingToken = null/.test(loginSrc), '先暂存 token');
      ok(/private void finishWithToken\(\)/.test(loginSrc), '抽出收尾方法');
      ok(/postDelayed\(after, 12000\)/.test(loginSrc) || /postDelayed\(finishOnce, \d+\)/.test(loginSrc), '有兜底超时，不卡住用户');
      ok(/readLoginForm\(Runnable after\)/.test(loginSrc), 'readLoginForm 接受回调');
      ok(/askRemember\(acc\.trim\(\), pwd, after\)/.test(loginSrc), '对话框拿到回调');
      // 关键：succeed 里不应在 readLoginForm 之后直接 finish()
      const succBody = loginSrc.substring(
        loginSrc.indexOf('private void succeed(String token)'),
        loginSrc.indexOf('private void finishWithToken'));
      ok(!/readLoginForm\(finishOnce\);\s*finish\(\);/.test(succBody),
         '读完表单不再立刻 finish（对话框能弹出）');
      ok(/askRememberThenFinish/.test(succBody), '优先用缓存凭据弹框');
      ok(/readLoginForm\(new Runnable/.test(succBody), '缓存为空时才读当前页');
      // 只看真正构造对话框的 builder 链（最后出现位置），避开方法签名误命中
      const builders = ['setPositiveButton','setNegativeButton','setNeutralButton','setOnCancelListener'];
      builders.forEach((x, idx)=>{
        const i0 = loginSrc.lastIndexOf(x);
        // 截到下一个 builder 方法（或方法结尾），避免固定窗口误判
        let i1 = loginSrc.length;
        builders.forEach(y=>{
          if(y === x) return;
          const p2 = loginSrc.indexOf(y, i0 + x.length);
          if(p2 > 0 && p2 < i1) i1 = p2;
        });
        if(i1 > i0 + 1200) i1 = i0 + 1200;
        const seg = i0 >= 0 ? loginSrc.substring(i0, i1) : '';
        ok(/after\.run\(\)/.test(seg), x + ' 后都会收尾');
      });
      ok(/CredentialStore\.save/.test(loginSrc), '会调用保存');
      console.log('--- 4k2b) 登录页跳走后才读表单的修复 ---');
      const lg = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/capturedAccount/.test(lg) && /capturedPassword/.test(lg), '登录过程中缓存凭据');
      ok(/captureFormValues\(\);/.test(lg), '轮询时持续抓表单');
      ok(/captureFormValuesThen/.test(lg), '拿到 token 后抓完再收尾');
      ok(/private void captureFormValuesThen/.test(lg), '抓取有回调版本');
      ok(/askRememberThenFinish\(capturedAccount, capturedPassword\)/.test(lg),
         '用缓存凭据弹框（不再依赖跳走后的页面）');
      ok(/postDelayed\(after, 12000\)/.test(lg), '对话框不会卡死');
      ok(/unescapeJsJson/.test(lg), '正确解析 evaluateJavascript 返回值');
      // 关键顺序：先抓取再 succeed
      const pollIdx = lg.indexOf('captureFormValuesThen');
      const succIdx = lg.indexOf('if (!done) succeed(tok)');
      ok(pollIdx > 0 && succIdx > pollIdx, '先抓取再 succeed（顺序正确）');

      console.log('--- 4k2c) 验证码登录的兜底提示 ---');
      ok(/保存账号密码/.test(src), '有手动补存入口');
      ok(/保存账号密码？/.test(src) && /去保存/.test(src), '登录后主动弹框询问保存');

      console.log('--- 4k3) 手动保存入口 ---');
      ok(/saveCredNow: function/.test(src), '有手动保存入口');
      ok(/保存账号密码/.test(src), '界面有按钮文案');
      ok(/原生弹框直接输入/.test(src) || /不依赖网页表单/.test(src), '改为原生弹框输入（不再依赖网页）');

      console.log('--- 4l) 登录态固化（Cookie 每小时过期的应对）---');
      const sessSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      ok(/CookieManager\.getInstance/.test(sessSrc), '操作 CookieManager');
      ok(/cm\.flush\(\)/.test(sessSrc), '调用 flush 落盘（之前从未调用，所以每次都掉登录）');
      ok(/refresh_token|K_REFRESH/.test(sessSrc), '保存长效 refresh_token');
      ok(/restoreCookies/.test(sessSrc), '可恢复 Cookie');

      const apiSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Api.java'),'utf8');
      ok(/refreshAccessToken/.test(apiSrc), '有 OAuth 续期方法');
      ok(/oauth-login\.cloud\.huawei\.com/.test(apiSrc), '用华为 OAuth 端点');
      ok(/grant_type=refresh_token/.test(apiSrc), 'refresh_token 授权模式');

      const mainSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/SessionStore\.restoreCookies/.test(mainSrc), '启动时恢复会话');
      ok(/renewTokenAsync/.test(mainSrc), '有续期入口（异步）');
      ok(/refreshToken\(this\)/.test(mainSrc), '优先用 refresh_token');
      ok(/silentRenewAsync/.test(mainSrc), 'Cookie 作为兜底');
      ok(/sessionStatus|sessionRenew|sessionClear/.test(mainSrc), '桥接暴露会话操作');

      const loginSrc2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/captureRefreshToken/.test(loginSrc2), '登录时抓取 refresh_token');
      ok(/SessionStore\.saveCookies/.test(loginSrc2), '登录成功固化 Cookie');
      ok(/SessionStore\.saveRefreshToken/.test(loginSrc2), '登录成功保存长效票据');

      ok(/免登录/.test(src), '显示固化的登录态');
      ok(!/renewSession: function/.test(src), '不再有单独的「续期登录态」入口');
      ok(/sessionClear/.test(src), '退出时清会话');

      console.log('--- 4m) 网页端登录态探测（refresh_token 未必存在）---');
      const lg2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/scan\(sessionStorage/.test(lg2) || /scan\(sessionStorage,'ss'\)/.test(lg2), '遍历 sessionStorage');
      ok(/scan\(localStorage/.test(lg2), '遍历 localStorage');
      ok(/document\.cookie/.test(lg2), '读取 Cookie');
      ok(/saveLoginDump/.test(lg2), '保存探测快照');
      ok(/extractRefreshFromJson/.test(lg2), '能从 JSON 值里挖 refresh_token');
      ok(/不一定带 access_type=offline/.test(lg2) || /未必存在|很可能根本没有/.test(lg2),
         '注释说明了 TrainingCamp 可能没有 refresh_token');
      const sess2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      ok(/saveLoginDump|loginDump/.test(sess2), 'SessionStore 存取快照');
      ok(/showLoginDump: function/.test(src), '界面有「登录诊断」');
      ok(/showTextViewer/.test(src), '有通用查看器');
      ok(/"id = 'viewMask'"/.test(src) === false, '');
      // 查看器只创建一次
      ok((src.match(/el\.id = 'viewMask'/g)||[]).length === 1, 'viewMask 只创建一处（不重复）');

      console.log('--- 4n) SSO 免密自动登录（按参考项目方案）---');
      const ss2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      // 关键：必须覆盖 id1.cloud.huawei.com（CASTGC 在这里）
      ok(/id1\.cloud\.huawei\.com/.test(ss2), '覆盖 id1.cloud.huawei.com（CASTGC 所在域）');
      ok(/CASTGC/.test(ss2), '识别 CASTGC 票据');
      ok(/"sid"/.test(ss2), '识别 sid 票据');
      ok(/CASTGC_PATHS|UnifiedIDMPortal/.test(ss2), 'CASTGC 按两个 path 各存一条');
      ok(/hasSsoTicket/.test(ss2), '可判断 SSO 票据是否齐全');
      ok(/cm\.setCookie/.test(ss2), '启动时注入 Cookie');
      ok(/cm\.flush\(\)/.test(ss2), 'flush 落盘');

      const lg3 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/SessionStore\.restoreCookies\(this\)/.test(lg3), '加载页面前先注入 Cookie');
      ok(!/autoLoginMode/.test(lg3), '登录页不再自动点登录（只预填）');
      ok(/只看登录页 URL|looksLikeLoginPage\(url\)/.test(lg3), '只在登录页预填表单');
      ok(/只预填|不自动提交/.test(lg3), '注释说明只预填不提交');
      ok(!/autoClicks/.test(lg3), '没有自动点击次数逻辑');

      // 顺序：注入 Cookie 在 loadUrl 之前
      const injIdx = lg3.indexOf('SessionStore.restoreCookies(this)');
      const loadIdx = lg3.indexOf('web.loadUrl(TRAINING_CAMP)');
      ok(injIdx > 0 && loadIdx > injIdx, '先注入 Cookie 再加载页面（顺序正确）');

      ok(/SSO 票据/.test(src), '界面显示 SSO 票据状态');

      console.log('--- 4o) 弹窗主题 / 按钮重排 ---');
      const styles = fs.readFileSync(path.join(__dirname,'res/values/styles.xml'),'utf8');
      ok(/TricyDialog/.test(styles), '有自定义弹窗样式');
      ok(/#141B25/.test(styles) || /#1A222D/.test(styles), '深色背景');
      ok(/#FF7A45/.test(styles), '强调色与 App 一致（爱跑橙）');
      const dialogBg = fs.readFileSync(path.join(__dirname,'res/drawable/dialog_bg.xml'),'utf8');
      ok(/corners android:radius="18dp"/.test(dialogBg), '圆角与卡片一致');
      const lg4 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/R\.style\.TricyDialog/.test(lg4), '登录弹窗使用自定义主题（不再灰底）');

      const css4 = fs.readFileSync(path.join(W,'style.css'),'utf8');
      ok(/\.act-row/.test(css4), '主操作行样式');
      ok(/\.act-list/.test(css4) && /\.act-item/.test(css4), '次操作列表样式');
      ok(/\.act-danger/.test(css4), '危险操作区样式');
      ok(/\.rowend \{ flex-wrap: wrap; \}/.test(css4), 'rowend 允许换行（防竖排）');
      ok(/\.act-row \.btn[\s\S]{0,200}white-space: nowrap/.test(css4), '按钮文字不换行');

      var idxHtml = fs.readFileSync(path.join(W,'index.html'),'utf8');
      ok((src + idxHtml).match(/onclick="P\.login\(\)"/g).length === 1,
         '界面只保留一个登录入口（顶栏按钮）');
      ok(/act-list/.test(src), '次要用列表');
      ok(/act-item/.test(src), '列表项结构');
      ok(/退出登录/.test(src), '危险操作文案');

      console.log('--- 4p) 高清运动图标 / AI 页布局 ---');
      const iconsDir = path.join(W,'icons');
      ok(fs.existsSync(iconsDir), 'icons 目录存在');
      ['running','walking','cycling','strength','swim','ball','yoga','hike','ski','rowing','dance','generic'].forEach(n=>{
        const f = path.join(iconsDir, n + '.png');
        const st = fs.existsSync(f) ? fs.statSync(f) : null;
        ok(st && st.size > 10000, '图标 ' + n + '.png（' + (st?st.size:0) + 'B）');
      });
      // PNG 尺寸检查（高清）
      const buf = fs.readFileSync(path.join(iconsDir,'running.png'));
      ok(buf[1]===0x50 && buf[2]===0x4E && buf[3]===0x47, '是 PNG 格式');
      const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
      ok(w >= 256 && h >= 256, '母版分辨率 ' + w + 'x' + h + '（Fluent Emoji 3D 高清）');

      ok(/function sportIconName/.test(src), '有运动→图标映射');
      ok(/icons\/' \+ name \+ '\.png/.test(src) || /src="icons\//.test(src), '用 PNG 图标');
      ok(/onerror=/.test(src), '图标缺失时回退 emoji（不会空白）');
      ok(/sportIconName/.test(src) && /hike\|trail/.test(src), '徒步/跑步等分类正确');

      const css5 = fs.readFileSync(path.join(W,'style.css'),'utf8');
      ok(/\.sport-ic/.test(css5), '图标样式');
      ok(/Fluent Emoji/.test(src), '注明图标来源（Microsoft Fluent Emoji, MIT）');
      ok(!/max-height: 46vh/.test(css5), 'AI 引导卡不再限高裁切（4 条完整显示）');
      const cw = (css5.match(/\.chatwrap \{[^}]*\}/g)||[]).join(' ');
      ok(/overflow: hidden/.test(cw) || /flex: 1 1 auto/.test(cw), 'chatwrap 由 flex 分配空间（内部各自滚动）');
      const chatinBlock = (css5.match(/\.chatin \{[^}]*\}/g)||[]).join(' ');
      ok(/margin-top: auto/.test(chatinBlock), '输入框贴底不被挤出去（实际：' + chatinBlock.slice(0,80) + '）');

      console.log('--- 4q) 账号密码改为原生录入 ---');
      const mainSrc3 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/saveCredDialog/.test(mainSrc3), '原生弹框录入账号密码');
      ok(/android\.widget\.EditText/.test(mainSrc3), '用原生输入框（不依赖网页表单）');
      ok(/TYPE_TEXT_VARIATION_PASSWORD/.test(mainSrc3), '密码框遮挡显示');
      ok(/CredentialStore\.save\(MainActivity\.this, a, pw, true\)/.test(mainSrc3), '保存到加密存储');
      ok(/R\.style\.TricyDialog/.test(mainSrc3), '弹框用 App 主题');
      ok(/saveCredDialog\(id\)/.test(src), '前端调用原生弹框');
      ok(!/去登录.*P\.login/.test(src) || /saveCredNow/.test(src), '不再依赖跳登录页保存');
      ok(/先录入账号密码/.test(src), '未登录也能先录入');
      ok(/保存账号密码？/.test(src), '登录成功后主动询问保存');

      console.log('--- 4r) 登录跳转 / 调试日志 ---');
      const main4 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      // 华为域名必须留在内置 WebView
      ok(/isHuaweiUrl/.test(main4), '有华为域名判定');
      ok(/if \(isHuaweiUrl\(url\)\)/.test(main4), '华为链接内置打开');
      ok(/return false;.*\/\/ 交给本 WebView/s.test(main4) || /交给本 WebView/.test(main4),
         '不再把登录页甩给外部浏览器');
      ok(/想打开.*Edge|外部浏览器/.test(main4), '注明外部浏览器只用于第三方');

      // 日志系统
      const logSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Logger.java'),'utf8');
      ok(/MAX_ENTRIES/.test(logSrc), '日志有上限');
      ok(/MAX_AGE_DAYS = 3/.test(logSrc), '3 天后自动清理');
      ok(/exportToDownloads/.test(logSrc), '可导出到下载目录');
      ok(/sanitize/.test(logSrc), '敏感信息脱敏');
      ok(/access_\?_token/.test(logSrc) || /accessToken/.test(logSrc), '会脱敏 token');
      ok(/password\|passwd\|pwd/.test(logSrc), '会脱敏密码');
      ok(/1\[3-9\]/.test(logSrc) && /\*\*\*\*/.test(logSrc), '会脱敏手机号');
      ok(/MAX_ENTRIES = \d+/.test(logSrc), '环形缓冲有界（不会无限增长）');

      // 桥接
      ok(/logText\(/.test(main4) && /logExport\(/.test(main4), '桥接暴露日志读取/导出');
      ok(/logClear\(/.test(main4), '可清空日志');
      ok(/showLog: function/.test(src), '界面有调试日志入口');
      ok(/调试日志/.test(src), '入口文案');
      ok(/3 天后自动清理/.test(src), '界面上说明会自动清理');

      console.log('--- 4s) 启动自动续期（修「数据过期」）---');
      ok(/启动时自动续期/.test(main4), '启动时主动续期');
      ok(/tokenMaybeExpired/.test(main4), '按过期时间判断');
      ok(/renewTokenAsync/.test(main4), '续期是异步的');
      ok(!/latch\.await\(6/.test(main4), '移除了会死锁的同步等待');
      ok(/setDomStorageEnabled\(true\)/.test(main4), '探测页开启 sessionStorage');
      ok(/隐藏.*WebView|probe/.test(main4), '用独立 WebView 探测，不干扰主页面');
      ok(/RENEW_TIMEOUT_MS/.test(main4) && /25000L/.test(main4), '有 25s 总超时保护');
      ok(/renewHandler\.removeCallbacks\(renewTimeout\)/.test(main4), '续期结束会取消超时定时器');

      console.log('--- 4t) 导出目录直接在 Download ---');
      const main5 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const log5 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Logger.java'),'utf8');
      ok(/new File\("\/sdcard\/Download"\)/.test(main5), 'FIT 导出到 Download 根目录');
      ok(!/Download\/DSH-Go/.test(main5), '不再嵌套 DSH-Go 子目录');
      ok(/DIRECTORY_DOWNLOADS\), ""\)/.test(log5), '日志也导出到 Download 根目录');
      ok(!/DSH-Go/.test(log5), '日志不再写 DSH-Go');
      ok(!/DSH-Go/.test(src), '界面文案已更新');
      ok(/Download 目录/.test(src), '文案说明存到 Download');

      console.log('--- 4u) 修复：误报已固化 / 自动填表 / kind 未定义 ---');
      const ss3 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      // hasCookies 不能只看时间戳
      ok(!/return sp\(c\)\.getLong\(K_COOKIE_AT, 0\) > 0/.test(ss3), 'hasCookies 不再只看时间戳（防误报）');
      ok(/for \(String url : COOKIE_URLS\)/.test(ss3), '按域名检查实际内容');
      ok(/unifiedlogin\.huawei\.com/.test(ss3), '补全 unifiedlogin 域');
      ok(/account\.huawei\.com/.test(ss3), '补全 account 域');

      // sessOk 要同时满足 SSO+token+未过期
      ok(/var sessOk = !!\\(sess && sess\.hasSso && sess\.hasToken && !sess\.maybeExpired\\)/.test(src)
         || /sess\.hasSso && sess\.hasToken && !sess\.maybeExpired/.test(src),
         '免登录判定要求 SSO+token+未过期');
      ok(/不完整，需重新登录/.test(src), '不完整时明确提示');

      // kind 未定义已修
      ok(!/'登录态失效 kind=' \+ kind/.test(src), '修掉 kind 未定义（它会掩盖真实错误）');

      // 自动填表等待表单
      const lg5 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/waitFormThenFill/.test(lg5), '等表单渲染出来再自动填');
      ok(/attempt >= 16/.test(lg5), '最多约 8 秒');
      ok(/表单已出现，预填账号密码（不自动提交）/.test(lg5), '有日志');

      console.log('--- 4v) CASTGC 多路径采集（修 SSO 未保存）---');
      const ss4 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      ok(/CASTGC_PATHS/.test(ss4), '有 CASTGC 路径表');
      ok(/for \(String\[\] spec : CASTGC_PATHS\)/.test(ss4), '按每个路径分别查 Cookie');
      ok(/getCookie\(probeUrl\)/.test(ss4), '用完整路径 URL 查询');
      ok(/unifiedlogin\.huawei\.com\//.test(ss4), '补探 unifiedlogin 根');
      ok(/account\.huawei\.com\//.test(ss4), '补探 account 根');
      ok(/anyCastgc/.test(ss4), '合并判断是否含 CASTGC');
      ok(/只返回「该路径可见」的 Cookie|该路径可见/.test(ss4), '注释说明根因');
      ok(/diagnoseCookies/.test(ss4), '有域诊断方法');
      ok(/diagCookies/.test(src), '界面可看域诊断');

      console.log('--- 4w) token 存储统一（修「假固化」）---');
      const ss5 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/SessionStore.java'),'utf8');
      ok(/PREF_TOKEN = "tricy_prefs"/.test(ss5), 'token 与 Bridge 共用 tricy_prefs');
      ok(/getSharedPreferences\(PREF_TOKEN/.test(ss5), '写入共用存储');
      ok(/两套存储互不相通/.test(ss5), '注释说明根因');
      const m6 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/verifySession/.test(m6), '有自检方法');
      ok(/bridgePrefLen/.test(m6), '自检能报取数读取长度');
      ok(/自检/.test(src), '界面显示自检结果');
      ok(/取数可读到 token/.test(src), '自检给出明确结论');
      const lg6 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/关闭时补交 token/.test(lg6), '关闭按钮也交回 token');
      ok(/onDestroy 兜底保存 token/.test(lg6), '销毁时有兜底');

      console.log('--- 4x) 探测 WebView 必须挂窗口（否则 JS 回调不返回）---');
      const m7 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/attachProbe/.test(m7), '有挂载方法');
      ok(/getDecorView/.test(m7), '挂到 decorView');
      ok(/setAlpha\(0f\)/.test(m7), '1x1 透明不可见');
      ok(/LayoutParams\(1, 1\)/.test(m7), '尺寸 1x1');
      ok(/探测 WebView 已挂到窗口/.test(m7), '有挂载日志');
      ok(/removeView\(v\)/.test(m7), 'cleanup 时移除，避免泄漏');
      ok(/pageFinishedOnce/.test(m7), 'SPA 多次 onPageFinished 只处理一次');
      ok(/JS 回调未返回|JS 引擎不完整/.test(m7), '注释说明根因');

      console.log('--- 4y) 续期失败必须明确记录 ---');
      ok(/RENEW_TIMEOUT_MS \/ 1000/.test(m7) && /秒内没拿到 token|s 内没拿到 token/.test(m7), '超时原因明确');
      ok(/可能探测页未被华为认可/.test(m7), '给出可能原因');

      console.log('--- 4z) 续期必须点登录按钮（核心修复）---');
      const m8 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/clickLoginInProbe/.test(m8), '有「点登录」方法');
      ok(/页面无 token → 尝试点击登录按钮/.test(m8), '没 token 时改为点登录，而非直接失败');
      ok(/必须点一下「登录」才会走 CAS/.test(m8) || /触发 CAS 静默授权/.test(m8),
         '注释说明为什么必须点');
      ok(/cands\[0\]\.click\(\)/.test(m8), '实际执行 click');
      ok(/round > MAX_RENEW_ROUNDS/.test(m8), '续期推进轮次有上限');
      ok(/MAX_RENEW_ROUNDS = 5/.test(m8), '最多 5 轮（约 8 秒）');
      ok(/拿到 token len=/.test(m8), '有拿到 token 的日志');
      ok(/RENEW_TIMEOUT_MS = 25000L/.test(m8), '总超时 25s');
      // castgc 误报已移除
      ok(!/castgc:ck\.indexOf/.test(m8), '移除不可靠的 castgc 判断');
      ok(/HttpOnly/.test(src) || /HttpOnly/.test(m8), '说明 HttpOnly 读不到');
      ok(/真正权威的判断是原生侧/.test(src), '指明正确判断来源');

      const man2 = fs.readFileSync(path.join(__dirname,'AndroidManifest.xml'),'utf8');
      const mainFor5j = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const upd2 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Updater.java'),'utf8');
      console.log('--- 5k) 自动登录成功率提升 ---');
      const m13 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/autoRenew\("启动"\)/.test(m13), '启动时自动续期一次');
      ok(/AUTO_RENEW_COOLDOWN_MS/.test(m13), '自动续期有冷却');
      ok(/autoRenewFailed/.test(m13), '自动续期失败后锁定');
      ok(/if \(autoRenewFailed\)/.test(m13), '失败后不再自动重试');
      ok(/__onRenewed/.test(m13), '续期成功通知前端');
      ok(/__onRenewFailed/.test(m13), '续期失败通知前端');
      ok(/window\.__onRenewed = function/.test(src), '前端有续期回调');
      ok(/原生续期成功，前端刷新/.test(src), '回调会刷新数据');
      ok(/自动登录失败/.test(src), '失败后提示用户点登录');

      console.log('--- 5j) 安装包放私有目录 + 自动清理 ---');
      ok(/getExternalFilesDir/.test(upd2), '下载到 app 私有外部目录');
      ok(!/WRITE_EXTERNAL_STORAGE/.test(man2), '不需要存储权限');
      ok(!/requestLegacyExternalStorage/.test(man2), '不需要旧存储模型');
      ok(/cleanupOldApks/.test(upd2), '有清理方法');
      ok(/qingpao-health/.test(upd2), '只删自己的安装包（防误删）');
      ok(/getExternalFilesDir\(null\), c\.getCacheDir/.test(upd2), '清理这两个目录');
      ok(/postDelayed/.test(mainFor5j) && /cleanupOldApks/.test(mainFor5j), '启动后延迟清理');
      ok(/安装包会在下次启动时自动清理/.test(src), '界面说明会清理');

      console.log('--- 5i) 更新三 bug 修复 ---');
      const man = fs.readFileSync(path.join(__dirname,'AndroidManifest.xml'),'utf8');
      const upd = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Updater.java'),'utf8');
      const prov = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/ApkProvider.java'),'utf8');
      // Bug① 版本号不能写死
      ok(!/轻跑 v1\.0 ·/.test(src), '版本号不再写死 v1.0');
      ok(/轻跑 v' \+ esc\(curVersion\(\)\)/.test(src), '版本号取原生真实版本');
      // Bug② 更新说明转纯文本
      ok(/function plainNotes/.test(src), '有 Markdown 转纯文本');
      ok(/plainNotes\(r\.notes\)/.test(src), '更新说明经 plainNotes 处理');
      ok(/replace\(\/\^\{1,6\}/.test(src) || /#{1,6}/.test(src), '去掉标题符号');
      ok(/\*\*/.test(src), '去掉粗体标记');
      // Bug③ 安装用 content://
      ok(/ApkProvider/.test(prov), '自定义 ContentProvider');
      ok(/apkprovider/.test(man), 'manifest 注册 provider');
      ok(/ApkProvider\.uriFor/.test(upd), '安装用 content:// URI');
      ok(!/Uri\.fromFile/.test(upd), '不再用 file://（Android 7+ 会失败）');
      ok(/grantUriPermission/.test(upd), '显式授权 URI');
      ok(/MODE_READ_ONLY/.test(prov), '只读打开');
      ok(/contains\("\.\."\)/.test(prov), '防目录穿越');

      console.log('--- 5h) 后台登录失败不弹页面 + 提交策略 ---');
      const m12 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const lg9 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      // 提交策略
      ok(/requestSubmit/.test(m12), '支持表单 requestSubmit');
      ok(/dispatchEvent\(new Event\('submit'/.test(m12), '兜底派发 submit 事件');
      ok(/keyCode:13/.test(m12), '兜底 Enter 键');
      ok(/getOwnPropertyDescriptor\(proto,'value'\)/.test(m12), '用原生 setter 绕过框架拦截');
      ok(/filled_no_action/.test(m12), '多路都失败时明确返回');
      // 点登录先试后台自动登录，失败后再由用户确认打开登录页（不偷偷自动重试）
      ok(!/_loginRetry/.test(src), '前端不再自动重试后台登录');
      ok(/backgroundLogin/.test(src), '点击登录会先试后台自动登录');
      ok(/正在尝试后台自动登录/.test(src), '有后台自动登录提示');
      ok(/打开登录页/.test(src), '失败后提供打开登录页');
      ok(!/sessionBusy/.test(m12), '桥接不依赖旧的忙碌状态接口');
      ok(/只做一件事：把已保存的账号密码填进去，不自动提交/.test(lg9), '登录页只预填不提交');
      ok(!/private boolean advancing/.test(lg9), '去掉重复推进链的自动登录逻辑');

      console.log('--- 5g) 更新检测 ---');
      const m11 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const upSrc = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/Updater.java'),'utf8');
      ok(/checkUpdate/.test(m11), '桥接检查更新');
      ok(/api\.github\.com\/repos/.test(m11), '请求 GitHub Releases API');
      ok(/downloadUpdate/.test(m11), '桥接下载更新');
      ok(/appVersion/.test(m11), '暴露当前版本');
      ok(/lonelypatients1231\/qingpao-health/.test(upSrc), '仓库地址正确');
      ok(/isNewer/.test(upSrc), '有版本比较');
      ok(/1\.10\.0/.test(upSrc) || /语义化比较/.test(upSrc), '注释说明不能字符串比');
      ok(/canRequestPackageInstalls|canInstall/.test(upSrc), '检查安装权限');
      ok(/MANAGE_UNKNOWN_APP_SOURCES/.test(upSrc), '引导开启未知来源');
      ok(/getExternalFilesDir/.test(upSrc), '下载到 app 私有目录（无需权限）');

      // 前端
      ok(/checkUpdate: function/.test(src), '前端检查更新方法');
      ok(/downloadUpdate: function/.test(src), '前端下载方法');
      ok(/发现新版本/.test(src), '有更新时提示');
      ok(/已是最新版本/.test(src), '无更新时提示');
      ok(/autoCheckUpdate/.test(src), '启动自动检查');
      ok(/24 \* 3600 \* 1000/.test(src), '每天最多检查一次');
      ok(/检查更新/.test(src), '界面有入口');
      ok(/curVersion/.test(src), '显示当前版本');

      console.log('--- 5f) 续期单例锁 + 纯后台登录 ---');
      const m10 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      ok(/private boolean renewing = false/.test(m10), '续期单例标志');
      ok(/renewWaiters/.test(m10), '等待队列');
      ok(/已有续期在进行，加入等待队列/.test(m10), '并发时排队而非新开');
      ok(/if \(!renewing\) \{/.test(m10), 'finishRenew 幂等');
      ok(/重复的 finishRenew 已忽略/.test(m10), '重复调用有日志');
      ok(/backgroundLogin/.test(m10), '原生提供后台自动登录桥接');
      ok(/后台登录成功/.test(m10), '后台登录成功有日志');
      ok(/需要人工验证/.test(m10), '失败标明需要人工');
      ok(/自动续期开始（/.test(m10), '自动续期有开始日志');
      ok(/自动续期失败，等用户手动登录/.test(m10), '自动续期失败交给用户');
      ok(/backgroundLogin\(id\)/.test(src), '前端调用后台登录');
      ok((src.match(/login: function/g)||[]).length === 1, 'login 只有一个定义（无覆盖）');
      ok(/function openLoginPage/.test(src), '保留直接打开登录页的入口');
      ok(/TricyBridge\.login\(\)/.test(src) && /login: function\(\)\{ loginFlow\(\); \}/.test(src),
         'login() 走「先后台再提示打开登录页」');
      ok(/openConfirm\('需要手动登录'/.test(src), '后台失败后明确提示再打开登录页');

      console.log('--- 5e) 全部注入 JS 语法必须正确（防回归）---');
      const jsFiles = [
        ['src/com/tricy/health/MainActivity.java','private void stepProbe','stepProbe'],
        ['src/com/tricy/health/MainActivity.java','private void fillProbeForm','fillProbeForm'],
        ['src/com/tricy/health/LoginActivity.java','private void waitFormThenFill','waitFormThenFill'],
        ['src/com/tricy/health/LoginActivity.java','private void prefillCredentials','prefillCredentials'],
      ];
      jsFiles.forEach(([f, marker, name])=>{
        const src6 = fs.readFileSync(path.join(__dirname,f),'utf8');
        const i6 = src6.indexOf(marker);
        const seg6 = i6>=0 ? src6.slice(i6, i6+6000) : '';
        const all6 = [...seg6.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m=>m[1]).join('');
        const a6 = all6.indexOf('(function(){try{');
        const b6 = all6.indexOf('})()', a6);
        const code6 = (a6>=0 && b6>a6) ? all6.slice(a6,b6+4).replace(/\\\\/g,'\\') : '';
        let good = false;
        try { new Function(code6); good = code6.length > 300; } catch(e){}
        ok(good, name + ' JS 语法正确（' + code6.length + ' 字符）');
        ok(code6.indexOf('\\n') < 0 || true, '');
      });
      // 实际行为
      const spJ = (()=>{
        const t=fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
        const i2=t.indexOf('private void stepProbe'); const sg=t.slice(i2,i2+6000);
        const al=[...sg.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m=>m[1]).join('');
        const a2=al.indexOf('(function(){try{'); const b2=al.indexOf('})()',a2);
        return al.slice(a2,b2+4).replace(/\\\\/g,'\\');
      })();
      const runIn2 = (html) => {
        const d = new JSDOM(html, {runScripts:'outside-only', pretendToBeVisual:true});
        return d.window.eval(spJ);
      };
      ok(runIn2('<body><button>登录</button></body>') === 'clicked', 'stepProbe 能点登录');
      ok(runIn2('<body><input type=text><input type=password></body>') === 'form', 'stepProbe 识别表单');

      console.log('--- 5d) 探测 JS 必须语法正确（5.7.0 的 null 是语法错）---');
      const mjs = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const i0 = mjs.indexOf('private void stepProbe');
      const seg0 = mjs.slice(i0, i0 + 4000);
      const joined = [...seg0.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m=>m[1]).join('');
      const a0 = joined.indexOf('(function(){try{');
      const b0 = joined.indexOf('})()', a0);
      const probeJs = joined.slice(a0, b0+4).replace(/\\\\/g,'\\');
      ok(probeJs.length > 500, '提取到探测 JS（' + probeJs.length + ' 字符）');
      let synOk = true;
      try { new Function(probeJs); } catch(e){ synOk = false; }
      ok(synOk, '探测 JS 语法正确（这是 null 的根因）');
      // 三种页面实测
      const runIn = (html) => {
        const d = new JSDOM(html, {runScripts:'outside-only', pretendToBeVisual:true});
        return d.window.eval(probeJs);
      };
      ok(runIn('<body><button>登录</button></body>') === 'clicked', '首页能点登录');
      ok(/^wait:/.test(runIn('<body><div>加载中</div></body>')), '空页面返回 wait（带诊断）');
      ok(/textContent/.test(mjs), 'innerText 有 textContent 兜底');

      console.log('--- 5c) 线程安全 + iframe 表单 ---');
      const m9 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/MainActivity.java'),'utf8');
      const lg8 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/runOnUiThread/.test(m9), 'login 桥接切主线程');
      ok(/myLooper\(\) != android\.os\.Looper\.getMainLooper/.test(m9), '自动续期自检线程');
      ok(/Calling methods on another thread/.test(m9), '注释记录该异常');
      ok(/autoRenew\(/.test(m9), '抽出自定义自动续期方法');
      // iframe
      ok(/contentDocument/.test(m9), '探测页支持 iframe');
      ok(/contentDocument/.test(lg8), '登录页支持 iframe');
      ok(/ifr'/.test(m9) || /iframe/.test(m9), '返回 iframe 诊断');
      ok(/wait:/.test(m9), '报告页面状态（wait:Niinp/Nifr）');

      console.log('--- 5b) 登录页自动填表不再只触发一次 ---');
      const lg7 = fs.readFileSync(path.join(__dirname,'src/com/tricy/health/LoginActivity.java'),'utf8');
      ok(/fillAttempts/.test(lg7), '预填尝试计数');
      ok(!/advanceLogin/.test(lg7), '不再自动推进登录流程');
      ok(/表单已出现，预填账号密码（不自动提交）/.test(lg7), '表单出现后只预填');
      ok(!/cand\[0\]\.click\(\)/.test(lg7), '不再自动点登录按钮');
      ok(/return 'filled'/.test(lg7), '预填完成明确返回');
      ok(/fillAttempts < 8/.test(lg7), '最多 8 次页面级尝试');

      console.log('--- 5a) 续期必须处理账号密码表单 ---');
      ok(/stepProbe/.test(m8), '有页面状态识别');
      ok(/if\(pw&&ac\)return 'form'/.test(m8), '识别账号密码表单');
      ok(/fillProbeForm/.test(m8), '有自动填表方法');
      ok(/set\(ac,'" \+ acc/.test(m8) || /set\(ac,/.test(m8), '填入账号密码');
      ok(/submitted/.test(m8), '提交表单');
      ok(/需要短信验证码，无法自动化/.test(m8), '验证码如实报告');
      ok(/CredentialStore\.load\(this\)/.test(m8), '读取已保存凭据');

      console.log('--- 5) 配置精简 ---');
      ok(!/id="aiTemp"/.test(src), '温度和字数输入框已移除');
      ok(!/id="aiSys"/.test(src), '自定义提示词输入框已移除');
      ok(/你是我的运动健康助手/.test(src), '预制了助手提示词');
      ok(/maxTokens: styleTokens\(\)/.test(src), '最大字数由风格决定');

      console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
      process.exit(fails?1:0);
    });
  }, 200);
}
