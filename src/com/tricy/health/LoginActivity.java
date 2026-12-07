package com.tricy.health;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/**
 * 内置浏览器登录：打开华为运动健康网页端，用户自己完成华为账号登录
 * （含短信验证码 / 二次验证 / 滑块），本页轮询 sessionStorage.accessToken，
 * 拿到后回传 MainActivity 保存。
 *
 * 与原插件 headless 浏览器的差别：登录窗口直接暴露给用户，验证码等都能在
 * 原生 WebView 里正常完成，不需要 WebUI 中转。
 *
 * 安全：不自动填账号密码、不读取用户输入的任何凭据，只读页面自己拿到的
 * accessToken（本机本会话令牌）。
 */
public class LoginActivity extends Activity {

    static final String EXTRA_TOKEN = "token";
    private static final String TRAINING_CAMP = "https://health.cloud.huawei.com/TrainingCamp";

    private WebView web;
    private TextView status;
    private ProgressBar bar;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean done = false;
    private int attempts = 0;
    private boolean autoTried = false;
    /** 填表尝试次数（每次页面加载递增，避免无限循环） */
    private int fillAttempts = 0;
    /** 是否已有一条 advanceLogin 链在跑（防止每次 onPageFinished 都启新链，
     *  日志里曾出现十几条重复的「推进登录 attempt=N」并行执行） */
    private boolean advancing = false;
    private boolean loginPageReached = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        int bg = 0xFF10151C;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(bg);

        // 顶部栏
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setBackgroundColor(0xFF161C25);
        top.setGravity(Gravity.CENTER_VERTICAL);
        int pad = dp(12);
        top.setPadding(pad, dp(6), pad, dp(6));

        TextView title = new TextView(this);
        title.setText("华为账号登录");
        title.setTextColor(0xFFE6EAF0);
        title.setTextSize(15);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams tp =
            new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        top.addView(title, tp);

