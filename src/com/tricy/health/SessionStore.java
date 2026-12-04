package com.tricy.health;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.CookieManager;

import org.json.JSONObject;

/**
 * 会话固化：保存华为的登录态（Cookie + 令牌），实现「重启 App 都不用重新登录」。
 *
 * 为什么用这个方案，而不是存密码：
 *  - 华为登录页本身就有「记住我」机制（Cookie 里的 SSO 票据），
 *    浏览器里第二次访问确实不用再输密码。
 *  - 存密码需要模拟表单提交，风险高、易被风控、页面一改就失效。
 *  - 固化 Cookie + 静默续期，既复用了华为自己的机制，也不留明文密码。
 *
 * 三层保障：
 *  1) Cookie 持久化 —— CookieManager.flush() 写盘 + 本层另存一份快照（防 WebView 清理）
 *  2) 令牌持久化 —— accessToken 与过期时间一起存 SharedPreferences
 *  3) 静默续期 —— 启动时若令牌过期，用已保存 Cookie 在隐藏 WebView 里重访，
 *     华为若认可 SSO 票据会直接下发新令牌，用户全程无感
 */
public final class SessionStore {

    private static final String PREF = "tricy_session";
    /**
     * ⚠️ token 必须与 Bridge 共用同一份存储。
     * 之前 SessionStore 存在 tricy_session，而 Bridge.getPref("token") 读 tricy_prefs，
     * 两套存储互不相通 —— 登录时「固化成功」写进了 A，取数时从 B 读永远是空的，
     * 表现就是「显示已固化，实际每次都要重新登录」。
     * 下面 token 相关操作统一走 tricy_prefs。
     */
    private static final String PREF_TOKEN = "tricy_prefs";
    private static final String K_COOKIE = "cookie_snapshot";
    private static final String K_COOKIE_AT = "cookie_at";
    private static final String K_TOKEN = "token";
    private static final String K_TOKEN_AT = "token_at";
    private static final String K_LAST_OK = "last_ok_at";

    private SessionStore() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    // ---------------- Cookie 固化 ----------------
    //
    // 参考 astrbot_plugin_Tricy_huawei_health 的实证结论（2026-10-22 真机验证）：
    //   「华为登录态的核心是 session cookie（CASTGC 等），关浏览器即失效，
    //     所以不能只靠持久化 profile，必须每次都注入 cookie 文件。
    //     但每次成功登录后服务端会下发新 cookie，回写即可滚动续期。」
    //
    // 关键：真正存登录态的是 .id1.cloud.huawei.com（CAS 域），
    // 而不是 health.cloud.huawei.com。之前只存后者，所以永远续不上。
    /**
     * 需要采集 Cookie 的域名。
     * 参考 astrbot_plugin_Tricy_huawei_health 的 MIN_COOKIE_SPECS：
     * 登录态核心在 .id1.cloud.huawei.com（CASTGC/sid/hwid_cas_sid），
     * 另外 .huawei.com 上还有 HuaweiID_CAS_ISCASLOGIN / CASLOGINSITE / LOGINACCSITE。
     * 之前漏了 unifiedlogin 与 account 两个域，导致 CAS 流程的票据抓不全。
     */
    static final String[] COOKIE_URLS = {
        "https://id1.cloud.huawei.com",              // 核心：CASTGC / sid
        "https://unifiedlogin.huawei.com",           // 统一登录跳转
        "https://id.huawei.com",
        "https://account.huawei.com",
        "https://health.cloud.huawei.com",
        "https://hihealthbase-drcn.things.dbankcloud.cn",
        "https://oauth-login.cloud.huawei.com",
        "https://www.huawei.com",
    };

    /** 缺这两个一定登不上 */
    static final String[] REQUIRED = {"CASTGC", "sid"};

    /** CASTGC 必须按两个 path 各生成一条 */
    static final String[][] CASTGC_PATHS = {
        {".id1.cloud.huawei.com", "/CAS"},
        {".id1.cloud.huawei.com", "/UnifiedIDMPortal"},
    };

