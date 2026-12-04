package com.tricy.health;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;

/**
 * 调试日志：把关键流程写进环形缓冲区，可导出，自动清理。
 *
 * 为什么要它：App 出问题（取数失败、登录跳转、算法异常）时用户没法复现，
 * 只能靠日志定位。日志留在本机，用户主动导出才离开设备。
 *
 * 设计：
 *  - 环形缓冲，最多 {@link #MAX_ENTRIES} 条，超出丢最旧的（自动删除）
 *  - 双写：内存（实时查看）+ SharedPreferences（重启后仍在）
 *  - 超过 {@link #MAX_AGE_DAYS} 天的条目自动清理
 *  - 敏感信息脱敏：token 只留前 8 位，密码永不记录
 */
public final class Logger {

    private static final String PREF = "tricy_log";
    private static final String K_LOGS = "entries";
    private static final int MAX_ENTRIES = 300;
    private static final int MAX_AGE_DAYS = 3;

    /** 级别 */
    public static final String I = "INFO";
    public static final String W = "WARN";
    public static final String E = "ERROR";

    private static final Object LOCK = new Object();
    private static final SimpleDateFormat TS =
            new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US);

    private Logger() {}

    // ---------------- 写入 ----------------

    public static void i(String tag, String msg) { add(I, tag, msg); }
    public static void w(String tag, String msg) { add(W, tag, msg); }

    public static void e(String tag, String msg) {
        add(E, tag, msg);
    }

    public static void e(String tag, String msg, Throwable t) {
        add(E, tag, msg + (t == null ? "" : (" | " + t.getClass().getSimpleName()
                + ": " + String.valueOf(t.getMessage()))));
    }

    /**
     * 记录一条日志。
     * @param level INFO / WARN / ERROR
     * @param tag   模块名（Fetch / Login / Api / WebView …）
     */
    public static void add(String level, String tag, String msg) {
        synchronized (LOCK) {
            try {
                // 同时打到 logcat，方便连电脑调试
                android.util.Log.println(
                        E.equals(level) ? android.util.Log.ERROR
                                : (W.equals(level) ? android.util.Log.WARN : android.util.Log.INFO),
                        "Tricy/" + tag, msg);
            } catch (Exception ignore) { }

            try {
                Context c = appCtx;
                if (c == null) return;
                JSONArray arr = load(c);
                JSONObject o = new JSONObject();
                o.put("t", System.currentTimeMillis());
                o.put("lv", level);
                o.put("tag", tag == null ? "" : tag);
                o.put("m", sanitize(msg));
                arr.put(o);
                trim(arr);
                save(c, arr);
            } catch (Exception ignore) { }
        }
    }

    /** 保存 Application context（在 MainActivity.onCreate 调用一次） */
    private static Context appCtx = null;

    public static void init(Context ctx) {
        if (ctx == null) return;
        appCtx = ctx.getApplicationContext();
    }

    // ---------------- 读取 / 清理 ----------------

    public static JSONArray load(Context c) {
        try {
            String raw = sp(c).getString(K_LOGS, "");
            if (raw == null || raw.isEmpty()) return new JSONArray();
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static void save(Context c, JSONArray arr) {
        try { sp(c).edit().putString(K_LOGS, arr.toString()).apply(); }
        catch (Exception ignore) { }
    }

    /** 超出上限或过期 → 丢弃最旧的 */
    private static void trim(JSONArray arr) {
        try {
            long cutoff = System.currentTimeMillis() - MAX_AGE_DAYS * 86400_000L;
            List<Integer> drop = new ArrayList<Integer>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null || o.optLong("t", 0) < cutoff) drop.add(i);
            }
            // 从后往前删，避免索引错位
            for (int i = drop.size() - 1; i >= 0; i--) arr.remove(drop.get(i));
            // 仍超上限 → 删最旧
            while (arr.length() > MAX_ENTRIES) arr.remove(0);
        } catch (Exception ignore) { }
    }

    public static void clear(Context c) {
        try { sp(c).edit().remove(K_LOGS).apply(); } catch (Exception ignore) { }
    }

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    // ---------------- 脱敏 ----------------

    /**
     * 脱敏：不记录完整 token / 密码 / 手机号。
     * 排查时留前 8 位足够定位是哪个 token，又不至于泄露。
     */
    private static String sanitize(String msg) {
        if (msg == null) return "";
        String s = msg;
        try {
            // Bearer token
            s = s.replaceAll("(?i)(bearer\\s+)([A-Za-z0-9_\\-.]{8})[A-Za-z0-9_\\-.]{12,}",
                    "$1$2…");
            // accessToken=xxx / token":"xxx"
            s = s.replaceAll("(?i)((?:access_?token|refresh_?token|token)[\"']?\\s*[:=]\\s*[\"']?)"
                    + "([A-Za-z0-9_\\-.]{8})[A-Za-z0-9_\\-.]{12,}", "$1$2…");
            // 密码
            s = s.replaceAll("(?i)((?:password|passwd|pwd)[\"']?\\s*[:=]\\s*[\"']?)[^\\s\"',}&]+",
                    "$1***");
            // 手机号
            s = s.replaceAll("\\b(1[3-9]\\d)\\d{4}(\\d{4})\\b", "$1****$2");
            if (s.length() > 500) s = s.substring(0, 500) + "…";
        } catch (Exception ignore) { }
        return s;
    }

    // ---------------- 导出 ----------------

    /** 导出为文本（给用户看/复制） */
    public static String exportText(Context c) {
        StringBuilder sb = new StringBuilder();
        try {
            sb.append("轻跑 调试日志\n");
            sb.append("导出时间: ").append(fmt(System.currentTimeMillis())).append("\n");
            sb.append("版本: ").append(BuildInfo.version(c)).append("\n");
            sb.append("设备: ").append(android.os.Build.MANUFACTURER).append(" ")
              .append(android.os.Build.MODEL).append(" / Android ")
              .append(android.os.Build.VERSION.RELEASE).append("\n");
            sb.append("────────────────────────────\n");

            JSONArray arr = load(c);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                sb.append(fmt(o.optLong("t", 0))).append("  ")
                  .append(pad(o.optString("lv", ""))).append(" [")
                  .append(o.optString("tag", "")).append("] ")
                  .append(o.optString("m", "")).append("\n");
            }
            if (arr.length() == 0) sb.append("（暂无日志）\n");
        } catch (Exception e) {
            sb.append("导出失败: ").append(e.getMessage()).append("\n");
        }
        return sb.toString();
    }

    /** 导出为文件，返回路径；失败返回 null */
    public static String exportFile(Context c) {
        try {
            String text = exportText(c);
            File dir = new File(c.getExternalFilesDir(null) == null
                    ? c.getFilesDir() : c.getExternalFilesDir(null), "");
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "tricy-log-" + stamp() + ".txt");
            FileOutputStream fo = new FileOutputStream(f);
            OutputStreamWriter w = new OutputStreamWriter(fo, "UTF-8");
            w.write(text);
            w.close();
            fo.close();
            add(I, "Logger", "日志已导出: " + f.getAbsolutePath());
            return f.getAbsolutePath();
        } catch (Exception e) {
            add(E, "Logger", "导出失败: " + e.getMessage());
            return null;
        }
    }

    /** 导出到公共下载目录（用户能用文件管理器直接找到） */
    public static String exportToDownloads(Context c) {
        try {
            String text = exportText(c);
            File dir = new File(Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS), "");   // 直接放 Download 根目录
            if (!dir.exists() && !dir.mkdirs()) {
                // 没权限就退回私有目录
                return exportFile(c);
            }
            File f = new File(dir, "tricy-log-" + stamp() + ".txt");
            FileOutputStream fo = new FileOutputStream(f);
            OutputStreamWriter w = new OutputStreamWriter(fo, "UTF-8");
            w.write(text);
            w.close();
            fo.close();
            add(I, "Logger", "日志已导出到下载: " + f.getAbsolutePath());
            return f.getAbsolutePath();
        } catch (Exception e) {
            return exportFile(c);
        }
    }

    private static String fmt(long ms) {
        if (ms <= 0) return "--";
        return TS.format(new Date(ms));
    }

    private static String pad(String s) {
        if (s == null) s = "";
        while (s.length() < 5) s += " ";
        return s;
    }

    private static String stamp() {
        return new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
    }

    /** 取版本号（避免依赖 BuildConfig） */
    static final class BuildInfo {
        static String version(Context c) {
            try {
                return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "unknown";
            }
        }
    }
}