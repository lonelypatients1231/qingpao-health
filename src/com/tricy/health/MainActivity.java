package com.tricy.health;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.util.Iterator;

/**
 * App 主壳：一个 WebView 加载本地 assets/www/index.html，
 * 通过 JS 桥（TricyBridge）把原生能力暴露给页面：
 *   - bridge.getToken / setToken / clearToken：华为 accessToken（SharedPreferences 加密位存）
 *   - bridge.fetch(overview|sleep|hrv|heart|stress|zones|acts|perf|pb|weight, days)
 *   - bridge.login()：打开内置浏览器登录页，拿回 accessToken
 *   - bridge.ai(configJson, promptJson)：按页面给的 provider/key/baseUrl 调模型，返回文本
 *   - bridge.settings(...)：读写设置
 *
 * 页面是 file:// 本地资源，不对外发请求；所有外发都必须经 bridge。
 * accessToken 只用作华为 API 的 Authorization 头，绝不打印、绝不写日志。
 */
public class MainActivity extends Activity {

    private static final String TAG = "TricyMain";
    private static final String PREFS = "tricy_prefs";

    private WebView web;
    private Handler main;
    private int loginRequest = 0;

    // ---------------- 生存周期 ----------------

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        main = new Handler(Looper.getMainLooper());

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setUserAgentString(s.getUserAgentString() + " TricyHealth/1.0");