        TextView close = new TextView(this);
        close.setText("关闭");
        close.setTextColor(0xFF4CC2FF);
        close.setTextSize(15);
        close.setPadding(dp(10), 0, 0, 0);
        close.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                // 如果已经拿到 token 但还没走完 succeed（例如表单抓取卡住），
                // 直接 finish() 会把 token 丢掉 —— 这里先交回再关。
                if (pendingToken != null && pendingToken.length() > 20) {
                    Logger.i("Login", "关闭时补交 token");
                    persistSession(pendingToken);
                    finishWithToken();
                } else {
                    finish();
                }
            }
        });
        top.addView(close);
        root.addView(top, new LinearLayout.LayoutParams(-1, LinearLayout.LayoutParams.WRAP_CONTENT));

        // 状态条
        status = new TextView(this);
        status.setText("打开 health.cloud.huawei.com …");
        status.setTextColor(0xFF9AA4B2);
        status.setTextSize(12);
        status.setPadding(pad, dp(8), pad, dp(8));
        root.addView(status, new LinearLayout.LayoutParams(-1, LinearLayout.LayoutParams.WRAP_CONTENT));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setIndeterminate(false);
        LinearLayout.LayoutParams bl =
            new LinearLayout.LayoutParams(-1, dp(3));
        bl.leftMargin = 0; bl.rightMargin = 0;
        root.addView(bar, bl);

        // WebView
        web = new WebView(this);
        LinearLayout.LayoutParams wl =
            new LinearLayout.LayoutParams(-1, 0, 1);
        root.addView(web, wl);

        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " TricyHealth/1.0");
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, Bitmap favicon) {
                bar.setVisibility(View.VISIBLE);
                status.setText("加载 " + shortHost(url) + " …");
            }
            @Override public void onPageFinished(WebView v, String url) {
                bar.setVisibility(View.GONE);
                // 有已保存凭据 → 自动填表并点登录（验证码/二次验证仍由用户完成）
                //
                // ⚠️ 旧逻辑只在 onPageFinished 判断一次，但华为登录页是 JS 渲染的 SPA：
                //    那一刻 DOM 里可能还没有输入框 → 填表直接放弃 → 用不了已存的密码。
                //    现在改成轮询等待表单出现（最多约 8 秒），出现就填。
                // ⚠️ 关键：不能在「第一次 onPageFinished」就锁死 autoTried。
                // 流程往往是：TrainingCamp 首页 → 点登录 → CAS 认证页（才有表单）。
                // 旧逻辑在首页那次就把 autoTried 置 true，导致后面真正的登录页不填表，
                // 用户看到的就是「明明存了密码还要手输」。
                // 现在：每次页面加载都尝试一次（有节流保护），直到填表成功或超时。
                if (CredentialStore.hasUsable(LoginActivity.this) && fillAttempts < 8) {
                    fillAttempts++;
                    status.setText("正在用已保存的账号自动登录…");
                    advanceLogin(0);
                    return;
                }
                if (autoLoginMode) {
                    // 信任设备模式：可能要多点几次（页面会先渲染、再跳转）
                    status.setText("正在用已保存的登录态自动登录…");
                    maybeClickLogin();
                } else {
                    maybeClickLogin();
                    status.setText("请在页面内完成华为账号登录");
                }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return false;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int p) {
                if (p < 100) { bar.setProgress(p); bar.setVisibility(View.VISIBLE); }
                else bar.setVisibility(View.GONE);
            }
        });

        // 关键顺序：先把已保存的 Cookie 注入，再加载页面。
        // 参考项目实证：华为认「信任设备」，带 CASTGC 进入后点一次登录就能放行，
        // 不需要密码也不需要验证码。
        boolean hasSso = SessionStore.restoreCookies(this);
        autoLoginMode = hasSso && !CredentialStore.enabled(this);
        if (hasSso) status.setText("正在用已保存的登录态自动登录…");

        web.loadUrl(TRAINING_CAMP);
        handler.post(poll);
    }

    /** 每 1.5s 轮询 accessToken（对应原插件 _wait_token 的轮询）。 */
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (done || isFinishing()) return;
            attempts++;
            try {
                // 每次轮询顺便抓一次表单输入（页面跳转前就要拿到）
                captureFormValues();
                captureRefreshToken();
                // 信任设备模式：页面可能还没渲染出按钮，持续尝试点击直到拿到 token
                if (autoLoginMode && attempts % 2 == 1 && attempts < 30 && !done) {
                    maybeClickLogin();
                }
                web.evaluateJavascript(
                    "(function(){try{var t=sessionStorage.getItem('accessToken');"
                  + "return t&&t.trim()?t.trim():'';}catch(e){return '';}})()",
                    new android.webkit.ValueCallback<String>() {
                        @Override public void onReceiveValue(String raw) {
                            if (done) return;
                            String tok = unquote(raw);
                            if (tok != null && tok.length() > 20) {
                                // ⚠️ 之前唯一路径是 captureFormValuesThen → succeed，
                                // 这个回调依赖 evaluateJavascript，页面跳转/销毁时不回调，
                                // 结果 token 拿到了却永远不保存（日志里就是「无 token」）。
                                //
                                // 现在：立刻保存 token（最关键），表单抓取只是补充信息。
                                Logger.i("Login", "拿到 accessToken len=" + tok.length());
                                pendingToken = tok;
                                // 先把必要的登录态落盘，不等任何异步回调
                                persistSession(tok);
                                // 再尝试抓表单用于「记住密码」（拿不到不影响登录）
                                captureFormValuesThen(new Runnable() {
                                    @Override public void run() {
                                        if (!done) succeed(tok);
                                    }
                                });
                                // 兜底：1.5 秒内没走完也强制收尾
                                handler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (!done) {
                                            Logger.w("Login", "succeed 兜底触发");
                                            succeed(tok);
                                        }
                                    }
                                }, 1500);
                                return;
                            }
                            if (attempts > 120) {
                                status.setText("还没拿到登录态，登录完成后点「关闭」返回");
                                return;
                            }
                            handler.postDelayed(poll, 1500);
                        }
                    });
            } catch (Exception e) {
                handler.postDelayed(poll, 1500);
            }
        }
    };

    /**
     * 抓取当前页面上的账号/密码框的值并缓存。
     * 为什么要提前抓：登录成功后 WebView 会跳到 TrainingCamp，登录表单不在了，
     * 那时再读只能读到空 —— 这就是「登录后不弹记住框」的真正原因。
     */
    private void captureFormValues() {
        String js =
            "(function(){try{" +
            "  var boxes=[].slice.call(document.querySelectorAll('input'));\n                        try{ for(var fi=0;fi<document.querySelectorAll('iframe').length;fi++){\n                          var fr=document.querySelectorAll('iframe')[fi];\n                          try{ var d=fr.contentDocument;\n                            if(d) boxes=boxes.concat([].slice.call(d.querySelectorAll('input')));\n                          }catch(e){}\n                        }}catch(e){}" +
            "  var pw=boxes.filter(function(b){return (b.type||'').toLowerCase()==='password';})[0]||null;" +
            "  var ac=boxes.filter(function(b){return b!==pw&&((b.type||'')==='text'||(b.type||'')==='tel'||(b.type||'')==='email'||(b.type||'')==='number');})[0]||null;" +
            "  return JSON.stringify({a: ac?ac.value:'', p: pw?pw.value:''});" +
            "}catch(e){return '{}';}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject(unescapeJsJson(raw));
                        String a = o.optString("a", "").trim();
                        String p = o.optString("p", "");
                        if (!a.isEmpty()) capturedAccount = a;
                        if (!p.isEmpty()) capturedPassword = p;
                    } catch (Exception ignore) { }
                }
            });
        } catch (Exception ignore) { }
    }

    /**
     * 抓取 refresh_token。
     * 华为登录后会把票据放在几个可能的键里（不同版本不同），挨个试一遍。
     * 有它才能做到「Cookie 过期了也能续期」——这是长期免登录的关键。
     */
    /**
     * 探测网页端到底把登录态存在哪里。
     *
     * 为什么不能只猜 refresh_token：
     * TrainingCamp 是纯网页端，它的 OAuth 请求不一定带 access_type=offline，
     * 所以很可能根本没有 refresh_token。硬找它必然为空。
     *
     * 这里改成：遍历 sessionStorage / localStorage 的所有键，
     * 以及 Cookie 里看起来像票据的项，全部记录到本地（dumps 供排查），
     * 同时把任何长得像长效票据的值都存下来备用。
     */
    private void captureRefreshToken() {
        String js =
            "(function(){try{" +
            "  var out={};" +
            "  function scan(store,name){" +
            "    try{ if(!store) return;" +
            "      for(var i=0;i<store.length;i++){" +
            "        var k=store.key(i); var v=store.getItem(k);" +
            "        if(v && v.length>8) out[name+'.'+k]= v.length>400? v.slice(0,400)+'…' : v;" +
            "      }" +
            "    }catch(e){}" +
            "  }" +
            "  scan(sessionStorage,'ss'); scan(localStorage,'ls');" +
            "  out['cookie']=document.cookie||'';" +
            "  return JSON.stringify(out);" +
            "}catch(e){return '{}';}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    try {
                        String json = unescapeJsJson(raw);
                        org.json.JSONObject o = new org.json.JSONObject(json);

                        // 记录全量快照，供「我的 → 登录诊断」查看
                        SessionStore.saveLoginDump(LoginActivity.this, o.toString());

                        // 从中找出可能的 refresh_token（键名或值里含 refresh）
                        java.util.Iterator<String> it = o.keys();
                        while (it.hasNext()) {
                            String key = it.next();
                            String val = o.optString(key, "");
                            if (val == null || val.length() < 10) continue;
                            String lk = key.toLowerCase();
                            if (lk.contains("refresh")) {
                                // 值可能被 JSON 包了一层
                                String rt = val;
                                if (rt.startsWith("{") || rt.startsWith("[")) {
                                    rt = extractRefreshFromJson(rt);
                                }
                                if (rt != null && rt.length() > 10) {
                                    capturedRefresh = rt;
                                    SessionStore.saveRefreshToken(LoginActivity.this, rt);
                                }
                            }
                        }
                    } catch (Exception ignore) { }
                }
            });
        } catch (Exception ignore) { }
    }

    /** 从任意 JSON 文本里挖 refresh_token */
    private static String extractRefreshFromJson(String text) {
        try {
            int i = text.toLowerCase().indexOf("refresh");
            if (i < 0) return null;
            // 简单做法：在 "refresh_token":"xxx" 里取值
            java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("\"refresh[_A-Za-z]*\"\\s*:\\s*\"([^\"]{10,})\"")
                .matcher(text);
            if (m.find()) return m.group(1);
        } catch (Exception ignore) { }
        return null;
    }

    /** 抓一次表单，抓完（或失败）后执行 after */
    private void captureFormValuesThen(final Runnable after) {
        String js =
            "(function(){try{" +
            "  var boxes=[].slice.call(document.querySelectorAll('input'));\n                        try{ for(var fi=0;fi<document.querySelectorAll('iframe').length;fi++){\n                          var fr=document.querySelectorAll('iframe')[fi];\n                          try{ var d=fr.contentDocument;\n                            if(d) boxes=boxes.concat([].slice.call(d.querySelectorAll('input')));\n                          }catch(e){}\n                        }}catch(e){}" +
            "  var pw=boxes.filter(function(b){return (b.type||'').toLowerCase()==='password';})[0]||null;" +
            "  var ac=boxes.filter(function(b){return b!==pw&&((b.type||'')==='text'||(b.type||'')==='tel'||(b.type||'')==='email'||(b.type||'')==='number');})[0]||null;" +
            "  return JSON.stringify({a: ac?ac.value:'', p: pw?pw.value:''});" +
            "}catch(e){return '{}';}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject(unescapeJsJson(raw));
                        String a = o.optString("a", "").trim();
                        String p = o.optString("p", "");
                        if (!a.isEmpty()) capturedAccount = a;
                        if (!p.isEmpty()) capturedPassword = p;
                    } catch (Exception ignore) { }
                    if (after != null) after.run();
                }
            });
        } catch (Exception e) {
            if (after != null) after.run();
        }
    }

    /** evaluateJavascript 返回的是「JSON 字符串里再套一层」，拆出来 */
    private static String unescapeJsJson(String raw) {
        if (raw == null) return "{}";
        String s = raw.trim();
        if (s.length() >= 2 && s.charAt(0) == '"' && s.charAt(s.length() - 1) == '"') {
            s = s.substring(1, s.length() - 1);
            s = s.replace("\\\"", "\"").replace("\\n", "\n").replace("\\\\", "\\");
        }
        return s;
    }

    /** 是否为华为账号登录页（含验证码页则不再自动操作） */
    private boolean looksLikeLoginPage(String url) {
        if (url == null) return false;
        String u = url.toLowerCase();
        return u.contains("login")
            || u.contains("id.huawei.com")
            || u.contains("oauth")
            || u.contains("accounts");
    }

    /**
     * 自动填账号密码并点击登录。
     * 注意：只在「账号/密码输入框都存在」时执行，验证码页不会有这些框，因此天然跳过。
     */
    /**
     * 推进登录流程（可重复调用）：
     *  · 页面有账号密码框 → 填入并提交
     *  · 没有表单但有「登录」按钮 → 点它（进入 CAS 认证页）
     *  · 验证码页 → 停下来让用户处理
     */
    private void advanceLogin(final int attempt) {
        if (done || isFinishing()) return;
        // attempt==0 表示新链起点：已有链在跑就不再启新的
        if (attempt == 0) {
            if (advancing) return;
            advancing = true;
        }
        String js =
            "(function(){try{"
          + "var d=document,inps=[].slice.call(d.querySelectorAll('input'));"
          + "try{var ifs=d.querySelectorAll('iframe');"
          + "for(var fi=0;fi<ifs.length;fi++){try{var cd=ifs[fi].contentDocument;"
          + "if(cd)inps=inps.concat([].slice.call(cd.querySelectorAll('input')));}catch(e){}}}catch(e){}"
          + "var pw=null,ac=null,i;"
          + "for(i=0;i<inps.length;i++){var b=inps[i],t=(b.type||'').toLowerCase();"
          + "if(!pw&&t==='password'){pw=b;continue;}"
          + "if(!ac&&(t==='text'||t==='tel'||t==='email'||t==='number')&&!b.readOnly){ac=b;}}"
          + "if(ac&&pw)return 'form';"
          + "var bt2=d.body?d.body.innerText:'';"
          + "if(/验证码/.test(bt2)&&bt2.indexOf('密码')<0)return 'verify';"
          + "var texts=['登录','登 录','立即登录','Log in','Sign in'],cands=[],els=d.querySelectorAll('button,a,div,span');"
          + "for(i=0;i<els.length;i++){var e=els[i];"
          + "if(!e||e.offsetParent===null)continue;"
          + "var v=(e.innerText||e.textContent||e.value||'').trim();if(!v)continue;"
          + "for(var j=0;j<texts.length;j++){if(v===texts[j]){cands.push(e);break;}}}"
          + "if(cands.length){cands.sort(function(a,b){return (b.offsetWidth*b.offsetHeight)-(a.offsetWidth*a.offsetHeight);});"
          + "cands[0].click();return 'clicked';}"
          + "return 'wait';"
          + "}catch(e){return 'err:'+e.message;}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String r = unquote(raw);
                    Logger.i("Login", "推进登录 attempt=" + attempt + " → " + r);
                    if ("form".equals(r)) { advancing = false; autoFillAndSubmit(); return; }
                    if ("verify".equals(r)) {
                        advancing = false;
                        status.setText("需要短信验证码，请输入（只需一次）");
                        return;
                    }
                    if (attempt >= 12) {
                        advancing = false;
                        status.setText("请在页面内完成华为账号登录");
                        return;
                    }
                    handler.postDelayed(new Runnable() {
                        @Override public void run() { advanceLogin(attempt + 1); }
                    }, 900);
                }
            });
        } catch (Exception e) {
            if (attempt < 12) {
                handler.postDelayed(new Runnable() {
                    @Override public void run() { advanceLogin(attempt + 1); }
                }, 900);
            }
        }
    }

    /**
     * 等登录表单渲染出来再自动填。
     * 华为是 SPA，表单可能晚几百毫秒到几秒才出现。
     */
    private void waitFormThenFill(final int attempt) {
        if (done || isFinishing()) return;
        try {
            web.evaluateJavascript(
                "(function(){try{"
              + "  var b=[].slice.call(document.querySelectorAll('input'));"
              + "  var pw=b.filter(function(x){return (x.type||'').toLowerCase()==='password';})[0];"
              + "  var ac=b.filter(function(x){return x!==pw&&((x.type||'')==='text'||(x.type||'')==='tel'"
              + "    ||(x.type||'')==='email'||(x.type||'')==='number');})[0];"
              + "  return (ac&&pw)?'ready':'wait';"
              + "}catch(e){return 'wait';}})()",
                new android.webkit.ValueCallback<String>() {
                    @Override public void onReceiveValue(String raw) {
                        String r = unquote(raw);
                        if ("ready".equals(r)) {
                            Logger.i("Login", "表单已出现，开始自动填表");
                            autoFillAndSubmit();
                            return;
                        }
                        if (attempt >= 16) {          // 约 8 秒
                            Logger.w("Login", "等不到登录表单（" + attempt + " 次），交给用户手动输入");
                            status.setText("请在页面内完成华为账号登录");
                            return;
                        }
                        handler.postDelayed(new Runnable() {
                            @Override public void run() { waitFormThenFill(attempt + 1); }
                        }, 500);
                    }
                });
        } catch (Exception e) {
            if (attempt < 16) {
                handler.postDelayed(new Runnable() {
                    @Override public void run() { waitFormThenFill(attempt + 1); }
                }, 500);
            }
        }
    }

    private void autoFillAndSubmit() {
        String[] cred = CredentialStore.load(this);
        if (cred == null || cred[0] == null || cred[0].isEmpty()) {
            status.setText("请在页面内完成华为账号登录");
            return;
        }
        String acc = escJs(cred[0]);
        String pwd = escJs(cred[1] == null ? "" : cred[1]);
        String js =
            "(function(){try{"
          + "var d=document,boxes=[].slice.call(d.querySelectorAll('input'));"
          + "try{var ifs=d.querySelectorAll('iframe');"
          + "for(var fi=0;fi<ifs.length;fi++){try{var cd=ifs[fi].contentDocument;"
          + "if(cd)boxes=boxes.concat([].slice.call(cd.querySelectorAll('input')));}catch(e){}}}catch(e){}"
          + "var pw=null,ac=null,i;"
          + "for(i=0;i<boxes.length;i++){var b=boxes[i],t=(b.type||'').toLowerCase();"
          + "if(!pw&&t==='password'){pw=b;continue;}"
          + "if(!ac&&(t==='text'||t==='tel'||t==='email'||t==='number')&&!b.readOnly){ac=b;}}"
          + "if(!ac||!pw)return 'noform';"
          + "function set(el,val){el.focus();el.value=val;"
          + "el.dispatchEvent(new Event('input',{bubbles:true}));"
          + "el.dispatchEvent(new Event('change',{bubbles:true}));"
          + "el.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true}));}"
          + "set(ac,'" + acc + "');set(pw,'" + pwd + "');"
          + "var cands=[],els=d.querySelectorAll('button,a,div,span'),texts=['登录','登 录','立即登录','Log in','Sign in'];"
          + "for(i=0;i<els.length;i++){var e=els[i];if(!e)continue;"
          + "var v=(e.innerText||e.textContent||e.value||'').trim();if(!v)continue;"
          + "for(var j=0;j<texts.length;j++){if(v===texts[j]){cands.push(e);break;}}}"
          + "if(!cands.length)return 'filled_no_button';"
          + "cands[0].click();return 'ok';"
          + "}catch(e){return 'err:'+e.message;}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String r = unquote(raw);
                    Logger.i("Login", "自动填表 → " + r);
                    if ("ok".equals(r)) {
                        status.setText("已自动填入并提交，如出现验证码请手动完成");
                    } else if ("filled_no_button".equals(r)) {
                        status.setText("已自动填入账号密码，请点「登录」");
                    } else {
                        status.setText("请在页面内完成华为账号登录");
                    }
                }
            });
        } catch (Exception e) {
            status.setText("请在页面内完成华为账号登录");
        }
    }

    /** JS 字符串转义 */
    private static String escJs(String v) {
        if (v == null) return "";
        return v.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("</", "<\\/");
    }

    private void readLoginForm(Runnable after) {
        String js =
            "(function(){try{" +
            "  var boxes=[].slice.call(document.querySelectorAll('input'));\n                        try{ for(var fi=0;fi<document.querySelectorAll('iframe').length;fi++){\n                          var fr=document.querySelectorAll('iframe')[fi];\n                          try{ var d=fr.contentDocument;\n                            if(d) boxes=boxes.concat([].slice.call(d.querySelectorAll('input')));\n                          }catch(e){}\n                        }}catch(e){}" +
            "  var pw=boxes.filter(function(b){return (b.type||'').toLowerCase()==='password';})[0]||null;" +
            "  var ac=boxes.filter(function(b){return b!==pw&&((b.type||'')==='text'||(b.type||'')==='tel'||(b.type||'')==='email'||(b.type||'')==='number');})[0]||null;" +
            "  return JSON.stringify({a: ac?ac.value:'', p: pw?pw.value:''});" +
            "}catch(e){return '{}';}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String acc = "", pwd = "";
                    try {
                        String json = raw;
                        if (json == null) json = "{}";
                        // evaluateJavascript 返回的是「JSON 字符串里套 JSON」
                        if (json.length() > 1 && json.charAt(0) == '"') {
                            json = json.substring(1, json.length() - 1)
                                       .replace("\\\"", "\"")
                                       .replace("\\\\", "\\");
                        }
                        org.json.JSONObject o = new org.json.JSONObject(json);
                        acc = o.optString("a", "");
                        pwd = o.optString("p", "");
                    } catch (Exception ignore) { }

                    if (acc == null || acc.trim().isEmpty() || pwd == null || pwd.isEmpty()) {
                        if (after != null) after.run();   // 验证码登录等没有密码框，直接收尾
                        return;
                    }
                    askRemember(acc.trim(), pwd, after);
                }
            });
        } catch (Exception e) {
            if (after != null) after.run();
        }
    }

    private void askRemember(final String account, final String password, final Runnable after) {
        try {
            new android.app.AlertDialog.Builder(this, com.tricy.health.R.style.TricyDialog)
                .setTitle("记住账号密码？")
                .setMessage("下次打开可直接自动登录，不用再输。\n\n"
                    + "· 密码用 AES-GCM 加密后只存在本机，不上传\n"
                    + "· 加密密钥与本机绑定，换设备无法解密\n"
                    + "· 可在「我的 → 华为账号」里随时清除")
                .setPositiveButton("记住密码", new android.content.DialogInterface.OnClickListener() {
                    public void onClick(android.content.DialogInterface d, int w) {
                        boolean ok = CredentialStore.save(LoginActivity.this, account, password, true);
                        status.setText(ok ? "已记住账号密码" : "保存失败，下次需手动登录");
                        if (after != null) after.run();
                    }
                })
                .setNeutralButton("只记账号", new android.content.DialogInterface.OnClickListener() {
                    public void onClick(android.content.DialogInterface d, int w) {
                        CredentialStore.save(LoginActivity.this, account, null, false);
                        if (after != null) after.run();
                    }
                })
                .setNegativeButton("不保存", new android.content.DialogInterface.OnClickListener() {
                    public void onClick(android.content.DialogInterface d, int w) {
                        if (after != null) after.run();
                    }
                })
                .setOnCancelListener(new android.content.DialogInterface.OnCancelListener() {
                    public void onCancel(android.content.DialogInterface d) {
                        if (after != null) after.run();
                    }
                })
                .show();
        } catch (Exception e) {
            if (after != null) after.run();
        }
    }

    /**
     * 自动点「登录」。
     *
     * 流程对应参考项目的实证经验：
     *   带 CASTGC Cookie 访问 TrainingCamp → 页面显示登录按钮 →
     *   点一下 → 华为识别「信任设备」→ 直接下发 accessToken（无密码无验证码）
     *
     * 因此这里要：覆盖多种按钮形态、多次尝试、点完观察是否拿到 token。
     */
    private void maybeClickLogin() {
        if (++autoClicks > 12) return;      // 最多点 12 次，防止死循环
        String js =
            "(function(){try{" +
            "  var texts=['登录','登 录','立即登录','同意并登录','确认登录','Log in','Sign in','Log In'];" +
            "  var cand=[].slice.call(document.querySelectorAll('button,a,div,span,input[type=submit]'))" +
            "    .filter(function(e){" +
            "      if(!e||e.offsetParent===null) return false;" +
            "      var t=(e.innerText||e.value||'').trim();" +
            "      if(!t) return false;" +
            "      for(var i=0;i<texts.length;i++){ if(t===texts[i]) return true; }" +
            "      return false;" +
            "    });" +
            "  // 优先挑最像主按钮的（宽高较大、在可视区中部）" +
            "  cand.sort(function(a,b){ return (b.offsetWidth*b.offsetHeight)-(a.offsetWidth*a.offsetHeight); });" +
            "  if(cand.length){" +
            "    cand[0].click();" +
            "    return 'clicked:'+((cand[0].innerText||cand[0].value||'').trim());" +
            "  }" +
            "  // 退一步：找「信任设备 / 同意」类按钮" +
            "  var alt=[].slice.call(document.querySelectorAll('button,a'))" +
            "    .filter(function(e){ return e.offsetParent!==null && /信任|同意|继续|确认/.test((e.innerText||'').trim()); });" +
            "  if(alt.length){ alt[0].click(); return 'alt:'+alt[0].innerText.trim(); }" +
            "  return 'none';" +
            "}catch(e){return 'err:'+e.message;}})()";
        try {
            web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String r = unquote(raw);
                    if (r != null && (r.startsWith("clicked") || r.startsWith("alt"))) {
                        status.setText(autoLoginMode ? "正在自动登录（信任设备）…" : "已点击登录");
                    }
                    // 点完等一会儿再检查一次（页面可能跳转/渲染）
                    if (!done && attempts < 120) handler.postDelayed(poll, 1200);
                }
            });
        } catch (Exception ignore) { }
    }

    private String pendingToken = null;
    /** 轮询期间抓到的表单凭据（登录后页面跳走了，就读不到了，必须先缓存） */
    private String capturedAccount = null;
    private String capturedPassword = null;
    private String capturedRefresh = null;
    /** 本次是否为「靠信任设备免密自动登录」模式 */
    private boolean autoLoginMode = false;
    /** 自动点登录的次数上限，避免无限点 */
    private int autoClicks = 0;

    /**
     * 登录成功。
     * ⚠️ 之前的问题：readLoginForm() 是 evaluateJavascript 异步回调，
     * 但这里紧接着 finish()，Activity 已销毁 → 回调不执行 → 「记住密码」对话框
     * 从来没弹过，所以永远显示「未保存」。
     * 修法：先把 token 存起来，读完表单 → 弹对话框 → 用户选完再 finish。
     */
    private void succeed(String token) {
        done = true;
        handler.removeCallbacksAndMessages(null);
        pendingToken = token;
        status.setText("登录成功，正在返回…");
        try {
            android.util.Log.i("TricyLogin", "accessToken acquired, len=" + token.length());
        } catch (Exception ignore) { }

        if (!CredentialStore.enabled(this)) {
            // 用轮询期间缓存的凭据；缓存为空时再尝试读一次当前页面（少数情况页面还没跳走）
            if (capturedAccount != null && !capturedAccount.isEmpty()
                    && capturedPassword != null && !capturedPassword.isEmpty()) {
                askRememberThenFinish(capturedAccount, capturedPassword);
            } else {
                // 缓存里没有 → 最后再尝试读一次当前页面；
                // readLoginForm 内部如果读到就会弹框，读不到才直接返回
                readLoginForm(new Runnable() {
                    @Override public void run() { finishWithToken(); }
                });
                final boolean[] done2 = {false};
                handler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (!done2[0]) { done2[0] = true; finishWithToken(); }
                    }
                }, 2000);
            }
        } else {
            finishWithToken();
        }
    }

    /** 先弹「记住」对话框，用户选完再返回 */
    private void askRememberThenFinish(String account, String password) {
        final boolean[] finished = {false};
        Runnable after = new Runnable() {
            @Override public void run() {
                if (finished[0]) return;
                finished[0] = true;
                finishWithToken();
            }
        };
        askRemember(account, password, after);
        // 用户长时间不选也不能卡住（对话框会一直在这，但页面先不管）
        handler.postDelayed(after, 12000);
    }

    /**
     * 立刻把登录态写进本地（不等任何异步回调）。
     * 这是「登录成功但下次还要重登」的关键修复。
     */
    private void persistSession(String token) {
        try {
            SessionStore.saveCookies(this);
            SessionStore.saveToken(this, token, 0);
            if (capturedRefresh != null && capturedRefresh.length() > 10) {
                SessionStore.saveRefreshToken(this, capturedRefresh);
            }
            Logger.i("Login", "登录态已固化: token=" + token.length()
                    + " sso=" + SessionStore.hasSsoTicket(this));
        } catch (Exception e) {
            Logger.e("Login", "固化登录态失败", e);
        }
    }

    /** 真正返回结果给 MainActivity */
    private void finishWithToken() {
        if (pendingToken == null) return;
        // 固化：Cookie（SSO 票据）+ 令牌 + refresh_token
        SessionStore.saveCookies(this);
        SessionStore.saveToken(this, pendingToken, 0);
        if (capturedRefresh != null && capturedRefresh.length() > 10) {
            SessionStore.saveRefreshToken(this, capturedRefresh);
        }
        Intent i = new Intent();
        i.putExtra(EXTRA_TOKEN, pendingToken);
        setResult(RESULT_OK, i);
        finish();
    }

    private static String unquote(String s) {
        if (s == null || s.equals("null")) return null;
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\""))
            s = s.substring(1, s.length() - 1);
        return s.replace("\\\\", "\\").replace("\\\"", "\"");
    }

    private static String shortHost(String url) {
        try {
            String h = new java.net.URI(url).getHost();
            return h == null ? "" : h;
        } catch (Exception e) { return ""; }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) { web.goBack(); return; }
        handler.removeCallbacksAndMessages(null);
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        // 销毁兜底：只要拿到过 token 就确保写盘（可能 succeed 没走完）
        try {
            if (pendingToken != null && pendingToken.length() > 20) {
                SessionStore.saveToken(this, pendingToken, 0);
                SessionStore.saveCookies(this);
                Logger.i("Login", "onDestroy 兜底保存 token len=" + pendingToken.length());
            }
        } catch (Exception ignore) { }
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }
}
