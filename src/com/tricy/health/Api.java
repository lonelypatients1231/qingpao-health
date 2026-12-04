package com.tricy.health;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * 华为运动健康云 数据客户端。
 *
 * 端点与请求体来自 astrbot_plugin_Tricy_huawei_health (MIT) 对
 * health.cloud.huawei.com/TrainingCamp 的实抓记录，这里从 Python 移植为 Java。
 *
 * 时间口径（移植时保留，别改）：
 *   - 活动记录列表：毫秒时间戳
 *   - GET /healthRecords（睡眠明细）：纳秒时间戳
 *   - 聚合统计 startDay/endDay：sampleSet 端点用数字 20261125，
 *     healthRecords 端点用字符串 "20261125"
 */
public final class Api {

    private static final String TAG = "TricyApi";

    static final String BASE =
        "https://hihealthbase-drcn.things.dbankcloud.cn/healthrunninggroup/v1";
    static final String CLIENT_ID = "106533743";
    static final String CLIENT_VER = "HealthKitRunningGroupPortal_6.26.4.200";

    static final String T_RESTING_HR = "com.huawei.instantaneous.resting_heart_rate";
    static final String T_SLEEP = "com.huawei.health.record.sleep";
    static final String T_STRESS = "com.huawei.instantaneous.stress";
    static final String T_WEIGHT = "com.huawei.instantaneous.body_weight";
    static final String F_HRV = "avgHrv";
    static final String[] STRATEGY = { "MAX", "MIN", "AVG", "COUNT" };

    public static class HttpError extends Exception {
        public final int code;
        public HttpError(int code, String msg) { super(msg); this.code = code; }
    }

    private Api() {}

    // ---------------- 会话续期（OAuth） ----------------

    /** 华为统一认证的 token 端点 */
    static final String OAUTH_TOKEN_URL = "https://oauth-login.cloud.huawei.com/oauth2/v3/token";

