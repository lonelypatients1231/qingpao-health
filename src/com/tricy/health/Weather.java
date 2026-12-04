package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/**
 * 天气：用 open-meteo（免费、无需 API Key、无需登录）。
 *
 * 两步：
 *   1) 城市名 → 经纬度：https://geocoding-api.open-meteo.com/v1/search
 *   2) 经纬度 → 当前天气 + 今日最高最低降水概率：https://api.open-meteo.com/v1/forecast
 *
 * 给 AI 排训练用：下雨/大风/高温高湿都会影响安排。
 */
public final class Weather {

    private Weather() {}

    /** WMO 天气代码 → 中文 */
    static String codeText(int code) {
        if (code == 0) return "晴";
        if (code == 1) return "大部晴朗";
        if (code == 2) return "多云";
        if (code == 3) return "阴";
        if (code == 45 || code == 48) return "雾";
        if (code >= 51 && code <= 55) return "毛毛雨";
        if (code == 56 || code == 57) return "冻雨";
        if (code >= 61 && code <= 65) return code == 65 ? "大雨" : "小雨";
        if (code == 66 || code == 67) return "冻雨";
        if (code >= 71 && code <= 77) return "雪";
        if (code >= 80 && code <= 82) return code == 82 ? "强阵雨" : "阵雨";
        if (code == 85 || code == 86) return "阵雪";
        if (code >= 95) return "雷阵雨";
        return "未知";
    }

    /** 适不适合户外跑步的简单判断 */
    static String advice(double temp, int code, double wind, int precip) {
        return advice(temp, code, wind, precip, "");
    }

    static String advice(double temp, int code, double wind, int precip, String text) {
        if (text != null && (text.contains("霾") || text.contains("烟") || text.contains("浮尘"))) {
            return "空气差，建议室内运动或戴防护口罩短时活动";
        }
        if (code >= 95) return "雷雨，别出门跑，改室内";
        if (code >= 61 && code <= 67) return "有雨，建议室内或改快走/跑步机";
        if (code >= 80 && code <= 82) return "阵雨，注意时间段";
        if (wind >= 30) return "风大，注意迎风段耗时";
        if (temp >= 32) return "高温，避开正午、注意补水";
        if (temp <= 0) return "低温，注意保暖与热身时间";
        if (precip >= 60) return "降水概率高，备好室内方案";
        return "适合户外运动";
    }

