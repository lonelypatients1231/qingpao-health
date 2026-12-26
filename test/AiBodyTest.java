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

        // 9) 关思考按端点发不同参数（本轮根因：AMD 网关不认 chat_template_kwargs，
        //    会静默丢掉未知参数，所以界面显示“关”但模型仍在思考）
        JSONObject amd = AiBody.buildOpenAi("https://developer.amd.com.cn/radeon/api/v1",
            "DeepSeek-V4.1-Flash", msgs(), 0.6, 2400, false);
        ck("none".equals(amd.optString("reasoning_effort")), "AMD 网关关闭思考发 reasoning_effort=none");
        ck(!amd.has("chat_template_kwargs") && !amd.has("thinking"), "AMD 不发送它不认的思考字段");

        JSONObject ds = AiBody.buildOpenAi("https://api.deepseek.com",
            "deepseek-chat", msgs(), 0.6, 2400, false);
        ck(ds.has("thinking") && "disabled".equals(ds.getJSONObject("thinking").optString("type")),
           "DeepSeek 官方关闭思考发 thinking.type=disabled");

        JSONObject anth = AiBody.buildAnthropic("https://developer.amd.com.cn/radeon/api/v1",
            "DeepSeek-V4.1-Flash", msgs(), 0.6, 2400, false);
        ck(anth.has("output_config") && "none".equals(anth.getJSONObject("output_config").optString("effort")),
           "AMD Anthropic 接口用 output_config.effort=none");
        ck(!anth.has("thinking"), "AMD Anthropic 不发会被拒的 thinking");

        // 10) 开启思考要真的不同（之前开关两端请求完全一样）
        JSONObject amdOn = AiBody.buildOpenAi("https://developer.amd.com.cn/radeon/api/v1",
            "DeepSeek-V4.1-Flash", msgs(), 0.6, 2400, true);
        ck(amdOn.has("reasoning_effort") && !"none".equals(amdOn.optString("reasoning_effort")),
           "AMD 开启思考给 reasoning_effort 正值");
        JSONObject dsOn = AiBody.buildOpenAi("https://api.deepseek.com",
            "deepseek-chat", msgs(), 0.6, 2400, true);
        ck("enabled".equals(dsOn.getJSONObject("thinking").optString("type")), "DeepSeek 开启思考 thinking.type=enabled");

        // 11) Anthropic 的 system 必须移到顶层，不能留在 messages
        JSONArray anthMsgs = new JSONArray();
        JSONObject sm = new JSONObject(); sm.put("role", "system"); sm.put("content", "系统提示"); anthMsgs.put(sm);
        JSONObject um = new JSONObject(); um.put("role", "user"); um.put("content", "问题"); anthMsgs.put(um);
        JSONObject ab = AiBody.buildAnthropic("https://api.anthropic.com", "claude-x", anthMsgs, 0.6, 2400, false);
        ck("系统提示".equals(ab.optString("system")), "Anthropic system 提到顶层");
        JSONArray am = ab.optJSONArray("messages");
        ck(am != null && am.length() == 1 && "user".equals(am.getJSONObject(0).optString("role")),
           "Anthropic messages 只留非 system 消息");

        // 12) thinking 参数被拒时降级
        JSONObject thBad = AiBody.buildOpenAi("https://api.deepseek.com",
            "deepseek-chat", msgs(), 0.6, 2400, false);
        boolean dth = AiBody.degrade(thBad, "HTTP 400: unknown parameter thinking");
        ck(dth && !thBad.has("thinking"), "thinking 参数不支持时被移除");
        JSONObject ocBad = AiBody.buildAnthropic("https://developer.amd.com.cn/radeon/api/v1",
            "DeepSeek-V4.1-Flash", msgs(), 0.6, 2400, false);
        ck(AiBody.degradeAnthropic(ocBad, "HTTP 400: unknown field output_config") && !ocBad.has("output_config"),
           "output_config 不支持时被移除");

        // 13) 取值被拒（不是字段名不认识）→ 先降档，不要直接删掉导致默认深度思考
        JSONObject amd2 = AiBody.buildOpenAi("https://developer.amd.com.cn/radeon/api/v1",
            "GLM-5.3-Flash", msgs(), 0.6, 2400, false);
        boolean d13 = AiBody.degrade(amd2, "HTTP 400: reasoning_effort none is not supported");
        ck(d13 && "low".equals(amd2.optString("reasoning_effort")), "reasoning_effort=none 被拒时降为 low");
        JSONObject q27 = AiBody.buildOpenAi("https://developer.amd.com.cn/radeon/api/v1",
            "Qwen3.8-27B", msgs(), 0.6, 2400, true);
        q27.put("reasoning_effort", "high");
        boolean d14 = AiBody.degrade(q27, "HTTP 400: Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low");
        ck(d14 && "low".equals(q27.optString("reasoning_effort")), "reasoning_effort=high 被拒时降为 low");
        JSONObject unk = AiBody.buildOpenAi("https://developer.amd.com.cn/radeon/api/v1",
            "X", msgs(), 0.6, 2400, true);
        boolean d15 = AiBody.degrade(unk, "HTTP 400: unknown field reasoning_effort");
        ck(d15 && !unk.has("reasoning_effort"), "字段名不认识时直接移除");
        // 去掉后模型默认仍会思考，这条提示必须让用户知道
        JSONObject oc2 = AiBody.buildAnthropic("https://developer.amd.com.cn/radeon/api/v1",
            "GLM-5.3-Flash", msgs(), 0.6, 2400, false);
        ck(AiBody.degradeAnthropic(oc2, "HTTP 400: output_config.effort none is not supported")
            && "low".equals(oc2.getJSONObject("output_config").optString("effort")),
           "Anthropic output_config effort=none 被拒时降为 low");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
}