        web.setBackgroundColor(0xFF10151C);

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
                // ⚠️ 曾经把所有 http(s) 都甩给系统浏览器，
                // 结果 App 内任何跳转（含华为登录）都会被 Edge 接管，
                // 用户看到「轻跑 想要打开 Edge」——完全不是预期行为。
                //
                // 现在：华为相关域名（登录/健康云）一律留在内置 WebView 里，
                //       只对真正的第三方外链交给浏览器。
                if (url == null) return false;
                try {
                    if (isHuaweiUrl(url)) {
                        Logger.i("WebView", "内置打开（华为域名）: " + url);
                        return false;              // 交给本 WebView 继续加载
                    }
                    if (url.startsWith("http://") || url.startsWith("https://")) {
                        Logger.i("WebView", "外部浏览器: " + url);
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                        return true;
                    }
                } catch (Exception e) {
                    Logger.e("WebView", "打开链接失败", e);
                    toastSafe("打开链接失败");
                }
                return false;
            }
            @Override public void onReceivedError(WebView v, int code, String desc, String failingUrl) {
                // 资源加载失败时不要留空屏，把原因写在页面上
                android.util.Log.e("TricyWeb", "page error " + code + " " + desc + " @" + failingUrl);
                try {
                    String html = "<html><body style=\"background:#10151C;color:#FF6B8B;"
                        + "font-family:sans-serif;padding:28px;line-height:1.7\">"
                        + "<h3 style=\"color:#E6EAF0\">页面加载失败</h3>"
                        + "<p>" + String.valueOf(code) + " · " + escHtml(desc) + "</p>"
                        + "<p style=\"color:#9AA4B2;font-size:13px\">" + escHtml(String.valueOf(failingUrl)) + "</p>"
                        + "<p style=\"color:#9AA4B2;font-size:13px\">请重新安装本 App，或联系反馈</p>"
                        + "</body></html>";
                    v.loadData(html, "text/html", "UTF-8");
                } catch (Exception ignore) { }
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap favicon) { }
            @Override public void onPageFinished(WebView v, String url) { }
        });

        // 恢复上次的登录态（Cookie + 令牌），实现重启免登录
        SessionStore.restoreCookies(this);

        Logger.init(this);
        Logger.i("App", "启动 v" + Logger.BuildInfo.version(this));
        bridge = new Bridge();

        // 清理上次更新残留的安装包（装完不需要留，也避免占空间）。
        // 延后 2 秒执行，不拖慢启动。
        new android.os.Handler(getMainLooper()).postDelayed(new Runnable() {
            @Override public void run() {
                new Thread(new Runnable() {
                    @Override public void run() { Updater.cleanupOldApks(MainActivity.this); }
                }, "tricy-clean").start();
            }
        }, 2000);

        // 启动时自动续期：华为 token 约 1 小时过期。
        // 只自动尝试一次（带冷却），成功后前端自动刷新；
        // 失败不反复重试，由用户点一个「登录」按钮进入登录页。
        if (SessionStore.hasToken(this) && SessionStore.tokenMaybeExpired(this)) {
            Logger.i("App", "令牌可能过期 → 启动时自动续期");
            autoRenew("启动");
        }
        web.addJavascriptInterface(bridge, "TricyBridge");
        web.loadUrl("file:///android_asset/www/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 回到前台时通知页面：本机时间/位置可能变了，天气与 AI 数据需要刷新。
        runJs("window.__onResume && window.__onResume()");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == 1001 && data != null) {
            final String tok = data.getStringExtra(LoginActivity.EXTRA_TOKEN);
            if (tok != null && tok.length() > 20) {
                putPrefOuter("token", tok);
                putPrefOuter("token_at", String.valueOf(System.currentTimeMillis()));
                // 用户手动登录成功：重新允许之后的自动续期
                autoRenewFailed = false;
                lastAutoRenewAt = 0;
                // 回到页面重新取数
                main.postDelayed(new Runnable() {
                    public void run() {
                        runJs("window.__onLogin && window.__onLogin(true)");
                    }
                }, 400);
            }
        }
    }

    /**
     * 返回键：先交给页面处理（关详情 / 回首页），页面说「没处理」才真正退出。
     * 不然在详情页按返回会直接把 App 杀掉。
     */
    @Override
    public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        try {
            web.evaluateJavascript(
                "(function(){try{return window.__onBack&&window.__onBack()?'1':'0';}catch(e){return '0';}})()",
                new android.webkit.ValueCallback<String>() {
                    @Override public void onReceiveValue(String v) {
                        boolean handled = v != null && v.indexOf('1') >= 0;
                        if (!handled) MainActivity.super.onBackPressed();
                    }
                });
        } catch (Exception e) {
            super.onBackPressed();
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] grants) {
        super.onRequestPermissionsResult(code, perms, grants);
        if (code == REQ_STORAGE) {
            boolean granted = false;
            if (grants != null) {
                for (int g : grants) if (g == android.content.pm.PackageManager.PERMISSION_GRANTED) granted = true;
            }
            Logger.i("Update", "存储权限 " + (granted ? "已授予" : "被拒绝"));
            if (pendingUpdate != null) {
                final String[] p = pendingUpdate;
                pendingUpdate = null;
                new Thread(new Runnable() {
                    @Override public void run() {
                        doDownloadUpdate(p[0], p[1], p[2]);
                    }
                }, "tricy-update-dl").start();
            }
            return;
        }
        if (code != Bridge.REQ_LOC) return;
        boolean ok = false;
        if (grants != null) {
            for (int g : grants) if (g == android.content.pm.PackageManager.PERMISSION_GRANTED) ok = true;
        }
        if (bridge != null) bridge.onLocatePermissionResult(ok);
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }

    // ---------------- JS 桥 ----------------

    @SuppressWarnings("unused")
    private Bridge bridge;

    /** 等待存储权限后继续的下载任务：{url, name, id} */
    private String[] pendingUpdate = null;
    private static final int REQ_STORAGE = 2001;

    // 续期单例锁：避免同时开多个探测 WebView（日志里出现过 3 个并发，
    // 互相干扰、部分超时，还会让华为风控察觉异常）
    private boolean renewing = false;
    private final java.util.List<RenewCallback> renewWaiters =
            new java.util.ArrayList<RenewCallback>();
    private final android.os.Handler renewHandler =
            new android.os.Handler(android.os.Looper.getMainLooper());
    /** 隐藏探测页的 25 秒总超时；结束时要移除，否则每次续期都会在 60 秒后再报一次失败。 */
    private Runnable renewTimeout = null;
    /** 自动续期的触发冷却，防止多处同时发现 token 过期后反复开探测页。 */
    private long lastAutoRenewAt = 0;
    private static final long AUTO_RENEW_COOLDOWN_MS = 15000L;
    /** 自动续期最多推进几轮（每轮约 1.5 秒），超过就交给用户手动登录。 */
    private static final int MAX_RENEW_ROUNDS = 5;
    /** 隐藏探测页最多自动提交几次登录表单，避免用旧密码反复撞华为风控。 */
    private static final int MAX_PROBE_SUBMITS = 2;
    private int probeSubmits = 0;
    private static final long RENEW_TIMEOUT_MS = 25000L;
    /**
     * 自动续期失败后置 true：本次"掉登录"期间不再自动尝试，
     * 等用户手动进登录页成功后再清掉。避免定时刷新/多处 401 反复触发探测页。
     */
    private boolean autoRenewFailed = false;

    /**
     * 静默续期：在当前页面（已带 Cookie）里访问 TrainingCamp，
     * 华为若认可 SSO 票据会直接下发 accessToken，全程无界面、无输入。
     *
     * 之所以要在 WebView 里做：accessToken 由 JS 写在 sessionStorage，
     * 原生层拿不到，只能让页面自己跑一遍。
     */
    /**
     * 续期 access_token。
     *
     * 背景：华为的 Cookie 大约每小时过期一次，光靠固化 Cookie 撑不住。
     * 真正长效的是 OAuth 的 refresh_token（有效期按天/月计）。
     *
     * 策略：
     *  1) 有 refresh_token → 走 OAuth 换新 access_token（最可靠）
     *  2) 没 refresh_token → 用 WebView 里残留的 Cookie 让页面自己换（兜底）
     */
    /**
     * 续期 access_token（异步）。
     *
     * 策略：
     *  1) 有 refresh_token → OAuth 换新（最可靠，但网页端往往没有）
     *  2) 没 refresh_token → 用 Cookie 让隐藏 WebView 静默换（主要路径）
     */
    private void renewTokenAsync(final RenewCallback cb) {
        // 统一保证主线程：调用方可能来自 JS Bridge 的后台线程，
        // 在那里创建 WebView 会抛 "Calling methods on another thread than the UI thread"。
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            runOnUiThread(new Runnable() {
                @Override public void run() { renewTokenAsync(cb); }
            });
            return;
        }
        // ① refresh_token
        // 已有续期在跑 → 挂到等待队列，复用同一次结果
        if (renewing) {
            Logger.i("Renew", "已有续期在进行，加入等待队列");
            renewWaiters.add(cb);
            return;
        }
        renewing = true;
        probeSubmits = 0;
        // 关键：发起这次续期的回调也要加入等待队列。
        // 之前只有「续期进行中再来的调用方」会被加入队列，发起者自己的回调在
        // finishRenew 时被丢掉 —— 于是探测页明明拿到了 token，却没人保存，
        // 日志里表现为「续期结束 result=成功 等待者=0」，随后又发起一次续期。
        if (cb != null) renewWaiters.add(cb);
        final String rt = SessionStore.refreshToken(this);
        Logger.i("Renew", "续期开始，refresh_token=" + (rt != null && rt.length() > 10 ? "有" : "无"));
        if (rt != null && rt.length() > 10) {
            new Thread(new Runnable() {
                @Override public void run() {
                    String t = null;
                    try { t = Api.refreshAccessToken(rt); } catch (Exception ignore) { }
                    final String tok = (t != null && t.length() > 20) ? t : null;
                    if (tok != null) {
                        Logger.i("Renew", "refresh_token 续期成功");
                    } else {
                        Logger.w("Renew", "refresh_token 续期失败，转 Cookie 方案");
                    }
                    final String ft = tok;
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (ft != null) { finishRenew(ft); }
                            else { silentRenewAsync(cb); }
                        }
                    });
                }
            }).start();
        } else {
            // ② Cookie
            silentRenewAsync(wrapFinish());
        }
    }

    /** 包装回调：统一走 finishRenew 释放锁并通知所有等待者 */
    private RenewCallback wrapFinish() {
        return new RenewCallback() {
            @Override public void done(String t) { finishRenew(t); }
        };
    }

    /**
     * 续期结束：释放锁，通知所有等待者。
     * 幂等：超时和异常可能同时触发，重复调用不能重复回调或二次释放。
     */
    private void finishRenew(String token) {
        if (!renewing) {
            Logger.i("Renew", "重复的 finishRenew 已忽略");
            return;
        }
        renewing = false;
        if (renewTimeout != null) {
            renewHandler.removeCallbacks(renewTimeout);
            renewTimeout = null;
        }
        final String t = token;
        final java.util.List<RenewCallback> list =
                new java.util.ArrayList<RenewCallback>(renewWaiters);
        renewWaiters.clear();
        Logger.i("Renew", "续期结束 result=" + (t != null && t.length() > 20 ? "成功" : "失败")
                + " 等待者=" + list.size());
        renewHandler.post(new Runnable() {
            @Override public void run() {
                for (RenewCallback c : list) {
                    try { c.done(t); } catch (Exception ignore) { }
                }
            }
        });
    }

    /**
     * 自动续期（启动或取数 401 时触发）。
     * 同一时刻只跑一个隐藏 WebView；短时间内重复触发直接忽略。
     * 成功 → 保存新 token 并通知前端刷新；失败 → 通知前端，让用户点「登录」。
     */
    private void autoRenew(final String reason) {
        // 统一在主线程访问 renewing / lastAutoRenewAt
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            runOnUiThread(new Runnable() {
                @Override public void run() { autoRenew(reason); }
            });
            return;
        }
        if (renewing) {
            Logger.i("Renew", "自动续期已在进行，忽略重复触发（" + reason + "）");
            return;
        }
        long now = System.currentTimeMillis();
        if (autoRenewFailed) {
            Logger.i("Renew", "自动续期已失败过，等用户手动登录（" + reason + "）");
            return;
        }
        if (now - lastAutoRenewAt < AUTO_RENEW_COOLDOWN_MS) {
            Logger.i("Renew", "自动续期冷却中，忽略重复触发（" + reason + "）");
            return;
        }
        lastAutoRenewAt = now;
        Logger.i("Renew", "自动续期开始（" + reason + "）");
        renewTokenAsync(new RenewCallback() {
            @Override public void done(String t) {
                if (t != null && t.length() > 20) {
                    SessionStore.saveToken(MainActivity.this, t, 0);
                    SessionStore.saveCookies(MainActivity.this);
                    autoRenewFailed = false;
                    Logger.i("Renew", "自动续期成功");
                    runJs("window.__onRenewed && window.__onRenewed()");
                } else {
                    autoRenewFailed = true;
                    Logger.w("Renew", "自动续期失败，等用户手动登录");
                    runJs("window.__onRenewFailed && window.__onRenewFailed()");
                }
            }
        });
    }

    /** 实际下载 + 安装（在后台线程执行） */
    private void doDownloadUpdate(String url, String name, String id) {
        JSONObject r = new JSONObject();
        try {
            String path = Updater.download(this, url,
                    (name == null || name.isEmpty()) ? "Qingpao-Health-update.apk" : name);
            if (path != null) {
                r.put("ok", true);
                r.put("path", path);
                Logger.i("Update", "下载完成: " + path);
                final String p2 = path;
                runOnUiThread(new Runnable() {
                    @Override public void run() { Updater.install(MainActivity.this, new java.io.File(p2)); }
                });
            } else {
                r.put("ok", false);
                r.put("error", "下载失败");
            }
        } catch (Exception e) {
            Logger.e("Update", "下载失败", e);
            try { r.put("ok", false); r.put("error", msg(e)); } catch (Exception ignore) { }
        }
        deliver(id, r.toString());
    }

    /** 是否华为相关域名（这些必须在 App 内置 WebView 里打开） */
    private static boolean isHuaweiUrl(String url) {
        if (url == null) return false;
        String u = url.toLowerCase();
        return u.contains("huawei.com") || u.contains("dbankcloud")
            || u.contains("hicloud.com") || u.contains("honor.com")
            || u.startsWith("file://");
    }

    /**
     * 静默续期（异步）。
     *
     * ⚠️ 旧实现有死锁风险：在 runOnUiThread 里 loadUrl，然后 CountDownLatch.await
     *    阻塞主线程 —— 主线程被阻塞，WebView 就没机会执行 JS，回调永远不来。
     *
     * 现在：注入 Cookie → 用隐藏的小 WebView 打开 TrainingCamp →
     *      onPageFinished 后读 sessionStorage.accessToken，全程不阻塞主线程。
     *
     * @param cb 回调（在主线程执行），失败给 null
     */
    private void silentRenewAsync(final RenewCallback cb) {
        try {
            // 先注入已保存的 Cookie（CASTGC 等）
            SessionStore.restoreCookies(this);

            final android.webkit.WebView probe = new android.webkit.WebView(this);
            probe.getSettings().setJavaScriptEnabled(true);
            probe.getSettings().setDomStorageEnabled(true);       // sessionStorage 必须开
            android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
            cm.setAcceptCookie(true);
            try { cm.setAcceptThirdPartyCookies(probe, true); } catch (Exception ignore) { }

            // ⚠️ 必须 attach 到窗口，否则 evaluateJavascript 的回调永远不返回。
            // 之前只 new 出来没 addView：loadUrl 能跑（有 onPageFinished 日志），
            // 但 JS 引擎不完整初始化 → 诊断/取 token 的回调一次都没回 → 必然超时。
            // 用 1x1 透明视图挂上去，用户完全看不见。
            attachProbe(probe);

            final boolean[] finished = {false};
            final boolean[] pageFinishedOnce = {false};
            final Runnable finishOnce = new Runnable() {
                @Override public void run() {
                    if (finished[0]) return;
                    finished[0] = true;
                }
            };

            probe.setWebViewClient(new android.webkit.WebViewClient() {
                @Override public void onPageFinished(android.webkit.WebView v, final String url) {
                    Logger.i("Renew", "探测页加载完成: " + url);
                    // SPA 会触发多次 onPageFinished（#/ 路由切换），只处理一次
                    if (pageFinishedOnce[0]) return;
                    pageFinishedOnce[0] = true;
                    // 页面渲染完再读 token（有时需要等 OAuth 回调）
                    v.postDelayed(new Runnable() {
                        @Override public void run() {
                            probe.evaluateJavascript(
                                "(function(){try{"
                              + "  var t=sessionStorage.getItem('accessToken');"
                              + "  var ss=[];try{for(var i=0;i<sessionStorage.length;i++)ss.push(sessionStorage.key(i));}catch(e){}"
                              + "  var ck=document.cookie||'';"
                              + "  var btn=[].slice.call(document.querySelectorAll('button,a')).filter(function(e){"
                              + "    return e.offsetParent!==null&&/登录|登 录|login/i.test((e.innerText||'').trim());}).length;"
                              + "  return JSON.stringify({tokLen:(t&&t.trim())?t.trim().length:-1,"
                              + "    ckLen:ck.length, ss:ss.slice(0,6), btn:btn, title:document.title});"
                              + "}catch(e){return JSON.stringify({err:String(e)});}})()",
                                new android.webkit.ValueCallback<String>() {
                                    @Override public void onReceiveValue(String raw) {
                                        Logger.i("Renew", "诊断 " + raw);
                                    }
                                });
                            probe.evaluateJavascript(
                                "(function(){try{var t=sessionStorage.getItem('accessToken');"
                              + "return t&&t.trim()?t.trim():'';}catch(e){return '';}})()",
                                new android.webkit.ValueCallback<String>() {
                                    @Override public void onReceiveValue(String raw) {
                                        String tok = unquote(raw);
                                        if (tok != null && tok.length() > 20) {
                                            Logger.i("Renew", "静默续期成功 len=" + tok.length());
                                            cleanup(probe);
                                            finishRenew(tok);
                                        } else {
                                            // ⚠️ 关键：页面没有 token，不代表登录态无效。
                                            // 实测：TrainingCamp 打开后只是「首页 + 一个登录按钮」，
                                            // 必须点一下「登录」才会走 CAS 流程、下发 accessToken。
                                            // （设备已被信任时，点了也是直接放行，不用输密码验证码。）
                                            // 之前这里直接判失败，所以续期从来没成功过。
                                            Logger.i("Renew", "页面无 token → 尝试点击登录按钮");
                                            clickLoginInProbe(probe, cb, 0);
                                        }
                                    }
                                });
                        }
                    }, 1500);
                }
                @Override public void onReceivedError(android.webkit.WebView v, int code,
                                                     String desc, String url) {
                    Logger.w("Renew", "探测页加载失败 " + code + " " + desc);
                }
            });

            Logger.i("Renew", "开始静默续期，打开 TrainingCamp");
            probe.loadUrl("https://health.cloud.huawei.com/TrainingCamp");

            // 总超时：25 秒没结果就放弃。
            // 之前挂的是「不可取消的 60 秒定时器」，即使续期已经成功结束，
            // 60 秒后仍会再打一次超时日志并销毁探测页，看起来像又在反复重试。
            renewTimeout = new Runnable() {
                @Override public void run() {
                    renewTimeout = null;
                    if (finished[0]) return;
                    finished[0] = true;
                    Logger.w("Renew", "静默续期超时（" + (RENEW_TIMEOUT_MS / 1000) + "s 内没拿到 token）");
                    Logger.w("Renew", "提示：可能探测页未被华为认可，或 JS 回调未返回");
                    cleanup(probe);
                    finishRenew(null);
                }
            };
            renewHandler.postDelayed(renewTimeout, RENEW_TIMEOUT_MS);
        } catch (Exception e) {
            Logger.e("Renew", "静默续期异常", e);
            finishRenew(null);
        }
    }

    /**
     * 把探测 WebView 挂到窗口上（1x1 透明）。
     * 不挂窗口的话，evaluateJavascript 回调不会返回。
     */
    private void attachProbe(android.webkit.WebView probe) {
        try {
            final android.view.ViewGroup decor =
                    (android.view.ViewGroup) getWindow().getDecorView();
            probe.setAlpha(0f);                      // 完全透明
            probe.setClickable(false);
            probe.setFocusable(false);
            probe.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            decor.addView(probe,
                    new android.view.ViewGroup.LayoutParams(1, 1));
            Logger.i("Renew", "探测 WebView 已挂到窗口（1x1 透明）");
        } catch (Exception e) {
            Logger.w("Renew", "挂载探测页失败: " + e.getMessage());
        }
    }

    /**
     * 在探测页里点「登录」，触发 CAS 静默授权。
     *
     * 为什么必须点：TrainingCamp 首页本身不带 token，
     * 必须点登录 → 跳 id1.cloud.huawei.com 做 CAS 认证 →
     * 设备已信任则直接放行 → 回跳后 sessionStorage 才有 accessToken。
     *
     * 点完轮询等待 token（最多 ~10 秒）。
     */
    /**
     * 在探测页里推进登录流程。
     *
     * 关键：分三种页面状态处理，不能一律「找登录按钮点」——
     *  ① TrainingCamp 首页    → 点「登录」按钮
     *  ② CAS 账号密码表单     → 自动填入已保存的账号密码并提交
     *  ③ 验证码 / 二次验证     → 无法自动化，如实报告需要人工
     *
     * 之前只处理了 ①，遇到 ② 就空点 8 轮（日志里 round=2..8 全是 clicked 但没用）。
     */
    private void clickLoginInProbe(final android.webkit.WebView probe,
                                   final RenewCallback cb, final int round) {
        if (round > MAX_RENEW_ROUNDS) {
            Logger.w("Renew", "登录流程推进失败，放弃（round=" + round + "）");
            cleanup(probe);
            finishRenew(null);
            return;
        }
        // ① 先查 token（可能已经拿到）
        probe.evaluateJavascript(
            "(function(){try{var t=sessionStorage.getItem('accessToken');"
          + "return t&&t.trim()?t.trim():'';}catch(e){return '';}})()",
            new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String tok = unquote(raw);
                    if (tok != null && tok.length() > 20) {
                        Logger.i("Renew", "拿到 token len=" + tok.length());
                        cleanup(probe);
                        finishRenew(tok);
                        return;
                    }
                    // ② 识别页面类型并推进
                    stepProbe(probe, cb, round);
                }
            });
    }

    /** 判断当前页面处于哪一步，并做对应操作 */
    private void stepProbe(final android.webkit.WebView probe,
                           final RenewCallback cb, final int round) {
        // 用单行 JS（避免长字符串拼接漏掉逗号/括号导致整个 IIFE 语法错误，
        // 那样 evaluateJavascript 会返回 null —— 5.7.0 的 "探测 round=N → null" 就是这个原因）
        String js =
            "(function(){try{"
          + "var d=document,inps=[].slice.call(d.querySelectorAll('input'));"
          + "try{for(var fi=0;fi<d.querySelectorAll('iframe').length;fi++){"
          + "try{var fr=d.querySelectorAll('iframe')[fi],cd=fr.contentDocument;"
          + "if(cd)inps=inps.concat([].slice.call(cd.querySelectorAll('input')));}catch(e){}}}catch(e){}"
          + "var pw=null,ac=null,i;"
          + "for(i=0;i<inps.length;i++){var b=inps[i],t=(b.type||'').toLowerCase();"
          + "if(!pw&&t==='password'){pw=b;continue;}"
          + "if(!ac&&(t==='text'||t==='tel'||t==='email'||t==='number')&&!b.readOnly){ac=b;}}"
          + "if(pw&&ac)return 'form';"
          + "var bt=d.body?d.body.innerText:'';"
          + "if(/验证码/.test(bt)&&bt.indexOf('密码')<0)return 'verify';"
          + "var texts=['登录','登 录','立即登录','Log in','Sign in'],cands=[],els=d.querySelectorAll('button,a,div,span');"
          + "for(i=0;i<els.length;i++){var e=els[i];"
          + "if(!e)continue;"
          + "var v=(e.innerText||e.textContent||e.value||'').trim();if(!v)continue;"
          + "for(var j=0;j<texts.length;j++){if(v===texts[j]){cands.push(e);break;}}}"
          + "if(cands.length){cands.sort(function(a,b){return (b.offsetWidth*b.offsetHeight)-(a.offsetWidth*a.offsetHeight);});"
          + "cands[0].click();return 'clicked';}"
          + "return 'wait:'+inps.length+'inp/'+d.querySelectorAll('iframe').length+'ifr';"
          + "}catch(e){return 'err:'+e.message;}})()";
        try {
            probe.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    String r = unquote(raw);
                    Logger.i("Renew", "探测 round=" + round + " → " + r);
                    if ("form".equals(r)) {
                        fillProbeForm(probe, cb, round);
                    } else if ("verify".equals(r)) {
                        Logger.w("Renew", "需要短信验证码，无法自动化");
                        cleanup(probe);
                        finishRenew(null);
                    } else {
                        retryProbe(probe, cb, round);
                    }
                }
            });
        } catch (Exception e) {
            cleanup(probe);
            finishRenew(null);
        }
    }

    /** 在探测页的账号密码表单里填入已保存凭据并提交 */
    private void fillProbeForm(final android.webkit.WebView probe,
                               final RenewCallback cb, final int round) {
        // 华为风控对「同一会话反复提交同一份旧密码」很敏感。
        // 日志里出现 round=2..12 连续 submitted，实际每次都没有换到 token。
        // 只允许提交 2 次，之后交给用户手动登录。
        if (++probeSubmits > MAX_PROBE_SUBMITS) {
            Logger.w("Renew", "自动填表已提交 " + MAX_PROBE_SUBMITS
                    + " 次仍失败，停止重试，交给用户手动登录");
            cleanup(probe);
            finishRenew(null);
            return;
        }
        final String[] cred = CredentialStore.load(this);
        if (cred == null || cred[0] == null || cred[0].isEmpty()
                || cred[1] == null || cred[1].isEmpty()) {
            Logger.w("Renew", "遇到登录表单，但没有已保存的账号密码");
            cleanup(probe);
            finishRenew(null);
            return;
        }
        String acc = esc(cred[0]);
        String pwd = esc(cred[1]);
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
          + "if(!pw||!ac)return 'noform';"
          + "function set(el,val){"
          + "el.focus();"
          // 用原生 setter 绕过 React/Vue 的 value 拦截（华为前端是框架渲染，
          // 直接 el.value= 不会触发框架的 onChange，导致「填了但没反应」）
          + "try{var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;"
          + "var dsc=Object.getOwnPropertyDescriptor(proto,'value');"
          + "if(dsc&&dsc.set)dsc.set.call(el,val);else el.value=val;}catch(e){el.value=val;}"
          + "el.dispatchEvent(new Event('input',{bubbles:true}));"
          + "el.dispatchEvent(new Event('change',{bubbles:true}));"
          + "el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true}));"
          + "el.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true}));"
          + "el.dispatchEvent(new Event('blur',{bubbles:true}));}"
          + "set(ac,'" + acc + "');set(pw,'" + pwd + "');"
          // 提交策略：多路并发，哪条能过就用哪条
          + "var done=false;"
          // ① 找登录按钮点
          + "var btns=[],els=d.querySelectorAll('button,a,div,span,input[type=submit]'),"
          + "texts=['登录','登 录','立即登录','确定','Log in','Sign in','Log In'];"
          + "for(i=0;i<els.length;i++){var e=els[i];if(!e)continue;"
          + "var v=(e.innerText||e.textContent||e.value||'').trim();if(!v)continue;"
          + "for(var j=0;j<texts.length;j++){if(v===texts[j]){btns.push(e);break;}}}"
          + "if(btns.length){try{btns[0].click();done=true;}catch(e){}}"
          // ② 直接 submit 表单（覆盖框架忽略 click 的情况）
          + "if(!done){var f=ac.form||pw.form;"
          + "if(f){try{"
          + "(f.requestSubmit?f.requestSubmit():f.submit());done=true;"
          + "}catch(e){try{f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));done=true;}catch(e2){}}}}"
          // ③ 兜底：对密码框发 Enter
          + "if(!done){try{"
          + "pw.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',keyCode:13,which:13}));"
          + "pw.dispatchEvent(new KeyboardEvent('keypress',{bubbles:true,key:'Enter',keyCode:13,which:13}));"
          + "pw.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'Enter',keyCode:13,which:13}));"
          + "done=true;}catch(e){}}"
          + "return done?'submitted':'filled_no_action';"
          + "}catch(e){return 'err:'+e.message;}})()";
        try {
            probe.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String raw) {
                    Logger.i("Renew", "自动填表 round=" + round + " → " + unquote(raw));
                    retryProbe(probe, cb, round);
                }
            });
        } catch (Exception e) {
            cleanup(probe);
            finishRenew(null);
        }
    }

    /** JS 字符串字面量转义（防注入、防引号破坏语法） */
    private static String esc(String v) {
        if (v == null) return "";
        return v.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("</", "<\\/");
    }

    /** 等一会儿再进入下一轮 */
    private void retryProbe(final android.webkit.WebView probe,
                            final RenewCallback cb, final int round) {
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(
            new Runnable() {
                @Override public void run() {
                    clickLoginInProbe(probe, cb, round + 1);
                }
            }, 1500);
    }

    private static void cleanup(android.webkit.WebView v) {
        try {
            if (v == null) return;
            v.stopLoading();
            android.view.ViewParent p = v.getParent();
            if (p instanceof android.view.ViewGroup) {
                ((android.view.ViewGroup) p).removeView(v);
            }
            v.loadUrl("about:blank");
            v.destroy();
        } catch (Exception ignore) { }
    }

    /** 续期回调 */
    /** evaluateJavascript 返回的是 JSON 字符串（带引号），拆掉外层 */
    private static String unquote(String raw) {
        if (raw == null) return null;
        String v = raw.trim();
        if (v.length() >= 2 && v.charAt(0) == '"' && v.charAt(v.length() - 1) == '"') {
            v = v.substring(1, v.length() - 1);
            v = v.replace("\\\"", "\"").replace("\\n", "\n").replace("\\\\", "\\");
        }
        if (v.equals("null")) return null;
        return v;
    }

    interface RenewCallback { void done(String token); }


    /**
     * 静默续期：在当前页面（已带 Cookie）里访问 TrainingCamp，
     * 华为若认可 SSO 票据会直接下发 accessToken，全程无界面、无输入。
     *
     * 之所以要在 WebView 里做：accessToken 由 JS 写在 sessionStorage，
     * 原生层拿不到，只能让页面自己跑一遍。
     */
    /**
     * 续期 access_token。
     *
     * 背景：华为的 Cookie 大约每小时过期一次，光靠固化 Cookie 撑不住。
     * 真正长效的是 OAuth 的 refresh_token（有效期按天/月计）。
     *
     * 策略：
     *  1) 有 refresh_token → 走 OAuth 换新 access_token（最可靠）
     *  2) 没 refresh_token → 用 WebView 里残留的 Cookie 让页面自己换（兜底）
     */
    /**
     * 续期 access_token（异步）。
     *
     * 策略：
     *  1) 有 refresh_token → OAuth 换新
     *  2) 没 refresh_token → 用 Cookie 让隐藏 WebView 静默换（主要路径）
     */


    public class Bridge {

        @JavascriptInterface public String platform() { return "android"; }
        @JavascriptInterface public int apiLevel() { return android.os.Build.VERSION.SDK_INT; }

        @JavascriptInterface public String getToken() { return getPref("token", ""); }
        @JavascriptInterface public long getTokenAt() {
            try { return Long.parseLong(getPref("token_at", "0")); } catch (Exception e) { return 0; }
        }

        @JavascriptInterface public void setToken(String t) {
            if (t != null && t.length() > 20) {
                putPref("token", t);
                SessionStore.saveToken(MainActivity.this, t, 0);
                SessionStore.saveCookies(MainActivity.this);
                putPref("token_at", String.valueOf(System.currentTimeMillis()));
            }
        }

        @JavascriptInterface public void clearToken() {
            putPref("token", "");
            putPref("token_at", "0");
        }

        /** 当前版本号（给页面显示/比对用） */
        @JavascriptInterface public String appVersion() {
            return Logger.BuildInfo.version(MainActivity.this);
        }

        /**
         * 检查 GitHub 更新。
         * 直接请求 Releases API，比较 tag 里的版本号。
         * 网络操作放后台线程，结果回主线程 deliver。
         */
        @JavascriptInterface public void checkUpdate(final String id) {
            new Thread(new Runnable() {
                @Override public void run() {
                    JSONObject r = new JSONObject();
                    try {
                        String cur = Logger.BuildInfo.version(MainActivity.this);
                        r.put("current", cur);

                        java.net.HttpURLConnection c = (java.net.HttpURLConnection)
                            new java.net.URL("https://api.github.com/repos/"
                                + Updater.REPO + "/releases/latest").openConnection();
                        c.setConnectTimeout(12000);
                        c.setReadTimeout(15000);
                        c.setRequestProperty("Accept", "application/vnd.github+json");
                        c.setRequestProperty("User-Agent", "Qingpao-Health/" + cur);

                        int code = c.getResponseCode();
                        Logger.i("Update", "检查更新 HTTP " + code);
                        if (code != 200) {
                            r.put("ok", false);
                            r.put("error", "网络返回 " + code);
                            deliver(id, r.toString());
                            return;
                        }
                        java.io.InputStream in = c.getInputStream();
                        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                        in.close();

                        JSONObject o = new JSONObject(bo.toString("UTF-8"));
                        String tag = o.optString("tag_name", "");
                        String remote = tag.replaceAll("^[vV]", "").trim();
                        String notes = o.optString("body", "");
                        String page = o.optString("html_url", "");

                        r.put("ok", true);
                        r.put("latest", remote);
                        r.put("tag", tag);
                        r.put("notes", notes.length() > 2000 ? notes.substring(0, 2000) : notes);
                        r.put("page", page);

                        // 找 APK 附件
                        String apkUrl = null, apkName = null;
                        JSONArray assets = o.optJSONArray("assets");
                        if (assets != null) {
                            for (int i = 0; i < assets.length(); i++) {
                                JSONObject a = assets.optJSONObject(i);
                                if (a == null) continue;
                                String nm = a.optString("name", "");
                                if (nm.endsWith(".apk")) {
                                    apkUrl = a.optString("browser_download_url", null);
                                    apkName = nm;
                                    break;
                                }
                            }
                        }
                        r.put("apkUrl", apkUrl == null ? "" : apkUrl);
                        r.put("apkName", apkName == null ? "" : apkName);
                        r.put("hasUpdate", Updater.isNewer(remote, cur));
                        Logger.i("Update", "当前=" + cur + " 远端=" + remote
                                + " 有更新=" + Updater.isNewer(remote, cur));
                    } catch (Exception e) {
                        Logger.e("Update", "检查更新失败", e);
                        try { r.put("ok", false); r.put("error", msg(e)); } catch (Exception ignore) { }
                    }
                    deliver(id, r.toString());
                }
            }, "tricy-update").start();
        }

        /** 下载并安装更新 APK（先确保有写 Download 的权限） */
        @JavascriptInterface public void downloadUpdate(final String url, final String name, final String id) {
            // 安装包存 app 私有外部目录，不需要存储权限，直接下载。
            startDownloadThread(url, name, id);
        }

        private boolean hasStoragePerm() {
            try {
                return checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        == android.content.pm.PackageManager.PERMISSION_GRANTED;
            } catch (Exception e) { return false; }
        }

        private void startDownloadThread(final String url, final String name, final String id) {
            new Thread(new Runnable() {
                @Override public void run() { doDownloadUpdate(url, name, id); }
            }, "tricy-update-dl").start();
        }

        /**
         * 后台自动登录（不打开任何界面）。
         * 用户点「点击登录」时先走这里：现有 token 仍有效就直接复用；
         * 否则静默续期（refresh_token / Cookie + 隐藏探测页，带已保存账号密码）。
         * 成功回 {ok:true}（reused=true 表示原 token 仍可用）；
         * 失败回 {ok:false, needManual:true}，由前端提示并让用户选择打开登录页。
         * 真正打开登录页仍由 login() 负责。
         */
        @JavascriptInterface public void backgroundLogin(final String id) {
            Logger.i("Login", "后台登录开始");
            new Thread(new Runnable() {
                @Override public void run() {
                    String cur = SessionStore.token(MainActivity.this);
                    boolean usable = false;
                    if (cur != null && cur.length() > 20) {
                        try {
                            // 与旧版一致：用取数验证 token 是否真的失效。
                            // overview 只有遇到 401 才抛 AUTH_EXPIRED；
                            // 其它单项失败（网络/结构变化）不会误判成“登录失效”。
                            Api.overview(cur, getPref("tz", "+0800"), 1);
                            usable = true;
                        } catch (Exception ignore) { }
                    }
                    Logger.i("Login", "现有 token 有效性=" + usable);
                    final boolean reuse = usable;
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (reuse) {
                                autoRenewFailed = false;
                                lastAutoRenewAt = 0;
                                JSONObject ok = new JSONObject();
                                try {
                                    ok.put("ok", true);
                                    ok.put("reused", true);
                                } catch (Exception ignore) { }
                                Logger.i("Login", "token 仍有效，直接复用，不跑浏览器");
                                deliver(id, ok.toString());
                                return;
                            }
                            // 真正失效才走静默续期（refresh_token → Cookie/隐藏探测页）
                            renewTokenAsync(new RenewCallback() {
                                @Override public void done(String t) {
                                    JSONObject r = new JSONObject();
                                    boolean got = t != null && t.length() > 20;
                                    try {
                                        if (got) {
                                            putPrefOuter("token", t);
                                            SessionStore.saveToken(MainActivity.this, t, 0);
                                            SessionStore.saveCookies(MainActivity.this);
                                            autoRenewFailed = false;
                                            lastAutoRenewAt = 0;
                                            r.put("ok", true);
                                            Logger.i("Login", "后台登录成功");
                                        } else {
                                            autoRenewFailed = true;
                                            r.put("ok", false);
                                            r.put("needManual", true);
                                            r.put("error", "需要人工验证（验证码或密码）");
                                            Logger.w("Login", "后台登录失败，需要人工");
                                        }
                                    } catch (Exception ignore) { }
                                    deliver(id, r.toString());
                                }
                            });
                        }
                    });
                }
            }, "tricy-login-check").start();
        }

        @JavascriptInterface public void login() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        startActivityForResult(new Intent(MainActivity.this, LoginActivity.class), 1001);
                    } catch (Exception e) {
                        toast("打开登录页失败：" + msg(e));
                    }
                }
            });
        }

        /** 预置 Cookie 值（用户从浏览器导出粘贴），存本地给 WebView 复用。 */
        @JavascriptInterface public void setCookies(String json) {
            try {
                putPref("cookies", json == null ? "" : json);
            } catch (Exception ignore) { }
        }

        @JavascriptInterface public String getCookies() { return getPref("cookies", ""); }

        @JavascriptInterface public void toast(String t) { toastSafe(t); }

        // ---- 异步版：后台线程取数/调模型，结果回 window.__bridgeResult(id, json) ----
        // 页面用它避免长请求阻塞 JS 主线程（最坏要等 90 秒）。

        @JavascriptInterface
        public void fetchAsync(final String kind, final int days, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String r = fetch(kind, days);
                    deliver(id, r);
                }
            }, "tricy-fetch").start();
        }

        /** 待响应的定位请求 id（权限弹窗是异步的） */
        private String pendingLocateId = null;
        private boolean pendingLocateForce = false;
        private static final int REQ_LOC = 1001;
        /** 单次提问在原生侧的总等待预算（含参数降级/重试）；前端超时应大于它。 */
        private static final long AI_TOTAL_BUDGET_MS = 110000L;

        private boolean hasLocPerm() {
            if (android.os.Build.VERSION.SDK_INT < 23) return true;
            return checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        }

        /**
         * 自动定位（异步）。返回 {"ok":true,"lat":..,"lon":..,"acc":..}
         * 没权限会先弹系统授权框，授权后再取；用户拒绝则返回错误。
         */
        @JavascriptInterface
        public void locateAsync(final String id) {
            locate(id, false);
        }

        /**
         * 强制刷新定位：忽略 30 分钟内的缓存，重新向系统要一次位置。
         * 用户说「定位不会自动刷新」就是旧实现一直复用最近的旧位置。
         */
        @JavascriptInterface
        public void locateFreshAsync(final String id) {
            locate(id, true);
        }

        private void locate(final String id, final boolean force) {
            if (!hasLocPerm()) {
                pendingLocateId = id;
                pendingLocateForce = force;
                runOnUiThread(new Runnable() {
                    public void run() {
                        if (android.os.Build.VERSION.SDK_INT >= 23) {
                            requestPermissions(new String[]{
                                android.Manifest.permission.ACCESS_COARSE_LOCATION,
                                android.Manifest.permission.ACCESS_FINE_LOCATION
                            }, REQ_LOC);
                        } else {
                            pendingLocateId = null;
                            deliver(id, fail("系统版本过低，无法定位", false));
                        }
                    }
                });
                return;
            }
            doLocate(id, force);
        }

        private void doLocate(final String id, final boolean force) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        JSONObject r = getLocationBlocking(force);
                        out = r.toString();
                    } catch (Exception e) {
                        out = fail("定位失败：" + msg(e), false);
                    }
                    deliver(id, out);
                }
            }, "tricy-locate").start();
        }

        /** 权限结果处理（由 Activity 转调） */
        public void onLocatePermissionResult(boolean granted) {
            String pid = pendingLocateId;
            boolean pf = pendingLocateForce;
            pendingLocateId = null;
            pendingLocateForce = false;
            if (pid == null) return;
            if (granted) doLocate(pid, pf);
            else deliver(pid, fail("没有定位权限，无法自动获取天气（可在设置里手动选城市）", false));
        }

        /** 取当前位置：force=false 时先看 30 分钟内的已知位置；force=true 直接请求系统刷新 */
        private JSONObject getLocationBlocking(boolean force) throws Exception {
            android.location.LocationManager lm =
                (android.location.LocationManager) getSystemService(android.content.Context.LOCATION_SERVICE);
            if (lm == null) throw new Exception("定位服务不可用");

            android.location.Location best = null;
            String[] provs = {android.location.LocationManager.NETWORK_PROVIDER,
                              android.location.LocationManager.GPS_PROVIDER};
            for (String p : provs) {
                try {
                    if (!lm.isProviderEnabled(p)) continue;
                    android.location.Location l = lm.getLastKnownLocation(p);
                    if (l == null) continue;
                    if (best == null || l.getTime() > best.getTime()) best = l;
                } catch (Exception ignore) { }
            }
            // 30 分钟内的已知位置直接用（强制刷新时跳过）
            if (!force && best != null && (System.currentTimeMillis() - best.getTime()) < 30 * 60 * 1000L) {
                return locJson(best);
            }

            // 否则单次请求（优先网络定位，快）
            for (String p : provs) {
                try {
                    if (!lm.isProviderEnabled(p)) continue;
                    final java.util.concurrent.CountDownLatch latch =
                        new java.util.concurrent.CountDownLatch(1);
                    final android.location.Location[] holder = new android.location.Location[1];
                    android.location.LocationListener lis = new android.location.LocationListener() {
                        public void onLocationChanged(android.location.Location l) {
                            if (holder[0] == null) holder[0] = l;
                            latch.countDown();
                        }
                        public void onStatusChanged(String a, int b, android.os.Bundle c) { }
                        public void onProviderEnabled(String a) { }
                        public void onProviderDisabled(String a) { }
                    };
                    lm.requestLocationUpdates(p, 0L, 0f, lis, android.os.Looper.getMainLooper());
                    latch.await(12, java.util.concurrent.TimeUnit.SECONDS);
                    try { lm.removeUpdates(lis); } catch (Exception ignore) { }
                    if (holder[0] != null) return locJson(holder[0]);
                } catch (Exception ignore) { }
            }
            if (best != null) return locJson(best);
            throw new Exception("拿不到位置，请确认已开启定位（GPS 或网络定位）");
        }

        /** 坐标 → 中文地名（系统地理编码；无服务时返回 null） */
        private String reverseGeocode(double lat, double lon) {
            try {
                if (!android.location.Geocoder.isPresent()) return null;
                android.location.Geocoder g = new android.location.Geocoder(MainActivity.this, java.util.Locale.CHINA);
                java.util.List<android.location.Address> list =
                    g.getFromLocation(lat, lon, 1);
                if (list == null || list.isEmpty()) return null;
                android.location.Address ad = list.get(0);
                String city = ad.getLocality();
                if (city == null || city.isEmpty()) city = ad.getSubAdminArea();
                if (city == null || city.isEmpty()) city = ad.getAdminArea();
                String district = ad.getSubLocality();
                if (city == null) return null;
                return (district != null && !district.isEmpty() && !district.equals(city))
                    ? (city + " " + district) : city;
            } catch (Exception e) {
                return null;
            }
        }

        private JSONObject locJson(android.location.Location l) throws Exception {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("lat", l.getLatitude());
            o.put("lon", l.getLongitude());
            o.put("acc", Math.round(l.getAccuracy()));
            o.put("at", l.getTime());
            return o;
        }

        /** 天气（异步）：返回 {"ok":true,"city":...,"temp":...} */
        @JavascriptInterface
        public void weatherAsync(final String city, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        out = Weather.fetch(city).toString();
                    } catch (Exception e) {
                        out = fail("天气获取失败：" + msg(e), false);
                    }
                    deliver(id, out);
                }
            }, "tricy-weather").start();
        }

        /** 按坐标取天气（自动定位后用） */
        @JavascriptInterface
        public void weatherByCoordAsync(final double lat, final double lon, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        JSONObject w = Weather.fetchByCoords(lat, lon);
                        // wttr 反查到的常是英文拼音，优先用系统地理编码换成中文
                        String zh = reverseGeocode(lat, lon);
                        if (zh != null && !zh.isEmpty()) w.put("city", zh);
                        out = w.toString();
                    } catch (Exception e) {
                        out = fail("天气获取失败：" + msg(e), false);
                    }
                    deliver(id, out);
                }
            }, "tricy-weather2").start();
        }

        /**
         * 导出 FIT 压缩包。
         * specJson: {"name":"tricy-20260101","activities":[{...}]}
         * 返回 {"ok":true,"path":"...","count":N}
         * 直接写 /sdcard/Download/（不建子目录），无权限时退到应用外部目录。
         */
        @JavascriptInterface
        public void exportFit(final String specJson, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        JSONObject spec = new JSONObject(specJson == null ? "{}" : specJson);
                        JSONArray acts = spec.optJSONArray("activities");
                        String name = spec.optString("name", "tricy-fit");
                        if (acts == null || acts.length() == 0) {
                            out = fail("没有选中的运动记录", false);
                        } else {
                            File dir = resolveExportDir();
                            String res = FitExport.exportZip(dir, name, acts);
                            String[] parts = res.split("\\|");
                            JSONObject ok = new JSONObject();
                            ok.put("ok", true);
                            ok.put("path", parts[0]);
                            ok.put("count", parts.length > 1 ? Integer.parseInt(parts[1]) : acts.length());
                            out = ok.toString();
                        }
                    } catch (Exception e) {
                        out = fail("导出失败：" + msg(e), false);
                    }
                    deliver(id, out);
                }
            }, "tricy-fit").start();
        }

        /** 选择导出目录：公共下载目录优先，权限不足退回应用外部目录 */
        private File resolveExportDir() {
            try {
                File dl = new File("/sdcard/Download");
                if (!dl.exists()) dl.mkdirs();
                File probe = new File(dl, ".w");
                FileOutputStream fos = new FileOutputStream(probe);
                fos.write(1);
                fos.close();
                probe.delete();
                return dl;
            } catch (Exception ignore) { }
            File ext = getExternalFilesDir(null);
            if (ext == null) ext = getFilesDir();
            File d = new File(ext, "fit");
            d.mkdirs();
            return d;
        }

        /**
         * 拉取模型列表：GET {baseUrl}/models（OpenAI 兼容）或 /v1/models（Anthropic 也有）。
         * 走原生 HTTP 避免 WebView 的 CORS 限制。结果：{"ok":true,"models":["...","..."]}
         */
        @JavascriptInterface
        public void aiModels(final String provider, final String baseUrl, final String apiKey, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        String base = trimSlash(baseUrl);
                        String url = base + (base.endsWith("/v1") ? "/models" : "/v1/models");
                        String text = getJson(url, apiKey, 20000,
                            "anthropic".equals(provider) ? "anthropic" : "bearer");
                        JSONObject o = new JSONObject(text);
                        JSONArray arr = o.optJSONArray("data");
                        if (arr == null) arr = o.optJSONArray("models");
                        JSONArray ids = new JSONArray();
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                Object it = arr.opt(i);
                                if (it instanceof JSONObject) {
                                    String mid = ((JSONObject) it).optString("id", "");
                                    if (mid.isEmpty()) mid = ((JSONObject) it).optString("name", "");
                                    if (!mid.isEmpty()) ids.put(mid);
                                } else if (it instanceof String) {
                                    ids.put(it);
                                }
                            }
                        }
                        JSONObject res = new JSONObject();
                        res.put("ok", true);
                        res.put("models", ids);
                        out = res.toString();
                    } catch (Exception e) {
                        out = fail("获取模型列表失败：" + msg(e), false);
                    }
                    deliver(id, out);
                }
            }, "tricy-models").start();
        }

        @JavascriptInterface
        public void aiAsync(final String configJson, final String reqJson, final String id) {
            new Thread(new Runnable() {
                public void run() {
                    String r = ai(configJson, reqJson);
                    deliver(id, r);
                }
            }, "tricy-ai").start();
        }

        /** 网络连通性自检，给登录页/排障用（不带任何凭据）。 */
        @JavascriptInterface public String ping() {
            String[] urls = {
                "https://health.cloud.huawei.com/TrainingCamp",
                "https://hihealthbase-drcn.things.dbankcloud.cn",
            };
            StringBuilder sb = new StringBuilder();
            for (String u : urls) {
                try {
                    java.net.HttpURLConnection c =
                        (java.net.HttpURLConnection) new java.net.URL(u).openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(8000);
                    c.setRequestMethod("GET");
                    int code = c.getResponseCode();
                    c.disconnect();
                    sb.append(shortHost(u)).append('=').append(code).append('\n');
                } catch (Exception e) {
                    sb.append(shortHost(u)).append("=× ").append(msg(e)).append('\n');
                }
            }
            return sb.toString();
        }

        /** 会话固化状态（Cookie + 令牌） */
        @JavascriptInterface public String sessionStatus() {
            try { return SessionStore.status(MainActivity.this).toString(); }
            catch (Exception e) { return "{}"; }
        }

        // ---------------- 调试日志 ----------------

        /** 读日志文本 */
        @JavascriptInterface public String logText() {
            try { return Logger.exportText(MainActivity.this); } catch (Exception e) { return ""; }
        }

        /** 前端写一条日志 */
        @JavascriptInterface public void logWrite(final String level, final String tag, final String msg) {
            Logger.add(level == null ? "INFO" : level, tag == null ? "Web" : tag, msg);
        }

        /** 导出到下载目录，返回路径 */
        @JavascriptInterface public String logExport() {
            try { return Logger.exportToDownloads(MainActivity.this); } catch (Exception e) { return null; }
        }

        /** 清空日志 */
        @JavascriptInterface public void logClear() {
            try { Logger.clear(MainActivity.this); } catch (Exception ignore) { }
        }

        /** 日志条数 */
        @JavascriptInterface public int logCount() {
            try { return Logger.load(MainActivity.this).length(); } catch (Exception e) { return 0; }
        }

        /**
         * 自检：token 到底存在哪、能不能读到。
         * 直接回答「是不是真的固化了」这个问题。
         */
        @JavascriptInterface public String verifySession() {
            JSONObject r = new JSONObject();
            try {
                String shared = getSharedPreferences(PREFS, MODE_PRIVATE).getString("token", "");
                String sess = SessionStore.token(MainActivity.this);
                String pref = getPref("token", "");
                r.put("bridgePrefLen", pref == null ? 0 : pref.length());
                r.put("sharedLen", shared == null ? 0 : shared.length());
                r.put("sessionStoreLen", sess == null ? 0 : sess.length());
                r.put("same", (pref != null && !pref.isEmpty() && pref.equals(sess)));
                r.put("hasSso", SessionStore.hasSsoTicket(MainActivity.this));
                r.put("maybeExpired", SessionStore.tokenMaybeExpired(MainActivity.this));
                r.put("ok", pref != null && pref.length() > 20);
            } catch (Exception e) {
                try { r.put("error", String.valueOf(e.getMessage())); } catch (Exception ignore) { }
            }
            return r.toString();
        }

        /** Cookie 域诊断：确认 CASTGC 在哪 */
        @JavascriptInterface public String diagCookies() {
            try { return SessionStore.diagnoseCookies(MainActivity.this); } catch (Exception e) { return ""; }
        }

        /** 登录页存储快照（排查刷新令牌用） */
        @JavascriptInterface public String loginDump() {
            try { return SessionStore.loginDump(MainActivity.this); } catch (Exception e) { return ""; }
        }

        /** 清除会话（登出） */
        @JavascriptInterface public void sessionClear() {
            try {
                SessionStore.clear(MainActivity.this);
                putPref("token", "");
            } catch (Exception ignore) { }
        }

        /**
         * 让用户直接在本机输入账号密码并加密保存。
         *
         * 为什么不用「从网页表单抓」：登录成功后网页会跳走、已登录时又不显示表单，
         * 两条路都拿不到密码。改为 App 原生弹框直接收集，最可靠。
         */
        @JavascriptInterface
        public void saveCredDialog(final String id) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        final android.widget.LinearLayout box = new android.widget.LinearLayout(MainActivity.this);
                        box.setOrientation(android.widget.LinearLayout.VERTICAL);
                        int p = (int) (16 * getResources().getDisplayMetrics().density);
                        box.setPadding(p, p / 2, p, 0);

                        final android.widget.EditText acc = new android.widget.EditText(MainActivity.this);
                        acc.setHint("华为账号（手机号/邮箱）");
                        acc.setText(CredentialStore.account(MainActivity.this));
                        acc.setSingleLine(true);
                        box.addView(acc);

                        final android.widget.EditText pwd = new android.widget.EditText(MainActivity.this);
                        pwd.setHint("密码");
                        pwd.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                                | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
                        pwd.setSingleLine(true);
                        box.addView(pwd);

                        new android.app.AlertDialog.Builder(MainActivity.this, R.style.TricyDialog)
                            .setTitle("保存账号密码")
                            .setMessage("只存在本机，用 AES-GCM 加密，不上传。保存后登录可自动填入。")
                            .setView(box)
                            .setPositiveButton("保存", new android.content.DialogInterface.OnClickListener() {
                                public void onClick(android.content.DialogInterface d, int w) {
                                    String a = acc.getText().toString().trim();
                                    String pw = pwd.getText().toString();
                                    if (a.isEmpty() || pw.isEmpty()) {
                                        deliver(id, fail("账号或密码为空", false));
                                        return;
                                    }
                                    boolean ok = CredentialStore.save(MainActivity.this, a, pw, true);
                                    JSONObject r = new JSONObject();
                                    try {
                                        r.put("ok", ok);
                                        if (ok) r.put("account", a);
                                        else r.put("error", "保存失败");
                                    } catch (Exception ignore) { }
                                    deliver(id, r.toString());
                                }
                            })
                            .setNegativeButton("取消", new android.content.DialogInterface.OnClickListener() {
                                public void onClick(android.content.DialogInterface d, int w) {
                                    deliver(id, fail("已取消", false));
                                }
                            })
                            .show();
                    } catch (Exception e) {
                        deliver(id, fail("打开输入框失败：" + msg(e), false));
                    }
                }
            });
        }

        /** 是否已保存可自动登录的凭据 */
        @JavascriptInterface public boolean credAvailable() {
            try { return CredentialStore.hasUsable(MainActivity.this); } catch (Exception e) { return false; }
        }

        /** 已保存的账号（用于界面显示，不返回密码） */
        @JavascriptInterface public String credAccount() {
            try { return CredentialStore.account(MainActivity.this); } catch (Exception e) { return ""; }
        }

        /** 是否开启了「记住密码」 */
        @JavascriptInterface public boolean credEnabled() {
            try { return CredentialStore.enabled(MainActivity.this); } catch (Exception e) { return false; }
        }

        /** 清除已保存的账号密码 */
        @JavascriptInterface public boolean credClear() {
            try {
                CredentialStore.clear(MainActivity.this);
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("token").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface public String getPref(String k, String d) {
            try {
                SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
                return p.getString(k, d);
            } catch (Exception e) { return d; }
        }

        @JavascriptInterface public void putPref(String k, String v) {
            try {
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(k, v).apply();
            } catch (Exception ignore) { }
        }

        /**
         * 取数据。kind 见 Api.overview；days 1..730。
         * 返回 {"ok":true,"data":{...}} 或 {"ok":false,"error":"...","auth":true}
         * 阻塞在 WebView 的 JS 线程上执行（页面用 async 包一层即可）。
         */
        @JavascriptInterface
        public String fetch(String kind, int days) {
            String token = getPref("token", "");
            if (token.length() < 20) {
                Logger.w("Fetch", "无 token，kind=" + kind);
                return fail("还没有登录华为账号", false);
            }
            if (days < 1) days = 1;
            if (days > 730) days = 730;
            String tz = getPref("tz", "+0800");
            try {
                Object v;
                if (kind == null || kind.equals("overview")) {
                    v = Api.overview(token, tz, days);
                } else if (kind.equals("sleep")) {
                    v = Api.sleepRecords(token, days, tz);
                } else if (kind.equals("hrv")) {
                    v = Api.hrvStats(token, days, tz);
                } else if (kind.equals("heart")) {
                    v = Api.restingHeartRate(token, days, tz);
                } else if (kind.equals("stress")) {
                    v = Api.stressStats(token, days, tz);
                } else if (kind.equals("weight")) {
                    v = Api.bodyWeight(token, days, tz);
                } else if (kind.equals("zones")) {
                    v = Api.heartRateZones(token);
                } else if (kind.equals("acts")) {
                    v = Api.activities(token, days, 30);
                } else if (kind.equals("perf")) {
                    v = Api.athleticPerformance(token, tz);
                } else if (kind.equals("pb")) {
                    v = Api.personalBests(token, "running");
                } else if (kind.startsWith("sleepfrag:")) {
                    String[] p = kind.split(":");
                    if (p.length < 3) return fail("分期参数不对", false);
                    v = Api.sleepFragments(token, Long.parseLong(p[1]), Long.parseLong(p[2]));
                } else if (kind.startsWith("hrday:")) {
                    // hrday:<startMs>:<endMs>
                    String[] p = kind.split(":");
                    if (p.length < 3) return fail("心率参数不对", false);
                    long s0 = Long.parseLong(p[1]), e0 = Long.parseLong(p[2]);
                    v = Api.heartRateDay(token, s0, e0);
                } else if (kind.startsWith("detail:")) {
                    // detail:<activityType>:<startMs>:<endMs>
                    String[] p = kind.split(":");
                    if (p.length < 4) return fail("详情参数不对", false);
                    v = Api.activityDetail(token, Long.parseLong(p[2]),
                            Long.parseLong(p[3]), Integer.parseInt(p[1]));
                } else {
                    return fail("未知数据项：" + kind, false);
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("data", v);
                out.put("at", System.currentTimeMillis());
                return out.toString();
            } catch (Api.HttpError he) {
                if (he.code == 401) {
                    Logger.w("Fetch", "令牌失效 kind=" + kind + " → 自动续期");
                    autoRenew("取数401");
                    return fail("华为返回 401，登录态已失效", true);
                }
                return fail(he.getMessage(), false);
            } catch (RuntimeException re) {
                if ("AUTH_EXPIRED".equals(re.getMessage())) {
                    Logger.w("Fetch", "令牌失效 kind=" + kind + " → 自动续期");
                    autoRenew("取数401");
                    return fail("登录态已失效", true);
                }
                return fail(re.getMessage(), false);
            } catch (Exception e) {
                return fail(msg(e), false);
            }
        }

        /**
         * AI 问答：按页面传入的配置直接调用模型接口。
         * config: {provider, apiKey, baseUrl, model, temperature, maxTokens}
         * req:    {messages:[{role,content}], stream:0}
         * 返回 {"ok":true,"text":"..."} 或 {"ok":false,"error":"..."}
         *
         * 支持 OpenAI 兼容协议与 Anthropic 协议；未填 apiKey 时回给页面明确错误。
         */
        @JavascriptInterface
        public String ai(String configJson, String reqJson) {
            try {
                JSONObject cfg = new JSONObject(configJson == null ? "{}" : configJson);
                JSONObject req = new JSONObject(reqJson == null ? "{}" : reqJson);
                JSONArray messages = req.optJSONArray("messages");
                if (messages == null || messages.length() == 0) return fail("没有消息", false);

                String provider = cfg.optString("provider", "openai");
                String apiKey = cfg.optString("apiKey", "");
                String baseUrl = cfg.optString("baseUrl", "");
                String model = cfg.optString("model", "");
                double temperature = cfg.optDouble("temperature", 0.6);
                int maxTokens = (int) cfg.optDouble("maxTokens", 1024);
                boolean thinking = cfg.optBoolean("thinking", false);

                if (apiKey == null || apiKey.trim().isEmpty()) {
                    return fail("还没配置 AI 模型的 API Key，请在「AI 问答 → 设置」里填", false);
                }
                if (model == null || model.trim().isEmpty()) {
                    return fail("还没选模型，请在「AI 问答 → 设置」里填模型名", false);
                }

                if (provider.equals("anthropic")) {
                    if (baseUrl == null || baseUrl.isEmpty()) baseUrl = "https://api.anthropic.com";
                    return anthropicCall(baseUrl, apiKey, model, messages, temperature, maxTokens, thinking);
                }
                // 默认 OpenAI 兼容
                if (baseUrl == null || baseUrl.isEmpty()) baseUrl = "https://api.openai.com/v1";
                return openaiCall(baseUrl, apiKey, model, messages, temperature, maxTokens, thinking);
            } catch (Exception e) {
                return fail("AI 调用失败：" + msg(e), false);
            }
        }

        // ---- AI: OpenAI 兼容 /chat/completions ----
        private String openaiCall(String base, String key, String model,
                                  JSONArray messages, double temperature, int maxTokens,
                                  boolean thinking) {
            long startedAt = System.currentTimeMillis();
            long deadline = startedAt + AI_TOTAL_BUDGET_MS;
            Logger.i("AI", "请求开始 provider=openai model=" + model
                + " thinking=" + (thinking ? "on" : "off") + " base=" + shortHost(base));
            try {
                String url = trimSlash(base) + "/chat/completions";
                JSONObject body = AiBody.buildOpenAi(base, model, messages, temperature, maxTokens, thinking);
                // 关闭思考是否真的生效：把实际发送的控制参数记下来（不含密钥）
                Logger.i("AI", "思考参数 " + AiBody.thinkingParamsForLog(body));

                // 最多试 3 次：断连重试 → 参数不兼容时去掉该参数再试。
                // 总等待受 AI_TOTAL_BUDGET_MS 限制，避免前端超时后用户又等一轮。
                String text = null;
                Exception lastErr = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    long remain = deadline - System.currentTimeMillis();
                    if (remain <= 1000L) {
                        lastErr = new Exception("等待模型超时（已超过 " + (AI_TOTAL_BUDGET_MS / 1000) + " 秒），请重试或换更快的模型");
                        break;
                    }
                    try {
                        text = postJson(url, key, body.toString(), "Bearer", (int) Math.min(180000L, remain));
                        lastErr = null;
                        break;
                    } catch (Exception e) {
                        lastErr = e;
                        String m0 = msg(e);
                        // 401 Key 错 / 402 额度 / 429 频繁：重试没有意义，直接告诉用户
                        if (m0 != null && (m0.contains("401") || m0.contains("402")
                                || m0.contains("429") || m0.contains("API Key 不对")
                                || m0.contains("额度不足") || m0.contains("太频繁"))) {
                            break;
                        }
                        boolean clientErr = m0 != null && (m0.contains("400") || m0.contains("422") || m0.contains("参数"));
                        if (clientErr) {
                            if (AiBody.degrade(body, m0)) {
                                Logger.i("AI", "参数降级后重试 " + AiBody.thinkingParamsForLog(body));
                                continue;
                            }
                            break;      // 400/422 且无可降级参数：重复同一请求没有意义
                        }
                        // 网络抖动/被断开：等一下再试（不超过总预算）
                        if (deadline - System.currentTimeMillis() > 3000L) {
                            try { Thread.sleep(400L * (attempt + 1)); } catch (InterruptedException ie) { }
                        }
                    }
                }
                if (text == null) {
                    throw (lastErr != null) ? lastErr : new Exception("请求未完成");
                }
                JSONObject o = new JSONObject(text);
                JSONArray choices = o.optJSONArray("choices");
                if (choices == null || choices.length() == 0) {
                    // 有些服务把错误放在顶层
                    String err = o.optString("error", "");
                    if (!err.isEmpty()) return fail("模型服务报错：" + clip(err, 200), false);
                    return fail("模型没返回内容：" + clip(text, 300), false);
                }
                String content = AiJson.extractContent(choices.optJSONObject(0));
                if (content == null || content.isEmpty()) {
                    return fail(AiJson.emptyReason(text, 260), false);
                }
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                ok.put("text", content);
                Logger.i("AI", "请求成功 耗时=" + (System.currentTimeMillis() - startedAt) + "ms");
                return ok.toString();
            } catch (Exception e) {
                Logger.w("AI", "请求失败 耗时=" + (System.currentTimeMillis() - startedAt)
                    + "ms：" + msg(e));
                return fail("AI 调用失败：" + msg(e), false);
            }
        }

        // ---- AI: Anthropic /v1/messages ----
        private String anthropicCall(String base, String key, String model,
                                     JSONArray messages, double temperature, int maxTokens,
                                     boolean thinking) {
            long startedAt = System.currentTimeMillis();
            long deadline = startedAt + AI_TOTAL_BUDGET_MS;
            Logger.i("AI", "请求开始 provider=anthropic model=" + model
                + " thinking=" + (thinking ? "on" : "off") + " base=" + shortHost(base));
            try {
                String url = anthropicMessagesUrl(base);
                // system 必须是顶层字段；之前把 system 放进 messages，Anthropic 会直接 400
                JSONObject body = AiBody.buildAnthropic(base, model, messages, temperature, maxTokens, thinking);
                String text = null;
                Exception lastErr = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    long remain = deadline - System.currentTimeMillis();
                    if (remain <= 1000L) {
                        lastErr = new Exception("等待模型超时（已超过 " + (AI_TOTAL_BUDGET_MS / 1000) + " 秒）");
                        break;
                    }
                    try {
                        text = postJson(url, key, body.toString(), "x-api-key", (int) Math.min(120000L, remain));
                        lastErr = null;
                        break;
                    } catch (Exception e) {
                        lastErr = e;
                        String m0 = msg(e);
                        if (m0 != null && (m0.contains("401") || m0.contains("402")
                                || m0.contains("429") || m0.contains("API Key 不对")
                                || m0.contains("额度不足") || m0.contains("太频繁"))) {
                            break;
                        }
                        // 参数不兼容时连续降级重试（thinking/output_config/temperature）；
                        // 400/422 且无可降级参数时重发同一请求没有意义
                        if (m0 != null && (m0.contains("400") || m0.contains("422") || m0.contains("参数"))) {
                            if (AiBody.degradeAnthropic(body, m0)) {
                                Logger.i("AI", "Anthropic 参数降级后重试");
                                continue;
                            }
                            break;
                        }
                        break;
                    }
                }
                if (text == null) throw (lastErr != null) ? lastErr : new Exception("请求未完成");
                JSONObject o = new JSONObject(text);
                JSONArray blocks = o.optJSONArray("content");
                if (blocks == null || blocks.length() == 0)
                    return fail("模型没返回内容：" + clip(text), false);
                StringBuilder sb = new StringBuilder();
                boolean sawThinking = false;
                String stopReason = o.optString("stop_reason", "");
                for (int i = 0; i < blocks.length(); i++) {
                    JSONObject b = blocks.optJSONObject(i);
                    if (b == null) continue;
                    String type = b.optString("type", "");
                    if ("text".equals(type)) sb.append(b.optString("text", ""));
                    else if ("thinking".equals(type)) sawThinking = true;
                }
                String content = sb.toString();
                if (content.isEmpty()) {
                    if (sawThinking) {
                        return fail("模型只输出了思考过程、没有正式回答（stop_reason="
                            + (stopReason.isEmpty() ? "无" : stopReason)
                            + "）。思考模式可能没被接口接受，请确认「思考模式：关」后重试，或换非推理模型。", false);
                    }
                    return fail("模型返回空内容（stop_reason=" + (stopReason.isEmpty() ? "无" : stopReason) + "）", false);
                }
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                ok.put("text", content);
                Logger.i("AI", "请求成功 耗时=" + (System.currentTimeMillis() - startedAt) + "ms");
                return ok.toString();
            } catch (Exception e) {
                Logger.w("AI", "请求失败 耗时=" + (System.currentTimeMillis() - startedAt) + "ms：" + msg(e));
                return fail("AI 调用失败：" + msg(e), false);
            }
        }

        // ---- 通用 HTTP POST ----
        private String postJson(String url, String key, String body,
                                String mode, int timeoutMs) throws Exception {
            java.net.HttpURLConnection c =
                (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            try {
                c.setRequestMethod("POST");
                c.setConnectTimeout(20000);
                c.setReadTimeout(timeoutMs);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json;charset=utf-8");
                c.setRequestProperty("Accept", "application/json, text/plain, */*");
                // 不少网关（NVIDIA/Cloudflare）要求有 UA；缺 UA 会被直接断开，
                // 表现为 "Software caused connection abort"
                c.setRequestProperty("User-Agent", "Tricy-Health/2.4 (Android)");
                c.setRequestProperty("Connection", "close");
                c.setRequestProperty("Accept-Encoding", "identity");
                c.setInstanceFollowRedirects(true);
                if (mode.equals("Bearer")) c.setRequestProperty("Authorization", "Bearer " + key);
                else {
                    c.setRequestProperty("x-api-key", key);
                    c.setRequestProperty("anthropic-version", "2023-06-01");
                }
                byte[] b = body.getBytes(Charset.forName("UTF-8"));
                c.setFixedLengthStreamingMode(b.length);
                java.io.OutputStream os = c.getOutputStream();
                os.write(b);
                os.close();
                int code = c.getResponseCode();
                InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
                String text = readAll(in);
                if (code == 401) throw new Exception("API Key 不对（401）");
                if (code == 402) throw new Exception("额度不足（402）");
                if (code == 429) throw new Exception("请求太频繁（429），稍等再试");
                if (code >= 500) throw new Exception("模型服务端错误 " + code);
                if (code >= 400) throw new Exception(friendly(text, code));
                return text;
            } finally {
                c.disconnect();
            }
        }

        /** GET JSON，带 Bearer */
        private String getJson(String url, String key, int timeoutMs) throws Exception {
            return getJson(url, key, timeoutMs, "bearer");
        }

        /** mode: bearer = OpenAI 兼容；anthropic = Claude/AMD messages 接口的 x-api-key。 */
        private String getJson(String url, String key, int timeoutMs, String mode) throws Exception {
            java.net.HttpURLConnection c =
                (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            try {
                c.setRequestMethod("GET");
                c.setConnectTimeout(15000);
                c.setReadTimeout(timeoutMs);
                if ("anthropic".equals(mode)) {
                    c.setRequestProperty("x-api-key", key);
                    c.setRequestProperty("anthropic-version", "2023-06-01");
                } else {
                    c.setRequestProperty("Authorization", "Bearer " + key);
                }
                c.setRequestProperty("Accept", "application/json");
                int code = c.getResponseCode();
                java.io.InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
                String text = readAll(in);
                if (code == 401) throw new Exception("API Key 不对（401）");
                if (code >= 400) throw new Exception("HTTP " + code + "：" + clip(text));
                return text;
            } finally {
                c.disconnect();
            }
        }

        private String friendly(String body, int code) {
            try {
                JSONObject o = new JSONObject(body);
                JSONObject e = o.optJSONObject("error");
                String m = e == null ? null : e.optString("message", "");
                if (m != null && !m.isEmpty()) return m + "（HTTP " + code + "）";
            } catch (Exception ignore) { }
            return "HTTP " + code + "：" + clip(body);
        }
    }

    // ---------------- 外层 helper ----------------

    private void putPrefOuter(String k, String v) {
        try {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(k, v).apply();
        } catch (Exception ignore) { }
    }

    // ---------------- 工具 ----------------

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        java.io.BufferedReader r =
            new java.io.BufferedReader(new java.io.InputStreamReader(in, "UTF-8"));
        StringBuilder sb = new StringBuilder(2048);
        char[] buf = new char[4096];
        int n;
        while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
        r.close();
        return sb.toString();
    }

    private static String fail(String error, boolean auth) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", error == null ? "未知错误" : error);
            if (auth) o.put("auth", true);
            return o.toString();
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"内部错误\"}"; }
    }

    private static String trimSlash(String s) {
        if (s == null) return "";
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static String escHtml(String s) {
        if (s == null) return "";
        String amp = "&" + "amp;", lt = "&" + "lt;", gt = "&" + "gt;",
               quot = "&" + "quot;";
        return s.replace("&", amp).replace("<", lt).replace(">", gt)
                .replace("\"", quot);
    }

    /** Anthropic messages 地址：base 末尾带不带 /v1 都接受，避免拼成 /v1/v1/messages。 */
    private static String anthropicMessagesUrl(String base) {
        String b = trimSlash(base);
        if (b.endsWith("/v1")) b = b.substring(0, b.length() - 3);
        return b + "/v1/messages";
    }

    private static String shortHost(String u) {
        try { return String.valueOf(new java.net.URI(u).getHost()); }
        catch (Exception e) { return "?"; }
    }

    private static String clip(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }

    private static String clip(String s) {
        if (s == null) return "";
        return s.length() > 300 ? s.substring(0, 300) : s;
    }

    private static String msg(Exception e) {
        String m = e.getMessage();
        if (m == null || m.isEmpty()) m = e.getClass().getSimpleName();
        return m.length() > 200 ? m.substring(0, 200) : m;
    }

    private void runJs(final String script) {
        runOnUiThread(new Runnable() {
            public void run() {
                if (web != null) web.evaluateJavascript(script, null);
            }
        });
    }

    /** 把后台线程的结果送回页面：window.__bridgeResult(id, json)。 */
    private void deliver(final String id, final String json) {
        if (id == null || id.isEmpty()) return;
        String safeId = id.replaceAll("[^A-Za-z0-9_\\-]", "");
        String esc;
        try {
            esc = JSONObject.quote(json == null ? "" : json);
        } catch (Exception e) {
            esc = "\"\"";
        }
        runJs("window.__bridgeResult&&window.__bridgeResult('" + safeId + "'," + esc + ")");
    }

    private void toastSafe(final String t) {
        runOnUiThread(new Runnable() {
            public void run() {
                try { Toast.makeText(getApplicationContext(), clip(t), Toast.LENGTH_SHORT).show(); }
                catch (Exception ignore) { }
            }
        });
    }
}