    /**
     * 用 refresh_token 换新的 access_token（标准 OAuth2 refresh grant）。
     *
     * 说明：两个参考开源项目都没做续期（只靠浏览器轮询拿 token），
     * 所以这里按华为 OAuth2 的公开规范构造。成功返回新 access_token，
     * 失败（端点不支持 / refresh_token 失效）返回 null，由调用方降级到 Cookie 方案。
     */
    public static String refreshAccessToken(String refreshToken) {
        if (refreshToken == null || refreshToken.length() < 10) return null;
        HttpURLConnection c = null;
        try {
            String form = "grant_type=refresh_token"
                    + "&client_id=" + URLEncoder.encode(CLIENT_ID, "UTF-8")
                    + "&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8");

            c = (HttpURLConnection) new URL(OAUTH_TOKEN_URL).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(12000);
            c.setReadTimeout(15000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            c.setRequestProperty("User-Agent", "Qingpao-Health/4.2 (Android)");
            byte[] b = form.getBytes("UTF-8");
            c.setFixedLengthStreamingMode(b.length);
            java.io.OutputStream os = c.getOutputStream();
            os.write(b);
            os.close();

            int code = c.getResponseCode();
            java.io.InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
            if (in == null) return null;
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            if (code >= 400) return null;

            JSONObject o = new JSONObject(bo.toString("UTF-8"));
            String at = o.optString("access_token", "");
            return (at.length() > 20) ? at : null;
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) try { c.disconnect(); } catch (Exception ignore) { }
        }
    }

    // ---------------- 基础 HTTP ----------------

    /** 发一次华为云 API 请求，返回响应体文本。401 用 HttpError(401) 上抛。 */
    static String call(String token, String method, String path,
                       String query, String body, int timeoutMs) throws Exception {
        String url = BASE + path;
        if (query != null && !query.isEmpty()) url += "?" + query;

        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod(method);
            c.setConnectTimeout(Math.min(timeoutMs, 15000));
            c.setReadTimeout(timeoutMs);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("x-client-id", CLIENT_ID);
            c.setRequestProperty("x-version", CLIENT_VER);
            c.setRequestProperty("Accept", "application/json, text/plain, */*");
            c.setRequestProperty("Origin", "https://health.cloud.huawei.com");
            c.setRequestProperty("Referer", "https://health.cloud.huawei.com/");
            if (body != null) {
                c.setRequestProperty("Content-Type", "application/json;charset=utf-8");
                byte[] b = body.getBytes("UTF-8");
                c.setFixedLengthStreamingMode(b.length);
                c.setDoOutput(true);
                OutputStream os = c.getOutputStream();
                os.write(b);
                os.close();
            }

            int tries = 0;
            int code;
            while (true) {
                code = c.getResponseCode();
                if ((code == 429 || code >= 500) && tries < 2) {
                    tries++;
                    String ra = c.getHeaderField("Retry-After");
                    long delay = 500L;
                    try { if (ra != null) delay = (long) (Math.min(Math.max(Float.parseFloat(ra), 0.5f), 10.0f) * 1000); }
                    catch (Exception ignore) { delay = 500L * tries; }
                    c.disconnect();
                    Thread.sleep(delay);
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setRequestMethod(method);
                    c.setConnectTimeout(Math.min(timeoutMs, 15000));
                    c.setReadTimeout(timeoutMs);
                    c.setRequestProperty("Authorization", "Bearer " + token);
                    c.setRequestProperty("x-client-id", CLIENT_ID);
                    c.setRequestProperty("x-version", CLIENT_VER);
                    c.setRequestProperty("Accept", "application/json, text/plain, */*");
                    c.setRequestProperty("Origin", "https://health.cloud.huawei.com");
                    c.setRequestProperty("Referer", "https://health.cloud.huawei.com/");
                    if (body != null) {
                        c.setRequestProperty("Content-Type", "application/json;charset=utf-8");
                        byte[] b = body.getBytes("UTF-8");
                        c.setFixedLengthStreamingMode(b.length);
                        c.setDoOutput(true);
                        OutputStream os = c.getOutputStream();
                        os.write(b);
                        os.close();
                    }
                    continue;
                }
                break;
            }

            InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
            String text = readAll(in);
            if (code == 401) throw new HttpError(401, "华为返回 401，登录态已失效");
            if (code >= 400) throw new HttpError(code, "HTTP " + code + ": " + clip(text));
            return text;
        } finally {
            c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        BufferedReader r = new BufferedReader(new InputStreamReader(in, "UTF-8"));
        StringBuilder sb = new StringBuilder(2048);
        char[] buf = new char[4096];
        int n;
        while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
        r.close();
        return sb.toString();
    }

    private static String clip(String s) {
        if (s == null) return "";
        return s.length() > 220 ? s.substring(0, 220) : s;
    }

    // ---------------- 日期窗口 ----------------

    /** 时区偏移，形如 +0800 / +08:00 / UTC / Z。 */
    static TimeZone tzOf(String tz) {
        if (tz == null || tz.isEmpty()) return TimeZone.getTimeZone("GMT+08:00");
        String t = tz.trim().toUpperCase(Locale.ROOT);
        if (t.equals("UTC") || t.equals("Z") || t.equals("GMT")) return TimeZone.getTimeZone("GMT");
        try {
            boolean neg = t.startsWith("-");
            String core = (t.startsWith("+") || t.startsWith("-")) ? t.substring(1) : t;
            core = core.replace(":", "");
            int h, m;
            if (core.length() == 4) {
                h = Integer.parseInt(core.substring(0, 2));
                m = Integer.parseInt(core.substring(2, 4));
            } else if (core.length() == 2) {
                h = Integer.parseInt(core);
                m = 0;
            } else {
                return TimeZone.getTimeZone("GMT+08:00");
            }
            int sec = (neg ? -1 : 1) * (h * 3600 + m * 60);
            return TimeZone.getTimeZone("GMT" + (sec >= 0 ? "+" : "-")
                + pad2(Math.abs(sec) / 3600) + ":" + pad2((Math.abs(sec) % 3600) / 60));
        } catch (Exception e) {
            return TimeZone.getTimeZone("GMT+08:00");
        }
    }

    private static String pad2(int v) { return v < 10 ? "0" + v : "" + v; }

    /** 返回 [startDay, endDay]，格式 YYYYMMDD 字符串。 */
    static String[] dayWindow(int days, TimeZone tz) {
        if (days < 1) days = 1;
        SimpleDateFormat f = new SimpleDateFormat("yyyyMMdd", Locale.ROOT);
        f.setTimeZone(tz);
        long now = System.currentTimeMillis();
        String end = f.format(new Date(now));
        long startMs = now - (days - 1L) * 86400000L;
        String start = f.format(new Date(startMs));
        return new String[] { start, end };
    }

    /** 历史天数 → 纳秒时间戳窗口（睡眠明细用）。 */
    private static long[] nsWindow(int days, TimeZone tz) {
        long now = System.currentTimeMillis();
        SimpleDateFormat day = new SimpleDateFormat("yyyyMMdd", Locale.ROOT);
        day.setTimeZone(tz);
        // 当日 00:00 作为上界，避免把今天未完成的记录算进去
        try {
            String today = day.format(new Date(now));
            Date d = day.parse(today);
            long startOfDay = d.getTime();
            long start = startOfDay - days * 86400000L;
            return new long[] { start * 1000000L, now * 1000000L };
        } catch (Exception e) {
            return new long[] { (now - days * 86400000L) * 1000000L, now * 1000000L };
        }
    }

    // ---------------- 统计请求体 ----------------

    private static JSONObject statsReq(String dataType, String s, String e, boolean numericDay,
                                        String[] fields) throws Exception {
        JSONObject o = new JSONObject();
        o.put("dataType", dataType);
        o.put("startDay", numericDay ? Long.parseLong(s) : s);
        o.put("endDay", numericDay ? Long.parseLong(e) : e);
        o.put("strategy", new JSONArray(STRATEGY));
        o.put("groupOption", "day");
        o.put("timeZone", "+0800");
        if (fields != null) o.put("fieldNames", new JSONArray(fields));
        return o;
    }

    private static String statsBody(String dataType, String s, String e, boolean numericDay,
                                    String[] fields) throws Exception {
        JSONObject req = statsReq(dataType, s, e, numericDay, fields);
        JSONObject body = new JSONObject();
        body.put("reqs", new JSONArray().put(req));
        body.put("groupReqs", new JSONArray().put(req));
        return body.toString();
    }

    /**
     * 解析 periodStatistics：{results:[{fieldName,statistics}],groupResults:[{groupStatistics:[...]}]}
     * → {overall:{field:{avg,max,...}}, daily:[{day, field:{...}}]}
     * 统计键统一小写。响应缺关键结构 = 华为改版，抛 HttpError(0)。
     */
    static JSONObject parseStats(String jsonText) throws Exception {
        JSONObject raw = new JSONObject(jsonText);
        JSONArray results = raw.optJSONArray("results");
        JSONArray groups = raw.optJSONArray("groupResults");

        if (results == null && groups == null) {
            JSONObject inner = raw.optJSONObject("data");
            if (inner != null && inner.length() > 0) return parseStats(inner.toString());
            if (raw.length() == 0 || raw.has("code")) {
                // 真的没数据
                JSONObject empty = new JSONObject();
                empty.put("overall", new JSONObject());
                empty.put("daily", new JSONArray());
                return empty;
            }
            throw new HttpError(0, "华为接口结构变了（缺少 results/groupResults）");
        }

        JSONObject overall = new JSONObject();
        if (results != null) {
            for (int i = 0; i < results.length(); i++) {
                JSONObject it = results.optJSONObject(i);
                if (it == null) continue;
                String fn = it.optString("fieldName", "");
                if (fn.isEmpty() || fn.equals("any")) continue;
                overall.put(fn, normStats(it.optJSONObject("statistics")));
            }
        }

        // 日期 → {field: stats}
        java.util.TreeMap<String, JSONObject> daily = new java.util.TreeMap<String, JSONObject>();
        if (groups != null) {
            for (int i = 0; i < groups.length(); i++) {
                JSONObject g = groups.optJSONObject(i);
                if (g == null) continue;
                JSONArray rows = g.optJSONArray("groupStatistics");
                if (rows == null) continue;
                for (int j = 0; j < rows.length(); j++) {
                    JSONObject it = rows.optJSONObject(j);
                    if (it == null) continue;
                    String day = fmtDay(it.opt("startDay"));
                    String fn = it.optString("fieldName", "");
                    if (day.isEmpty()) continue;
                    if (fn.isEmpty() || fn.equals("any")) continue;
                    JSONObject slot = daily.get(day);
                    if (slot == null) { slot = new JSONObject(); daily.put(day, slot); }
                    slot.put(fn, normStats(it.optJSONObject("statistics")));
                }
            }
        }

        JSONArray arr = new JSONArray();
        for (java.util.Map.Entry<String, JSONObject> en : daily.entrySet()) {
            JSONObject row = new JSONObject();
            row.put("day", en.getKey());
            JSONObject v = en.getValue();
            java.util.Iterator<String> keys = v.keys();
            while (keys.hasNext()) { String k = keys.next(); row.put(k, v.opt(k)); }
            arr.put(row);
        }
        JSONObject out = new JSONObject();
        out.put("overall", overall);
        out.put("daily", arr);
        return out;
    }

    private static JSONObject normStats(JSONObject st) {
        JSONObject o = new JSONObject();
        if (st == null) return o;
        java.util.Iterator<String> it = st.keys();
        while (it.hasNext()) {
            String k = it.next();
            try { o.put(k.toLowerCase(Locale.ROOT), st.opt(k)); }
            catch (Exception ignore) { }
        }
        return o;
    }

    private static String fmtDay(Object v) {
        if (v == null || v == JSONObject.NULL) return "";
        String s = String.valueOf(v);
        if (s.length() >= 8) {
            try {
                long n = Long.parseLong(s.substring(0, 8));
                return String.valueOf(n);
            } catch (Exception ignore) { }
        }
        return "";
    }

    // ---------------- 数据项 ----------------

    public static JSONObject restingHeartRate(String token, int days, String tz) throws Exception {
        String[] w = dayWindow(days, tzOf(tz));
        String body = statsBody(T_RESTING_HR, w[0], w[1], true, null);
        return parseStats(call(token, "POST", "/sampleSet/periodStatistics:calculate", null, body, 30000));
    }

    static final String T_STEPS = "com.huawei.continuous.steps.total";
    static final String T_CALORIES = "com.huawei.continuous.calories.burnt.total";
    static final String T_DISTANCE = "com.huawei.continuous.distance.total";
    static final String T_HR_STAT = "com.huawei.continuous.heart_rate.statistics";

    /** 每日步数（continuous.* 属 healthRecords 族，走 healthRecords 统计端点） */
    public static JSONObject dailySteps(String token, int days, String tz) throws Exception {
        return healthRecStats(token, T_STEPS, days, tz, null);
    }

    /** 每日活动消耗（千卡） */
    public static JSONObject dailyCalories(String token, int days, String tz) throws Exception {
        return healthRecStats(token, T_CALORIES, days, tz, null);
    }

    /** 每日活动距离（米） */
    public static JSONObject dailyDistance(String token, int days, String tz) throws Exception {
        return healthRecStats(token, T_DISTANCE, days, tz, null);
    }

    /** 全天心率统计（含最高/最低） */
    public static JSONObject dailyHeartRate(String token, int days, String tz) throws Exception {
        return healthRecStats(token, T_HR_STAT, days, tz, null);
    }

    /**
     * healthRecords 族按天统计（startDay/endDay 用 YYYYMMDD 字符串）。
     * sampleSet 端点只适用于 instantaneous.* 的瞬时采样（如静息心率），
     * continuous.* 用 sampleSet 会返回空 —— 这正是「今日活动」卡片不显示的根因。
     */
    private static JSONObject healthRecStats(String token, String dataType, int days,
                                             String tz, String[] fields) throws Exception {
        String[] w = dayWindow(days, tzOf(tz));
        String body = statsBody(dataType, w[0], w[1], false, fields);
        return parseStats(call(token, "POST", "/healthRecords/periodStatistics:calculate", null, body, 30000));
    }

    public static JSONObject hrvStats(String token, int days, String tz) throws Exception {
        String[] w = dayWindow(days, tzOf(tz));
        String body = statsBody(T_SLEEP, w[0], w[1], false, new String[] { F_HRV });
        return parseStats(call(token, "POST", "/healthRecords/periodStatistics:calculate", null, body, 30000));
    }

    public static JSONArray sleepRecords(String token, int days, String tz) throws Exception {
        long[] win = nsWindow(days, tzOf(tz));
        String q = "dataType=" + URLEncoder.encode(T_SLEEP, "UTF-8")
            + "&startTime=" + win[0] + "&endTime=" + win[1];
        String text = call(token, "GET", "/healthRecords", q, null, 30000);
        try {
            JSONObject o = new JSONObject(text);
            JSONArray recs = o.optJSONArray("healthRecords");
            if (recs != null) return recs;
            // 真的没记录
            if (o.length() <= 2) return new JSONArray();
            throw new HttpError(0, "华为接口结构变了（缺少 healthRecords）");
        } catch (org.json.JSONException e) {
            // 有些账号直接返回数组
            return new JSONArray(text);
        }
    }

    public static JSONArray activities(String token, int days, int limit) throws Exception {
        long now = System.currentTimeMillis();
        JSONObject body = new JSONObject();
        body.put("startTime", now - days * 86400000L);
        body.put("endTime", now);
        body.put("limit", Math.max(1, Math.min(limit, 99)));
        body.put("filterList", new JSONArray());
        body.put("order", "endTimeDesc");
        String text = call(token, "POST", "/activityRecord:query", null, body.toString(), 30000);
        return parseList(text, "activityRecord:query", "activityRecords", "records", "list");
    }

    /**
     * 解析「列表型」响应。移植源码 looks_like_legit_empty 的判据：
     *   1) 期望键存在且为 null / [];
     *   2) total/count/totalCount… 为 0；
     *   3) 纯信封响应（只有 code/message/pageNo 之类，且没有非空负载）。
     * 三种都算「真的没数据」→ 返回空列表；否则抛 SchemaDrift 让上层看见。
     * 这一条是 SchemaDrift 的反面：判宽了会把改版说成"没数据"，
     * 判严了会把"真的没数据"说成"插件坏了"。
     */
    static JSONArray parseList(String text, String where, String... keys) throws Exception {
        if (text == null || text.trim().isEmpty()) return new JSONArray();
        String t = text.trim();
        if (t.startsWith("[")) return new JSONArray(t);

        JSONObject o;
        try { o = new JSONObject(t); }
        catch (Exception e) { throw new HttpError(0, where + " 响应不是 JSON"); }

        for (String k : keys) {
            if (o.has(k) && (o.isNull(k))) return new JSONArray();
            JSONArray a = o.optJSONArray(k);
            if (a != null) return a;
        }
        if (legitEmpty(o)) return new JSONArray();

        // 有些端点把负载再包一层 {"code":0,"data":{...}}；先剥掉再判
        for (String nest : new String[] { "data", "result", "ret" }) {
            JSONArray outer = o.optJSONArray(nest);
            if (outer != null) return outer;
            JSONObject in = o.optJSONObject(nest);
            if (in != null) {
                for (String k : keys) {
                    // 注意：org.json 的 isNull 对「不存在的键」也返回 true！
                    // 必须先 has(k)，否则缺键会被误判成合法空（正是要抓的结构变化）。
                    if (in.has(k) && in.isNull(k)) return new JSONArray();
                    JSONArray a = in.optJSONArray(k);
                    if (a != null) return a;
                }
                if (legitEmpty(in)) return new JSONArray();
            }
        }
        // 兜底：键名被华为改过时，扫描所有非空数组，元素长运动记录的样子就用它
        JSONArray guessed = guessActivityList(o);
        if (guessed != null) return guessed;

        throw new HttpError(0, where + " 响应缺少 " + keys[0] + "，实际键=" + head(o));
    }

    /** 扫描顶层/一层 data 里的数组：元素是含 startTime/endTime 的对象 → 视为运动记录。 */
    private static JSONArray guessActivityList(JSONObject o) {
        JSONArray any = scanArrays(o);
        if (any != null) return any;
        for (String nest : new String[] { "data", "result", "ret" }) {
            JSONObject in = o.optJSONObject(nest);
            if (in != null) {
                any = scanArrays(in);
                if (any != null) return any;
            }
        }
        return null;
    }

    private static JSONArray scanArrays(JSONObject o) {
        java.util.Iterator<String> it = o.keys();
        while (it.hasNext()) {
            JSONArray a = o.optJSONArray(it.next());
            if (a == null || a.length() == 0) continue;
            Object first = a.opt(0);
            if (!(first instanceof JSONObject)) continue;
            JSONObject f = (JSONObject) first;
            boolean time = false;
            for (String t : new String[] { "startTime", "endTime", "start_time", "end_time" }) {
                if (f.has(t) && !f.isNull(t)) { time = true; break; }
            }
            if (time) return a;
        }
        return null;
    }

    private static String head(JSONObject o) {
        java.util.Iterator<String> it = o.keys();
        StringBuilder sb = new StringBuilder("[");
        int n = 0;
        while (it.hasNext() && n++ < 8) { if (n > 1) sb.append(", "); sb.append(it.next()); }
        return sb.append(']').toString();
    }

    private static final String[] EMPTY_HINTS = {
        "total", "count", "totalCount", "totalNum", "size", "recordCount"
    };
    private static final String[] ENVELOPE_KEYS = {
        "code", "message", "msg", "success", "status", "hasMore", "pageNo", "pageNum",
        "pageSize", "total", "count", "totalCount", "totalNum", "size", "recordCount",
        "data", "result", "ret", "timestamp", "traceId"
    };

    private static boolean legitEmpty(JSONObject o) {
        if (o.length() == 0) return true;
        for (String h : EMPTY_HINTS) {
            if (!o.has(h)) continue;
            Object v = o.opt(h);
            if (v == null || v == JSONObject.NULL) return true;
            if (v instanceof Number && ((Number) v).doubleValue() == 0) return true;
            if (v instanceof String && "0".equals(((String) v).trim())) return true;
        }
        // 纯信封：键全在白名单里，且没有非空的 list / dict 负载
        java.util.Iterator<String> it = o.keys();
        while (it.hasNext()) {
            String k = it.next();
            if (!inArray(ENVELOPE_KEYS, k)) return false;
        }
        java.util.Iterator<String> it2 = o.keys();
        while (it2.hasNext()) {
            String k = it2.next();
            Object v = o.opt(k);
            if (v instanceof JSONArray && ((JSONArray) v).length() > 0) return false;
            if (v instanceof JSONObject && ((JSONObject) v).length() > 0) return false;
        }
        return true;
    }

    private static boolean inArray(String[] arr, String k) {
        for (String a : arr) if (a.equals(k)) return true;
        return false;
    }

    /**
     * 单次运动详情（心率/步频/位置等高频采样点）。
     * POST /activityRecord:detail  —— 请求体见华为 TrainingCamp 前端实抓：
     *   {startTime, endTime, activityType, detailDataType:[], highFreqDetailsPreferred:true}
     * 响应顶层是 list，每项 {details:[{samplePoints:[{startTime, dataTypeName, value[]}]}]}
     * 注意 samplePoints 的时间是**纳秒**。
     */
    /**
     * 单次运动详情（心率/步频/速度/海拔等高频采样）。
     *
     * 端点不固定：社区项目（huawei-training-camp-mcp-connector）实测用的是
     * **同一个 /activityRecord:query** 换个 payload；也有资料用 /activityRecord:detail。
     * 所以这里按候选顺序试，谁先返回采样点就用谁。
     *
     * 请求体关键字段：
     *   startTime/endTime  —— 记录自身的**毫秒**时间戳（逐字回传，不换算）
     *   activityType       —— 字符串
     *   detailDataType     —— 要哪些采样类型；空数组时华为可能不返回任何采样
     * 响应：顶层 list，每项 {details:[{samplePoints:[{startTime(纳秒), dataTypeName, value[]}]}]}
     */
    static final String[] DETAIL_TYPES = {
        "com.huawei.instantaneous.exercise_heart_rate",
        "com.huawei.recovery_heart_rate",
        "com.huawei.instantaneous.speed",
        "com.huawei.instantaneous.steps.rate",
        "com.huawei.instantaneous.altitude",
        "com.huawei.instantaneous.calories",
        "com.huawei.continuous.run.posture",
        "com.huawei.analog_power",
        "com.huawei.instantaneous.location.sample"
    };

    public static JSONArray activityDetail(String token, long startMs, long endMs,
                                           int activityType) throws Exception {
        JSONObject body = new JSONObject();
        body.put("startTime", String.valueOf(startMs));
        body.put("endTime", String.valueOf(endMs));
        body.put("activityType", String.valueOf(activityType));
        JSONArray types = new JSONArray();
        for (String t : DETAIL_TYPES) types.put(t);
        body.put("detailDataType", types);
        body.put("highFreqDetailsPreferred", true);

        // 候选端点：先 detail，再 query（社区实测 query 也能返回采样）
        String[] paths = { "/activityRecord:detail", "/activityRecord:query" };
        Exception last = null;
        for (String path : paths) {
            try {
                String text = call(token, "POST", path, null, body.toString(), 40000);
                if (text == null || text.trim().isEmpty()) continue;
                JSONArray arr = parseList(text, path, "activityDetails", "details", "activityRecords");
                if (arr.length() > 0) return arr;
            } catch (Exception e) {
                last = e;
            }
        }
        if (last != null) throw last;
        return new JSONArray();
    }

    /**
     * 全天心率采样（GET /healthRecords，纳秒窗口）。
     *
     * 华为网页端训练营并没有「全天心率曲线」页面，这个端点是为同一
     * /healthRecords 家族尝试心率数据类型；拿不到就返回空数组，
     * 上层如实显示「云端未提供全天心率」。
     */
    static final String[] HR_DATA_TYPES = {
        "com.huawei.instantaneous.heart_rate",
        "com.huawei.continuous.heart_rate",
        "com.huawei.health.record.heart_rate"
    };

    /**
     * 睡眠分期片段（时间线）：GET /healthRecords + subDataType=com.huawei.continuous.sleep.fragment
     * 返回每条睡眠记录的分段（深睡/浅睡/REM/清醒），用于画真正的睡眠阶段图。
     * 时间口径：纳秒。
     */
    public static JSONArray sleepFragments(String token, long startMs, long endMs) throws Exception {
        long sNs = startMs * 1000000L;
        long eNs = endMs * 1000000L;
        String q = "dataType=" + URLEncoder.encode("com.huawei.health.record.sleep", "UTF-8")
            + "&subDataType=" + URLEncoder.encode("com.huawei.continuous.sleep.fragment", "UTF-8")
            + "&startTime=" + sNs + "&endTime=" + eNs;
        try {
            String text = call(token, "GET", "/healthRecords", q, null, 30000);
            if (text == null || text.trim().isEmpty()) return new JSONArray();
            return parseList(text, "GET /healthRecords(sleep.fragment)", "healthRecords", "records", "list");
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static JSONArray heartRateDay(String token, long startMs, long endMs) throws Exception {
        long sNs = startMs * 1000000L;
        long eNs = endMs * 1000000L;
        for (String dt : HR_DATA_TYPES) {
            try {
                String q = "dataType=" + URLEncoder.encode(dt, "UTF-8")
                    + "&startTime=" + sNs + "&endTime=" + eNs;
                String text = call(token, "GET", "/healthRecords", q, null, 30000);
                if (text == null || text.trim().isEmpty()) continue;
                JSONArray arr = parseList(text, "GET /healthRecords(hr)", "healthRecords", "records", "list");
                if (arr.length() > 0) return arr;
            } catch (Exception ignore) {
                // 换下一个数据类型
            }
        }
        return new JSONArray();
    }

    public static JSONObject athleticPerformance(String token, String tz) throws Exception {
        String text = call(token, "GET", "/athleticPerformance/latest",
            "timeZone=" + URLEncoder.encode(normalizeTz(tz), "UTF-8"), null, 30000);
        return new JSONObject(text);
    }

    public static JSONArray personalBests(String token, String type) throws Exception {
        String text = call(token, "GET", "/sportReports",
            "activityType=" + URLEncoder.encode(type, "UTF-8"), null, 30000);
        JSONObject o = new JSONObject(text);
        for (String k : new String[] { "sportReports", "records", "list" }) {
            JSONArray a = o.optJSONArray(k);
            if (a != null) return a;
        }
        return new JSONArray();
    }

    public static JSONObject stressStats(String token, int days, String tz) throws Exception {
        String[] w = dayWindow(days, tzOf(tz));
        String body = statsBody(T_STRESS, w[0], w[1], true, null);
        return parseStats(call(token, "POST", "/sampleSet/periodStatistics:calculate", null, body, 30000));
    }

    public static JSONObject bodyWeight(String token, int days, String tz) throws Exception {
        String[] w = dayWindow(days, tzOf(tz));
        String body = statsBody(T_WEIGHT, w[0], w[1], true, null);
        return parseStats(call(token, "POST", "/sampleSet/periodStatistics:calculate", null, body, 30000));
    }

    public static JSONObject heartRateZones(String token) throws Exception {
        String text = call(token, "GET", "/sampleConfigs", "type=9002&id=900200028", null, 30000);
        JSONObject raw = new JSONObject(text);
        JSONArray configs = raw.optJSONArray("sampleConfigs");
        if (configs == null) {
            if (raw.length() <= 1) return new JSONObject();
            throw new HttpError(0, "华为接口结构变了（缺少 sampleConfigs）");
        }
        for (int i = 0; i < configs.length(); i++) {
            JSONObject item = configs.optJSONObject(i);
            if (item == null) continue;
            Object cfg = item.opt("configData");
            JSONObject data;
            if (cfg instanceof JSONObject) data = (JSONObject) cfg;
            else {
                try { data = new JSONObject(String.valueOf(cfg)); }
                catch (Exception e) { continue; }
            }
            JSONObject hr = data.optJSONObject("mOtherHeartRateData");
            if (hr == null || hr.length() == 0) continue;
            JSONObject z = new JSONObject();
            z.put("rest", opt(hr, "mRestHeartRate"));
            z.put("max", opt(hr, "mMaxThreshold"));
            z.put("warm_up", opt(hr, "mWarmUpThreshold"));
            z.put("fat_burn", opt(hr, "mFatBurnThreshold"));
            z.put("aerobic_base", opt(hr, "mAerobicBaseThreshold"));
            z.put("aerobic", opt(hr, "mAerobicThreshold"));
            z.put("aerobic_advance", opt(hr, "mAerobicAdvanceThreshold"));
            z.put("lactic_acid", opt(hr, "mLacticAcidThreshold"));
            // 源码注释：mAnaerobicThreshold 实为「无氧基础」、mAnaerobicBaseThreshold 为「无氧耐力」
            z.put("anaerobic_base", opt(hr, "mAnaerobicThreshold"));
            z.put("anaerobic", opt(hr, "mAnaerobicBaseThreshold"));
            z.put("anaerobic_advance", opt(hr, "mAnaerobicAdvanceThreshold"));
            return z;
        }
        return new JSONObject();
    }

    private static Object opt(JSONObject o, String k) {
        Object v = o.opt(k);
        return (v == null || v == JSONObject.NULL) ? null : v;
    }

    static String normalizeTz(String tz) {
        if (tz == null || tz.isEmpty()) return "+0800";
        String t = tz.trim();
        if (t.equalsIgnoreCase("UTC") || t.equals("Z")) return "+0000";
        if (t.equals("+08:00")) return "+0800";
        return t;
    }

    // ---------------- 总览（一次拉齐，后台串行） ----------------

    /**
     * 逐项拉取总览数据。任何单项失败只在该项里放 {"error": "..."}，
     * 不让整批失败；token 失效（401）会立刻抛出让上层重新登录。
     */
    public static JSONObject overview(String token, String tz, int days) {
        JSONObject out = new JSONObject();
        String[] keys = { "heart", "sleep", "hrv", "stress", "weight", "zones",
                          "perf", "pb", "acts",
                          "steps", "calories", "distance", "hrstat" };
        for (String k : keys) {
            try {
                Object v;
                if (k.equals("heart")) v = restingHeartRate(token, days, tz);
                else if (k.equals("sleep")) v = sleepRecords(token, days, tz);
                else if (k.equals("hrv")) v = hrvStats(token, days, tz);
                else if (k.equals("stress")) v = stressStats(token, days, tz);
                else if (k.equals("weight")) v = bodyWeight(token, 365, tz);
                else if (k.equals("zones")) v = heartRateZones(token);
                else if (k.equals("perf")) v = athleticPerformance(token, tz);
                else if (k.equals("pb")) v = personalBests(token, "running");
                else if (k.equals("steps")) v = dailySteps(token, days, tz);
                else if (k.equals("calories")) v = dailyCalories(token, days, tz);
                else if (k.equals("distance")) v = dailyDistance(token, days, tz);
                else if (k.equals("hrstat")) v = dailyHeartRate(token, days, tz);
                else v = activities(token, days, 30);
                try { out.put(k, v); } catch (Exception ignore) { }
            } catch (HttpError he) {
                if (he.code == 401) throw new RuntimeException("AUTH_EXPIRED");
                try { out.put(k, errObj(he.getMessage())); } catch (Exception ignore) { }
            } catch (Exception e) {
                String m = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                if (m.contains("AUTH_EXPIRED")) throw new RuntimeException("AUTH_EXPIRED");
                Log.w(TAG, "overview[" + k + "] failed: " + m);
                try { out.put(k, errObj(m)); } catch (Exception ignore) { }
            }
        }
        return out;
    }

    private static JSONObject errObj(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("error", msg == null ? "未知错误" : msg); }
        catch (Exception ignore) { }
        return o;
    }
}
