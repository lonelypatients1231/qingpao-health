package com.tricy.health;

/** 天气：代码映射、描述翻译、户外适宜性判断 */
public class WeatherTest {
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    public static void main(String[] a) {
        // WMO 码
        ck("晴".equals(Weather.codeText(0)), "WMO 0 = 晴");
        ck("多云".equals(Weather.codeText(2)), "WMO 2 = 多云");
        ck("小雨".equals(Weather.codeText(61)), "WMO 61 = 小雨");
        ck("雷阵雨".equals(Weather.codeText(95)), "WMO 95 = 雷阵雨");

        // WWO 码（wttr.in）
        ck("晴".equals(Weather.wwoText(113)), "WWO 113 = 晴");
        ck("多云".equals(Weather.wwoText(116)), "WWO 116 = 多云");
        ck("中雨".equals(Weather.wwoText(302)), "WWO 302 = 中雨");
        ck("烟霾".equals(Weather.wwoText(149)), "WWO 149 = 烟霾");

        // 英文描述翻译（该地区无 weatherCode 时的兜底）
        ck("烟霾".equals(Weather.descText("Smoky haze")), "Smoky haze → 烟霾");
        ck("小雨".equals(Weather.descText("Light rain")), "Light rain → 小雨");
        ck("大雨".equals(Weather.descText("Heavy rain")), "Heavy rain → 大雨");
        ck("晴".equals(Weather.descText("Sunny")), "Sunny → 晴");
        ck("阴".equals(Weather.descText("Overcast")), "Overcast → 阴");
        ck("雷阵雨".equals(Weather.descText("Thundery outbreaks possible")), "雷暴 → 雷阵雨");

        // 描述 → 代码
        ck(Weather.codeFromDesc("Light rain") == 61, "小雨 → 61");
        ck(Weather.codeFromDesc("Heavy rain") == 65, "大雨 → 65");
        ck(Weather.codeFromDesc("Sunny") == 0, "晴 → 0");
        ck(Weather.codeFromDesc("Thundery outbreaks") == 95, "雷暴 → 95");

        // 户外适宜性
        ck(Weather.advice(22, 0, 5, 0).contains("适合户外"), "22℃ 晴 → 适合户外");
        ck(Weather.advice(22, 95, 5, 80).contains("室内"), "雷雨 → 室内");
        ck(Weather.advice(22, 61, 5, 70).contains("室内"), "下雨 → 室内或跑步机");
        ck(Weather.advice(35, 0, 5, 0).contains("高温"), "35℃ → 高温提醒");
        ck(Weather.advice(-5, 0, 5, 0).contains("低温"), "-5℃ → 低温提醒");
        ck(Weather.advice(22, 0, 35, 0).contains("风大"), "大风 → 风大提醒");
        ck(Weather.advice(22, 45, 5, 20, "烟霾").contains("空气差"), "霾 → 空气差提醒");
        ck(!Weather.advice(22, 45, 5, 20, "薄雾").contains("空气差"), "薄雾不算空气差");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
}