    private static String get(String url, int timeoutMs) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod("GET");
            c.setConnectTimeout(8000);
            c.setReadTimeout(timeoutMs);
            c.setRequestProperty("User-Agent", "Qingpao-Health/3.2 (Android)");
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
            if (in == null) return "";
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            return bo.toString("UTF-8");
        } finally {
            c.disconnect();
        }
    }

    /** 查询城市天气：优先 open-meteo，失败自动降级 wttr.in */
    public static JSONObject fetch(String city) throws Exception {
        if (city == null || city.trim().isEmpty()) throw new Exception("还没设置城市");
        Exception firstErr = null;
        try {
            return fetchOpenMeteo(city);
        } catch (Exception e) {
            firstErr = e;
        }
        try {
            return fetchWttr(city);
        } catch (Exception e2) {
            throw new Exception("两个天气源都失败（open-meteo：" + firstErr.getMessage()
                    + "；wttr.in：" + e2.getMessage() + "）");
        }
    }

    /** WWO 天气代码 → 中文（wttr.in 用这套） */
    static String wwoText(int c) {
        if (c == 113) return "晴";
        if (c == 116) return "多云";
        if (c == 119 || c == 122) return "阴";
        if (c == 143) return "薄雾";
        if (c == 149) return "烟霾";
        if (c == 248 || c == 260) return "雾";
        if (c == 200) return "雷阵雨";
        if (c == 227 || c == 230) return "吹雪";
        if (c >= 176 && c <= 185) return "零星小雨";
        if (c == 263 || c == 266 || c == 293 || c == 296) return "小雨";
        if (c == 299 || c == 302) return "中雨";
        if (c == 305 || c == 308) return "大雨";
        if (c == 311 || c == 314) return "冻雨";
        if (c == 317 || c == 320) return "雨夹雪";
        if (c >= 323 && c <= 338) return "雪";
        if (c == 350 || (c >= 374 && c <= 377)) return "冰粒";
        if (c == 353) return "小阵雨";
        if (c == 356 || c == 359) return "强阵雨";
        if (c >= 362 && c <= 365) return "阵雨夹雪";
        if (c >= 368 && c <= 371) return "阵雪";
        if (c >= 386 && c <= 395) return "雷暴";
        return "未知";
    }

    /** 从英文描述推断天气代码（wttr 有时不给 weatherCode） */
    static int codeFromDesc(String d) {
        if (d == null) return 3;
        String s = d.toLowerCase();
        if (s.contains("thunder") || s.contains("storm")) return 95;
        if (s.contains("blizzard") || s.contains("snow")) return 73;
        if (s.contains("sleet") || s.contains("freezing")) return 66;
        if (s.contains("torrential") || s.contains("heavy rain")) return 65;
        if (s.contains("moderate rain")) return 63;
        if (s.contains("light rain") || s.contains("drizzle")
                || s.contains("patchy rain") || s.contains("rain")) return 61;
        if (s.contains("fog") || s.contains("mist")) return 45;
        if (s.contains("haze") || s.contains("smoke") || s.contains("dust")) return 45;
        if (s.contains("overcast")) return 3;
        if (s.contains("cloudy") || s.contains("partly")) return 2;
        if (s.contains("sunny") || s.contains("clear")) return 0;
        return 3;
    }

    /** 英文描述 → 中文 */
    static String descText(String d) {
        if (d == null) return "未知";
        String s = d.toLowerCase();
        if (s.contains("thundery") || s.contains("thunder")) return "雷阵雨";
        if (s.contains("blizzard")) return "暴雪";
        if (s.contains("heavy snow")) return "大雪";
        if (s.contains("moderate snow")) return "中雪";
        if (s.contains("light snow") || s.contains("snow")) return "小雪";
        if (s.contains("sleet") || s.contains("ice pellets")) return "雨夹雪";
        if (s.contains("freezing")) return "冻雨";
        if (s.contains("torrential")) return "暴雨";
        if (s.contains("heavy rain")) return "大雨";
        if (s.contains("moderate rain")) return "中雨";
        if (s.contains("light rain") || s.contains("patchy light rain")) return "小雨";
        if (s.contains("rain shower")) return "阵雨";
        if (s.contains("drizzle")) return "毛毛雨";
        if (s.contains("patchy rain") || s.contains("rain")) return "零星小雨";
        if (s.contains("smoky haze") || s.contains("smoke")) return "烟霾";
        if (s.contains("haze")) return "霾";
        if (s.contains("dust")) return "浮尘";
        if (s.contains("freezing fog")) return "冻雾";
        if (s.contains("fog")) return "雾";
        if (s.contains("mist")) return "薄雾";
        if (s.contains("overcast")) return "阴";
        if (s.contains("partly cloudy")) return "多云";
        if (s.contains("cloudy")) return "阴";
        if (s.contains("sunny") || s.contains("clear")) return "晴";
        return "多云";
    }

    /** 降级源：wttr.in（无需 key，支持中文城市名） */
    static JSONObject fetchWttr(String city) throws Exception {
        String q = URLEncoder.encode(city.trim(), "UTF-8");
        String url = "https://wttr.in/" + q + "?format=j1&lang=zh";
        JSONObject o = new JSONObject(get(url, 20000));
        return parseWttr(o, city.trim());
    }

    /** 解析 wttr.in 的 j1 JSON；fallbackCity 为空时用 nearest_area 反查城市名 */
    static JSONObject parseWttr(JSONObject o, String fallbackCity) throws Exception {
        JSONArray curArr = o.optJSONArray("current_condition");
        if (curArr == null || curArr.length() == 0) throw new Exception("wttr 无当前天气");
        JSONObject cur = curArr.getJSONObject(0);

        double temp = num(cur, "temp_C");
        double feels = num(cur, "FeelsLikeC");
        int humidity = (int) num(cur, "humidity");
        double wind = num(cur, "windspeedKmph");
        double precipMm = num(cur, "precipMM");
        int wwoCode = (int) num(cur, "weatherCode");
        String enDesc = "";
        JSONArray wd = cur.optJSONArray("weatherDesc");
        if (wd != null && wd.length() > 0) {
            enDesc = wd.optJSONObject(0) != null ? wd.optJSONObject(0).optString("value", "") : "";
        }
        if (wwoCode <= 0) wwoCode = 0;   // 稍后用描述兜底

        double tMax = temp, tMin = temp;
        int precipProb = 0;
        JSONArray days = o.optJSONArray("weather");
        if (days != null && days.length() > 0) {
            JSONObject d0 = days.getJSONObject(0);
            tMax = num(d0, "maxtempC");
            tMin = num(d0, "mintempC");
            JSONArray hourly = d0.optJSONArray("hourly");
            if (hourly != null) {
                for (int i = 0; i < hourly.length(); i++) {
                    int cp = (int) num(hourly.getJSONObject(i), "chanceofrain");
                    if (cp > precipProb) precipProb = cp;
                }
            }
        }

        String cityName = fallbackCity;
        if (cityName == null || cityName.isEmpty()) {
            try {
                JSONArray na = o.optJSONArray("nearest_area");
                if (na != null && na.length() > 0) {
                    JSONObject a0 = na.getJSONObject(0);
                    JSONArray an = a0.optJSONArray("areaName");
                    String nm = (an != null && an.length() > 0)
                        ? an.getJSONObject(0).optString("value", "") : "";
                    JSONArray rg = a0.optJSONArray("region");
                    String reg = (rg != null && rg.length() > 0)
                        ? rg.getJSONObject(0).optString("value", "") : "";
                    if (!nm.isEmpty()) cityName = reg.isEmpty() || reg.equals(nm) ? nm : (nm + " " + reg);
                }
            } catch (Exception ignore) { }
        }
        if (cityName == null || cityName.isEmpty()) cityName = "当前位置";

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("city", cityName);
        out.put("temp", round1(temp));
        out.put("feels", round1(feels));
        out.put("humidity", humidity);
        out.put("wind", round1(wind));
        out.put("precipMm", round1(precipMm));
        out.put("precipProb", precipProb);
        int mapped = (wwoCode > 0) ? mapWwo(wwoCode) : codeFromDesc(enDesc);
        // 码表没覆盖的新代码（如 149 烟霾）：回退到英文描述翻译
        String zhText = (wwoCode > 0) ? wwoText(wwoCode) : descText(enDesc);
        if ("未知".equals(zhText)) {
            zhText = descText(enDesc);
            if (zhText == null || zhText.isEmpty()) zhText = "多云";
            mapped = codeFromDesc(enDesc);
        }
        out.put("code", mapped);
        out.put("text", zhText);
        out.put("tMax", round1(tMax));
        out.put("tMin", round1(tMin));
        out.put("advice", advice(temp, mapped, wind, precipProb, zhText));
        out.put("source", "wttr.in");
        out.put("at", System.currentTimeMillis());
        return out;
    }

    /** WWO 码 → 近似 WMO 码（用于 advice 判断，覆盖全量 WWO 码） */
    static int mapWwo(int c) {
        if (c == 113) return 0;                       // 晴
        if (c == 116) return 2;                       // 多云
        if (c == 119 || c == 122) return 3;           // 阴
        if (c >= 143 && c <= 149) return 45;          // 雾/霾/烟
        if (c == 248 || c == 260) return 45;          // 雾
        if (c == 200) return 95;                      // 雷暴
        if (c >= 176 && c <= 185) return 61;          // 零星雨/冻雨
        if (c >= 227 && c <= 230) return 73;          // 吹雪
        if (c == 263 || c == 266) return 61;          // 毛毛雨
        if (c >= 281 && c <= 284) return 66;          // 冻雨
        if (c >= 293 && c <= 296) return 61;          // 小雨
        if (c == 299 || c == 302) return 63;          // 中雨
        if (c == 305 || c == 308) return 65;          // 大雨
        if (c >= 311 && c <= 314) return 66;          // 冻雨
        if (c == 317 || c == 320) return 66;          // 雨夹雪
        if (c >= 323 && c <= 338) return 73;          // 雪
        if (c == 350) return 73;                      // 冰粒
        if (c >= 353 && c <= 359) return 80;          // 阵雨
        if (c >= 362 && c <= 365) return 66;          // 阵雨夹雪
        if (c >= 368 && c <= 371) return 73;          // 阵雪
        if (c >= 374 && c <= 377) return 73;          // 冰粒
        if (c >= 386 && c <= 395) return 95;          // 雷暴
        return 3;
    }

    static double num(JSONObject o, String k) {
        try { return o.optDouble(k, 0); } catch (Exception e) { return 0; }
    }
    static double round1(double v) { return Math.round(v * 10) / 10.0; }

    /** 按坐标取天气：wttr 支持 "lat,lon" 且能反查城市名；失败退 open-meteo */
    public static JSONObject fetchByCoords(double lat, double lon) throws Exception {
        Exception firstErr = null;
        try {
            String url = "https://wttr.in/" + lat + "," + lon + "?format=j1&lang=zh";
            JSONObject o = new JSONObject(get(url, 20000));
            return parseWttr(o, null);
        } catch (Exception e) {
            firstErr = e;
        }
        try {
            return openMeteoForecast(lat, lon, "当前位置");
        } catch (Exception e2) {
            throw new Exception("坐标天气获取失败（wttr：" + firstErr.getMessage()
                + "；open-meteo：" + e2.getMessage() + "）");
        }
    }

    /** 主源：open-meteo */
    static JSONObject fetchOpenMeteo(String city) throws Exception {
        String q = URLEncoder.encode(city.trim(), "UTF-8");

        // 1) 地理编码
        String geoUrl = "https://geocoding-api.open-meteo.com/v1/search?name=" + q
                + "&count=1&language=zh&format=json";
        JSONObject geo = new JSONObject(get(geoUrl, 12000));
        JSONArray results = geo.optJSONArray("results");
        if (results == null || results.length() == 0) throw new Exception("找不到城市：" + city);
        JSONObject g0 = results.getJSONObject(0);
        double lat = g0.getDouble("latitude"), lon = g0.getDouble("longitude");
        String name = g0.optString("name", city);
        String admin = g0.optString("admin1", "");
        return openMeteoForecast(lat, lon, admin.isEmpty() ? name : (name + " " + admin));
    }

    /** open-meteo 预报（给定坐标） */
    static JSONObject openMeteoForecast(double lat, double lon, String cityName) throws Exception {
        // 当前天气 + 今日
        String fUrl = "https://api.open-meteo.com/v1/forecast"
                + "?latitude=" + lat + "&longitude=" + lon
                + "&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m"
                + "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code"
                + "&timezone=auto&forecast_days=2";
        JSONObject f = new JSONObject(get(fUrl, 15000));

        JSONObject cur = f.optJSONObject("current");
        JSONObject daily = f.optJSONObject("daily");

        double temp = cur != null ? cur.optDouble("temperature_2m", 0) : 0;
        double feels = cur != null ? cur.optDouble("apparent_temperature", temp) : temp;
        int humidity = cur != null ? cur.optInt("relative_humidity_2m", 0) : 0;
        double wind = cur != null ? cur.optDouble("wind_speed_10m", 0) : 0;
        double precipMm = cur != null ? cur.optDouble("precipitation", 0) : 0;
        int code = cur != null ? cur.optInt("weather_code", 0) : 0;

        double tMax = temp, tMin = temp;
        int precipProb = 0;
        if (daily != null) {
            JSONArray mx = daily.optJSONArray("temperature_2m_max");
            JSONArray mn = daily.optJSONArray("temperature_2m_min");
            JSONArray pp = daily.optJSONArray("precipitation_probability_max");
            if (mx != null && mx.length() > 0) tMax = mx.optDouble(0, temp);
            if (mn != null && mn.length() > 0) tMin = mn.optDouble(0, temp);
            if (pp != null && pp.length() > 0) precipProb = pp.optInt(0, 0);
        }

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("city", cityName);
        out.put("temp", Math.round(temp * 10) / 10.0);
        out.put("feels", Math.round(feels * 10) / 10.0);
        out.put("humidity", humidity);
        out.put("wind", Math.round(wind * 10) / 10.0);
        out.put("precipMm", Math.round(precipMm * 10) / 10.0);
        out.put("precipProb", precipProb);
        out.put("code", code);
        out.put("text", codeText(code));
        out.put("tMax", Math.round(tMax * 10) / 10.0);
        out.put("tMin", Math.round(tMin * 10) / 10.0);
        out.put("advice", advice(temp, code, wind, precipProb, codeText(code)));
        out.put("source", "open-meteo");
        out.put("at", System.currentTimeMillis());
        return out;
    }
}
