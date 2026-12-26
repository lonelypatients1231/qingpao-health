/* AI 设置里的天气状态 / 自动定位刷新 / 旧坐标不冒充新定位 */
const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const W=path.join(__dirname,'assets/www');
let fails=0; const ok=(c,m)=>{console.log((c?'ok: ':'FAIL: ')+m); if(!c)fails++;};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms||20));

(async()=>{
  const dom=new JSDOM(fs.readFileSync(path.join(W,'index.html'),'utf8'),
   {url:require('url').pathToFileURL(path.join(W,'index.html')).href,runScripts:'dangerously',
    resources:'usable',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
  const window=dom.window;
  const PREFS={};
  let locateCalls=0, weatherCalls=0, fixedAt=Date.now();
  let locateResult={ok:true,lat:31.5,lon:120.3,acc:22,at:Date.now()};
  window.TricyBridge={platform:()=>'android',getToken:()=>'tok_abcdefghijklmnopqrstuvwxyz0123456789',
   getTokenAt:()=>Date.now(),setToken(){},clearToken(){},login(){},
   getPref:(k,d)=>(k in PREFS?PREFS[k]:d),putPref:(k,v)=>{PREFS[k]=v;},toast(){},
   locateFreshAsync:(id)=>{ locateCalls++; setTimeout(()=>window.__bridgeResult(id,JSON.stringify(locateResult)),5); },
   locateAsync:(id)=>{ locateCalls++; setTimeout(()=>window.__bridgeResult(id,JSON.stringify(locateResult)),5); },
   weatherByCoordAsync:(lat,lon,id)=>{ weatherCalls++; setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
     {ok:true,city:'无锡 滨湖区',temp:5,feels:3,text:'零星小雨',humidity:80,wind:9,
      precipMm:0.2,precipProb:30,code:61,tMax:7,tMin:2,advice:'适合室内训练',at:Date.now()})),5); },
   weatherAsync:(c,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify({ok:false})),5),
   fetchAsync:(k,d,id)=>setTimeout(()=>window.__bridgeResult(id,JSON.stringify(
     {ok:true,data:{sleep:[],acts:[]},at:Date.now()})),5)};

  for(let i=0;i<80 && typeof window.loadWeather!=='function';i++) await wait(50);

  console.log('--- 1) 有天气但没设手动城市：AI 设置不能显示“未设置” ---');
  window.ss('geo', JSON.stringify({lat:31.5,lon:120.3,acc:22,at:Date.now()}));
  window.ss('city','');
  window.ss('aiModel','DeepSeek-V4.1-Flash');
  await window.loadWeather();
  await wait(30);
  window.P.openAiSheet();
  const mask=window.document.getElementById('pkMask');
  ok(/5℃/.test(mask.textContent) && !/未设置/.test(mask.textContent), '面板显示实际天气（'+mask.textContent.replace(/\s+/g,' ').slice(0,80)+'）');
  ok(/自动定位/.test(mask.textContent), '标注来自自动定位');
  window.closePicker();

  console.log('--- 2) 坐标过期自动重新定位（即便天气还没过期）---');
  const oldAt = Date.now() - 40*60*1000;
  window.ss('geo', JSON.stringify({lat:31.5,lon:120.3,acc:22,at:oldAt}));
  window.ss('wx_last', JSON.stringify({ok:true,city:'无锡',temp:5,feels:3,text:'零星小雨',humidity:80,
    wind:9,precipMm:0.2,precipProb:30,code:61,tMax:7,tMin:2,advice:'x',at:Date.now()}));
  // 模拟 App 刚启动，内存天气为空 → 应该从 wx_last 恢复，同时调用定位刷新
  const beforeLocate=locateCalls, beforeWeather=weatherCalls;
  window.ss('geoDeniedAt','');
  window.WEATHER = null;
  // 直接通过 loadWeather 触发（weatherFresh 应因坐标过期返回 false）
  await window.loadWeather();
  await wait(60);
  ok(locateCalls>beforeLocate, '坐标过期触发重新定位');
  ok(weatherCalls>beforeWeather, '重新定位后更新天气');

  console.log('--- 3) 强制刷新失败退回旧位置：不能伪造成刚更新 ---');
  const staleFixedAt = Date.now() - 45*60*1000;
  const oldGeoAt = Date.now() - 50*60*1000;
  window.ss('geo', JSON.stringify({lat:30.1,lon:120.1,acc:30,at:oldGeoAt}));
  locateResult={ok:true,lat:30.1,lon:120.1,acc:30,at:staleFixedAt}; // 原生退回上次旧位置
  await window.loadWeather(true);
  await wait(40);
  const saved=JSON.parse(window.TricyBridge.getPref('geo','{}'));
  ok(saved.at===staleFixedAt, '保存的是系统定位时间而不是当前时间（at=' + saved.at + '，旧=' + staleFixedAt + '）');
  ok(Date.now()-saved.at > 30*60*1000, '旧位置仍判为过期');

  console.log('--- 4) 定位字段（lat/lon 不完整）先恢复上次天气 ---');
  window.ss('geo', JSON.stringify({lat:31.5,lon:120.3,acc:22,at:Date.now()}));
  window.ss('wx_last', JSON.stringify({ok:true,city:'无锡',temp:5,feels:3,text:'零星小雨',humidity:80,
    wind:9,precipMm:0.2,precipProb:30,code:61,tMax:7,tMin:2,advice:'x',at:Date.now()}));
  window.WEATHER=null;
  window.ss('geoDeniedAt', String(Date.now()));
  locateResult={ok:false,error:'没有定位权限'};
  await window.loadWeather();
  await wait(40);
  const chip=window.document.getElementById('wxChip').textContent;
  ok(/5/.test(chip) && /无锡/.test(chip), '定位被拒仍显示已保存的天气（'+chip+'）');

  console.log('--- 5) 定位退回旧位置后，不能再拿旧坐标刷新天气（避免“旧地点+新时间”）---');
  const staleGeoAt = Date.now() - 40*60*1000;
  window.ss('geo', JSON.stringify({lat:30.2,lon:120.2,acc:30,at:staleGeoAt,fail:1,triedAt:Date.now()}));
  locateResult={ok:true,lat:30.2,lon:120.2,acc:30,at:staleGeoAt};
  window.WEATHER=null;
  const beforeWx=weatherCalls;
  const r=await window.loadWeather();
  await wait(40);
  ok(r==null || r.ok===false || weatherCalls===beforeWx, '没有用旧坐标去取一份“新鲜”天气');
  ok(weatherCalls===beforeWx, '旧位置未触发天气请求');

  console.log(fails?('\n✗ '+fails+' 失败'):'\n✓ 全部通过');
  process.exit(fails?1:0);
})();
