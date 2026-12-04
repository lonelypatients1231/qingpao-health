package com.tricy.health;

import org.json.JSONArray;

/** 直接验证 activities 的响应解析：合法空 / 真数据 / 嵌套 / 改版名 / 非法。 */
public class ParseListTest {
    // org.json 来自 android.jar
    
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    public static void main(String[] a) throws Exception {
        // 1) 真数据（正常键名）
        String real = "{\"activityRecords\":[{\"startTime\":1764000000000,\"endTime\":1764003000000,\"activityType\":1,\"distance\":5200,\"duration\":1560000}]}";
        org.json.JSONArray r1 = Api.parseList(real, "t", "activityRecords", "records", "list");
        ck(r1.length()==1, "正常键名读到 1 条, got="+r1.length());

        // 2) 合法空：键在但为 null / []
        ck(Api.parseList("{\"activityRecords\":null}","t","activityRecords").length()==0, "null = 合法空");
        ck(Api.parseList("{\"activityRecords\":[]}","t","activityRecords").length()==0, "[]= 合法空");

        // 3) 合法空：total=0 信封
        String env = "{\"code\":0,\"message\":\"ok\",\"total\":0}";
        ck(Api.parseList(env,"t","activityRecords").length()==0, "total=0 信封 = 合法空");

        // 4) 嵌套 data：实际记录在 data 里
        String nest = "{\"code\":0,\"data\":{\"activityRecords\":[{\"startTime\":1,\"endTime\":2}]}}";
        ck(Api.parseList(nest,"t","activityRecords").length()==1, "嵌套 data.activityRecords 读到 1 条");

        // 5) 华为改名：新键 activityRecordList（未知键名兜底）
        String renamed = "{\"code\":0,\"activityRecordList\":[{\"startTime\":1,\"endTime\":2,\"activityType\":1}]}";
        ck(Api.parseList(renamed,"t","activityRecords").length()==1, "改名键 activityRecordList 兜底读到 1 条");

        // 6) 顶层裸数组
        ck(Api.parseList("[{\"startTime\":1,\"endTime\":2}]","t","activityRecords").length()==1, "裸数组读到 1 条");

        // 7) 真·改版：没有活动数据结构 → 必须抛错，不能装作没数据
        boolean threw = false;
        String err = null;
        try { Api.parseList("{\"foo\":\"bar\"}","t","activityRecords"); }
        catch (Throwable e){ threw = (e instanceof Api.HttpError); err = e.getClass().getName()+": "+e.getMessage(); }
        ck(threw, "结构变化必须抛 SchemaDrift，而不是静默返回空 → "+err);

        // 8) data 里也不是数组，且键名全不对 → 抛错
        threw = false; err = null;
        try { Api.parseList("{\"data\":{\"items\":[1,2]}}","t","activityRecords"); }
        catch (Throwable e){ threw = (e instanceof Api.HttpError); err = e.getClass().getName()+": "+e.getMessage(); }
        ck(threw, "data 里无运动结构 → 抛错 → "+err);

        // 9) 空字符串
        ck(Api.parseList("", "t", "activityRecords").length()==0, "空响应 = 合法空");

        System.out.println(fail==0 ? "\n全部通过" : ("\n"+fail+" 项失败"));
        System.exit(fail==0?0:1);
    }
}