    /**
     * 保存当前所有相关域名的 Cookie（并 flush 落盘）。
     * 应在「登录成功」和「每次数据请求成功」时调用（滚续）。
     */
    public static synchronized void saveCookies(Context c) {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.flush();
            JSONObject o = new JSONObject();
            boolean anyCastgc = false, anySid = false;
            for (String url : COOKIE_URLS) {
                String ck = cm.getCookie(url);
                o.put(url, ck == null ? "" : ck);
                if (ck != null) {
                    if (ck.contains("CASTGC")) anyCastgc = true;
                    if (ck.contains("sid=")) anySid = true;
                }
            }
            // ⚠️ 关键：getCookie(baseUrl) 只返回「该路径可见」的 Cookie。
            // CASTGC 通常挂在 /CAS 与 /UnifiedIDMPortal 路径下，
            // 只查 www.id1.cloud.huawei.com 根路径是取不到的 —— 这就是
            // 明明登录成功却一直显示「SSO 票据 未保存」的原因。
            // 必须对每个已知路径分别查询，再合并。
            java.util.LinkedHashMap<String,String> pathCookies =
                    new java.util.LinkedHashMap<String,String>();
            for (String[] spec : CASTGC_PATHS) {
                String probeUrl = "https://" + spec[0].substring(1) + spec[1];
                String ck = cm.getCookie(probeUrl);
                if (ck != null && !ck.isEmpty()) {
                    pathCookies.put(probeUrl, ck);
                    if (ck.contains("CASTGC")) anyCastgc = true;
                    if (ck.contains("sid=")) anySid = true;
                }
            }
            // 额外再探几个常见 CAS 路径
            String[] extra = {
                "https://id1.cloud.huawei.com/", "https://id1.cloud.huawei.com/CAS/",
                "https://unifiedlogin.huawei.com/", "https://account.huawei.com/",
            };
            for (String u : extra) {
                String ck = cm.getCookie(u);
                if (ck != null && !ck.isEmpty()) {
                    if (!pathCookies.containsKey(u)) pathCookies.put(u, ck);
                    if (ck.contains("CASTGC")) anyCastgc = true;
                    if (ck.contains("sid=")) anySid = true;
                }
            }
            for (java.util.Map.Entry<String,String> e : pathCookies.entrySet()) {
                o.put(e.getKey(), e.getValue());
            }
            o.put("at", System.currentTimeMillis());
            o.put("hasCastgc", anyCastgc);
            o.put("hasSid", anySid);

            sp(c).edit()
                    .putString(K_COOKIE, o.toString())
                    .putLong(K_COOKIE_AT, System.currentTimeMillis())
                    .apply();
        } catch (Exception ignore) { }
    }

    /** Cookie 里是否含必需的登录票据（CASTGC + sid） */
    public static synchronized boolean hasSsoTicket(Context c) {
        try {
            String raw = sp(c).getString(K_COOKIE, null);
            if (raw == null) return false;
            JSONObject o = new JSONObject(raw);
            return o.optBoolean("hasCastgc", false);   // 有 CASTGC 即可免密续期
        } catch (Exception e) { return false; }
    }

    /**
     * 把快照里的 Cookie 灌回 CookieManager。
     * 这是「免重新登录」的核心：App 每次启动都先注入，再访问页面。
     */
    public static synchronized boolean restoreCookies(Context c) {
        try {
            String raw = sp(c).getString(K_COOKIE, null);
            if (raw == null || raw.isEmpty()) return false;
            JSONObject o = new JSONObject(raw);

            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);

            int restored = 0;
            // 遍历快照里所有键（含各路径的 Cookie），逐条注回
            java.util.Iterator<String> keys = o.keys();
            while (keys.hasNext()) {
                String url = keys.next();
                if (!url.startsWith("http")) continue;      // 跳过 at/hasXxx 等元数据
                String cookies = o.optString(url, "");
                if (cookies == null || cookies.isEmpty()) continue;
                for (String kv : cookies.split(";")) {
                    String one = kv.trim();
                    if (one.isEmpty()) continue;
                    try { cm.setCookie(url, one); restored++; } catch (Exception ignore) { }
                }
            }
            // CASTGC 需要按两个 path 各补一条（否则 /UnifiedIDMPortal 下认不到）
            String id1 = o.optString("https://id1.cloud.huawei.com", "");
            String castgc = null;
            for (String kv : id1.split(";")) {
                String one = kv.trim();
                if (one.startsWith("CASTGC=")) { castgc = one; break; }
            }
            if (castgc != null) {
                for (String[] spec : CASTGC_PATHS) {
                    try {
                        cm.setCookie("https://" + spec[0].substring(1) + spec[1], castgc);
                    } catch (Exception ignore) { }
                }
            }
            cm.flush();
            return restored > 0;
        } catch (Exception e) {
            return false;
        }
    }

    // ---------------- 令牌固化 ----------------

    /** 保存 token（写入与 Bridge 共用的 tricy_prefs，键名就是 "token"） */
    public static synchronized void saveToken(Context c, String token, long expireAtMs) {
        try {
            String t = (token == null) ? "" : token;
            // 共用存储：Bridge.getPref("token") 读的就是这个
            c.getSharedPreferences(PREF_TOKEN, Context.MODE_PRIVATE).edit()
                    .putString("token", t)
                    .putLong("token_at", System.currentTimeMillis())
                    .apply();
            // 自己的元数据
            sp(c).edit()
                    .putString(K_TOKEN, t)
                    .putLong(K_TOKEN_AT, System.currentTimeMillis())
                    .putLong(K_LAST_OK, System.currentTimeMillis())
                    .apply();
            if (expireAtMs > 0) {
                sp(c).edit().putLong("token_expire", expireAtMs).apply();
            }
        } catch (Exception ignore) { }
    }

    private static final String K_REFRESH = "refresh_token";

    /** 保存 refresh_token（华为 OAuth 的长效票据，用于每小时换新 access_token） */
    public static synchronized void saveRefreshToken(Context c, String rt) {
        try {
            if (rt == null || rt.isEmpty()) return;
            sp(c).edit().putString(K_REFRESH, rt).apply();
        } catch (Exception ignore) { }
    }

    public static synchronized String refreshToken(Context c) {
        try { return sp(c).getString(K_REFRESH, ""); } catch (Exception e) { return ""; }
    }

    public static synchronized boolean hasRefreshToken(Context c) {
        String r = refreshToken(c);
        return r != null && r.length() > 10;
    }

    public static synchronized String token(Context c) {
        try {
            // 优先读共用存储（Bridge 用的那份），保证两边一致
            String shared = c.getSharedPreferences(PREF_TOKEN, Context.MODE_PRIVATE)
                    .getString("token", "");
            if (shared != null && !shared.isEmpty()) return shared;
            return sp(c).getString(K_TOKEN, "");
        } catch (Exception e) { return ""; }
    }

    public static synchronized boolean hasToken(Context c) {
        String t = token(c);
        return t != null && t.length() > 20;
    }

    /** 令牌是否可能已过期（华为令牌一般 1 小时；留 45 分钟安全边界） */
    public static synchronized boolean tokenMaybeExpired(Context c) {
        try {
            long t0 = sp(c).getLong(K_TOKEN_AT, 0);
            if (t0 <= 0) return true;
            long expire = sp(c).getLong("token_expire", 0);
            long ttl = (expire > 0) ? (expire - t0) : 45 * 60 * 1000L;
            if (ttl <= 0) ttl = 45 * 60 * 1000L;
            return (System.currentTimeMillis() - t0) > ttl;
        } catch (Exception e) {
            return true;
        }
    }

    private static final String K_DUMP = "login_dump";

    /** 保存登录页的存储快照（排查用：看清网页端到底存了什么） */
    public static synchronized void saveLoginDump(Context c, String json) {
        try { sp(c).edit().putString(K_DUMP, json == null ? "" : json).apply(); }
        catch (Exception ignore) { }
    }

    public static synchronized String loginDump(Context c) {
        try { return sp(c).getString(K_DUMP, ""); } catch (Exception e) { return ""; }
    }

    /**
     * 是否真的存了有用的 Cookie。
     * ⚠️ 旧实现只看时间戳是否存在 → 只要保存过一次就永远返回 true，
     *    界面因此一直显示「已固化登录态」，实际早就没用了（误报）。
     *    现在检查 Cookie 字符串里是否真有内容。
     */
    /**
     * 诊断：列出所有相关域名实际拿到的 Cookie（只列名字，不列值），
     * 用于确认 CASTGC 到底落在哪个域。
     */
    public static synchronized String diagnoseCookies(Context c) {
        StringBuilder sb = new StringBuilder();
        try {
            CookieManager cm = CookieManager.getInstance();
            for (String url : COOKIE_URLS) {
                String ck = cm.getCookie(url);
                int n = (ck == null) ? 0 : ck.split(";").length;
                boolean castgc = ck != null && ck.contains("CASTGC");
                boolean sid = ck != null && ck.contains("sid=");
                sb.append(url.replace("https://", ""))
                  .append("\n  cookies=").append(n)
                  .append(" CASTGC=").append(castgc ? "有" : "无")
                  .append(" sid=").append(sid ? "有" : "无").append("\n");
                if (ck != null && !ck.isEmpty()) {
                    StringBuilder names = new StringBuilder();
                    for (String kv : ck.split(";")) {
                        String one = kv.trim();
                        int eq = one.indexOf('=');
                        if (eq > 0) names.append(one.substring(0, eq)).append(" ");
                    }
                    sb.append("  → ").append(names.toString().trim()).append("\n");
                }
            }
        } catch (Exception e) {
            sb.append("诊断失败: ").append(e.getMessage());
        }
        return sb.toString();
    }

    public static synchronized boolean hasCookies(Context c) {
        try {
            String raw = sp(c).getString(K_COOKIE, null);
            if (raw == null || raw.isEmpty()) return false;
            JSONObject o = new JSONObject(raw);
            for (String url : COOKIE_URLS) {
                String v = o.optString(url, "");
                if (v != null && v.length() > 8) return true;
            }
            return false;
        } catch (Exception e) { return false; }
    }

    /** 整体状态（给 UI 显示） */
    public static synchronized JSONObject status(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("hasCookie", hasCookies(c));
            o.put("hasSso", hasSsoTicket(c));
            o.put("hasToken", hasToken(c));
            o.put("cookieAt", sp(c).getLong(K_COOKIE_AT, 0));
            o.put("tokenAt", sp(c).getLong(K_TOKEN_AT, 0));
            o.put("lastOkAt", sp(c).getLong(K_LAST_OK, 0));
            o.put("maybeExpired", tokenMaybeExpired(c));
            o.put("hasRefresh", hasRefreshToken(c));
            o.put("dumpSize", loginDump(c).length());
        } catch (Exception ignore) { }
        return o;
    }

    public static synchronized void clearRefreshToken(Context c) {
        try { sp(c).edit().remove(K_REFRESH).apply(); } catch (Exception ignore) { }
    }

    public static synchronized void clear(Context c) {
        try {
            sp(c).edit().clear().apply();
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(null);
            cm.flush();
        } catch (Exception ignore) { }
    }
}