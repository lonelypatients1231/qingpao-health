package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

/** 思考模式开关 + 关闭思考的参数降级链 */
public class AiBodyTest {
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    static JSONArray msgs() {
        JSONArray a = new JSONArray();
        JSONObject m = new JSONObject();
        try { m.put("role","user"); m.put("content","hi"); } catch (Exception ignore) {}
        a.put(m);
        return a;
    }

    public static void main(String[] args) throws Exception {
        // 1) 关闭思考：带 chat_template_kwargs
        JSONObject off = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, false);
        ck(off.has("chat_template_kwargs"), "关闭思考时带 chat_template_kwargs");
        ck(off.getJSONObject("chat_template_kwargs").getBoolean("enable_thinking") == false,
           "enable_thinking = false");
        ck("m".equals(off.getString("model")), "model 正确");
        ck(off.getInt("max_tokens") == 2400, "max_tokens 正确");

        // 2) 开启思考：不带该参数
        JSONObject on = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, true);
        ck(!on.has("chat_template_kwargs"), "开启思考时不加关闭参数");
        ck(!on.has("enable_thinking"), "也没有顶层 enable_thinking");

        // 3) 降级：网关不认 chat_template_kwargs → 换顶层字段
        JSONObject b1 = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, false);
        boolean d1 = AiBody.degrade(b1, "HTTP 400: unknown field 'chat_template_kwargs'");
        ck(d1, "识别 chat_template_kwargs 不兼容");
        ck(!b1.has("chat_template_kwargs"), "已移除 chat_template_kwargs");
        ck(b1.has("enable_thinking") && !b1.getBoolean("enable_thinking"), "改为顶层 enable_thinking=false");

        // 4) 再降级：顶层也不认 → 去掉
        boolean d2 = AiBody.degrade(b1, "HTTP 400: unsupported parameter enable_thinking");
        ck(d2 && !b1.has("enable_thinking"), "顶层不支持时直接去掉，请求仍可发");

        // 5) max_tokens 改名
        JSONObject b2 = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, true);
        boolean d3 = AiBody.degrade(b2, "HTTP 400: 'max_tokens' is not supported, use max_completion_tokens");
        ck(d3 && !b2.has("max_tokens") && b2.has("max_completion_tokens"), "max_tokens 改名为 max_completion_tokens");
        ck(b2.getInt("max_completion_tokens") == 2400, "改名后数值保留");

        // 6) temperature 不支持 → 去掉
        JSONObject b3 = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, true);
        ck(AiBody.degrade(b3, "HTTP 400: temperature not supported") && !b3.has("temperature"), "去掉 temperature");

        // 7) 无关错误不改参数
        JSONObject b4 = AiBody.buildOpenAi("m", msgs(), 0.6, 2400, false);
        ck(!AiBody.degrade(b4, "HTTP 500 server error"), "无关错误不降级");
        ck(b4.has("chat_template_kwargs"), "无关错误保留参数");

        // 8) null 安全
        ck(!AiBody.degrade(null, "x"), "body=null 安全");
        ck(!AiBody.degrade(b4, null), "err=null 安全");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
}
