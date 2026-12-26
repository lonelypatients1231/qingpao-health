package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * OpenAI 兼容请求体的构造与参数降级。
 *
 * 「关闭思考」在不同网关的参数名不一致：
 *   - vLLM / SGLang / NIM / 多数兼容网关：chat_template_kwargs: {enable_thinking:false}
 *   - 部分国内网关：顶层 enable_thinking: false
 *   - 还有的不认这两个参数（400）：直接去掉
 * 这里把构造和降级都抽出来，便于单测，也避免主类里逻辑臃肿。
 */
public final class AiBody {

    private AiBody() {}

    public static JSONObject buildOpenAi(String model, JSONArray messages,
                                         double temperature, int maxTokens, boolean thinking) {
        return buildOpenAi("", model, messages, temperature, maxTokens, thinking);
    }

    /**
     * 关闭思考要按服务端点选参数（这是「关了思考还是想很久」的根因）：
     *   - DeepSeek 官方：thinking: {"type":"disabled"}（官方文档 OpenAI 格式）
     *   - AMD Radeon 网关：reasoning_effort:"none"；它不认 thinking，且会静默丢掉未知参数
     *   - OpenAI o 系列 / GPT-5：reasoning_effort:"minimal"
     *   - OpenAI 官方非推理模型：不发任何思考参数，避免两次 400 白等
     *   - 其他兼容网关：chat_template_kwargs: {enable_thinking:false}，不支持时由 degrade 降级
     *
     * 开思考也要真的让模型思考（之前开与不开发的是同一个请求）。
     */
    public static JSONObject buildOpenAi(String baseUrl, String model, JSONArray messages,
                                         double temperature, int maxTokens, boolean thinking) {
        try {
            JSONObject body = new JSONObject();
            body.put("model", model);
            body.put("messages", messages);
            body.put("temperature", temperature);
            body.put("max_tokens", maxTokens);
            body.put("stream", false);
            if (thinking) {
                // 「思考模式：开」也要真的让模型思考，之前开与不开发的是同一个请求。
                if (isOfficialDeepSeek(baseUrl)) {
                    putThinkingType(body, "enabled");
                } else if (isAmdGateway(baseUrl)) {
                    body.put("reasoning_effort", "medium");
                } else if (isOpenAiStyleReasoning(model)) {
                    body.put("reasoning_effort", "high");
                } else if (looksReasoningModel(model)) {
                    putChatTemplateThinking(body, true);
                }
            } else {
                if (isOfficialDeepSeek(baseUrl)) {
                    // DeepSeek 官方 OpenAI 格式：thinking: {type: "disabled"}
                    putThinkingType(body, "disabled");
                } else if (isAmdGateway(baseUrl)) {
                    // AMD Radeon 网关：只认 reasoning_effort；不认的字段会被静默丢掉，
                    // 所以之前发 chat_template_kwargs 看起来“关了”，模型仍在思考。
                    body.put("reasoning_effort", "none");
                } else if (isOpenAiStyleReasoning(model)) {
                    // OpenAI o 系列 / GPT-5：最小推理档（部分型号不支持 none，degrade 会去掉）
                    body.put("reasoning_effort", "minimal");
                } else if (isOfficialOpenAi(baseUrl)) {
                    // gpt-4o-mini 等非推理模型：不发任何思考参数，避免两次 400 白等
                } else {
                    // 其他兼容网关按通用 vLLM/SGLang 方式关思考；不支持时由 degrade 降级。
                    // （不按模型名猜：很多网关的模型名与真实后端不一致）
                    putChatTemplateThinking(body, false);
                }
            }
            return body;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** Anthropic /v1/messages 请求体：system 必须是顶层字段，不能留在 messages 里。 */
    public static JSONObject buildAnthropic(String baseUrl, String model, JSONArray messages,
                                            double temperature, int maxTokens, boolean thinking) {
        try {
            JSONObject body = new JSONObject();
            body.put("model", model);
            JSONArray clean = new JSONArray();
            StringBuilder sys = new StringBuilder();
            for (int i = 0; i < messages.length(); i++) {
                JSONObject m = messages.optJSONObject(i);
                if (m == null) continue;
                if ("system".equals(m.optString("role", ""))) {
                    if (sys.length() > 0) sys.append("\n\n");
                    sys.append(m.optString("content", ""));
                } else {
                    clean.put(m);
                }
            }
            if (sys.length() > 0) body.put("system", sys.toString());
            body.put("messages", clean);

            // 思考模式下的 temperature 在 Anthropic 协议里必须为 1，干脆不发。
            if (!thinking) body.put("temperature", temperature);
            body.put("max_tokens", maxTokens);
            if (isOfficialDeepSeek(baseUrl)) {
                putThinkingType(body, thinking ? "enabled" : "disabled");
            } else if (isAmdGateway(baseUrl)) {
                // AMD /v1/messages 不接受 thinking 字段，用 output_config.effort 控制推理深度
                JSONObject oc = new JSONObject();
                oc.put("effort", thinking ? "medium" : "none");
                body.put("output_config", oc);
            } else if (isOfficialAnthropic(baseUrl)) {
                if (thinking) {
                    // Claude 扩展思考：budget_tokens 必须 >=1024 且小于 max_tokens
                    int budget = Math.min(2048, Math.max(1024, maxTokens - 1024));
                    if (budget >= maxTokens) {
                        maxTokens = budget + 1024;
                        body.put("max_tokens", maxTokens);
                    }
                    JSONObject th = new JSONObject();
                    th.put("type", "enabled");
                    th.put("budget_tokens", budget);
                    body.put("thinking", th);
                }
            }
            return body;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void putThinkingType(JSONObject body, String type) throws Exception {
        JSONObject th = new JSONObject();
        th.put("type", type);
        body.put("thinking", th);
    }

    private static void putChatTemplateThinking(JSONObject body, boolean on) throws Exception {
        JSONObject tpl = new JSONObject();
        tpl.put("enable_thinking", on);
        body.put("chat_template_kwargs", tpl);
    }

    static boolean isOpenAiStyleReasoning(String model) {
        String m = model == null ? "" : model.toLowerCase(java.util.Locale.ROOT);
        return m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4")
            || m.startsWith("gpt-5");
    }

    static boolean isOfficialOpenAi(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.toLowerCase(java.util.Locale.ROOT);
        return b.contains("api.openai.com");
    }

    static boolean isOfficialAnthropic(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.toLowerCase(java.util.Locale.ROOT);
        return b.contains("api.anthropic.com");
    }

    static boolean looksReasoningModel(String model) {
        String m = model == null ? "" : model.toLowerCase(java.util.Locale.ROOT);
        return m.contains("deepseek") || m.contains("qwen") || m.contains("qwq")
            || m.contains("glm") || m.contains("kimi") || m.contains("moonshot")
            || m.contains("nemotron") || m.contains("minimax")
            || m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4")
            || m.startsWith("gpt-5");
    }

    /** 把请求体里关闭思考的控制参数转成可读日志，便于确认“关”是否真的发出去。 */
    public static String thinkingParamsForLog(JSONObject body) {
        if (body == null) return "（无请求体）";
        StringBuilder sb = new StringBuilder();
        if (body.has("thinking")) sb.append("thinking=").append(body.opt("thinking")).append(" ");
        if (body.has("reasoning_effort")) sb.append("reasoning_effort=").append(body.opt("reasoning_effort")).append(" ");
        if (body.has("enable_thinking")) sb.append("enable_thinking=").append(body.opt("enable_thinking")).append(" ");
        if (body.has("chat_template_kwargs")) sb.append("chat_template_kwargs=").append(body.opt("chat_template_kwargs")).append(" ");
        return sb.length() == 0 ? "（未发送关闭思考参数）" : sb.toString().trim();
    }

    static boolean isOfficialDeepSeek(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.toLowerCase(java.util.Locale.ROOT);
        return b.contains("api.deepseek.com");
    }

    static boolean isAmdGateway(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.toLowerCase(java.util.Locale.ROOT);
        return b.contains("developer.amd.com.cn");
    }

    private static boolean isEffortError(String errMsg) {
        String m = errMsg == null ? "" : errMsg.toLowerCase(java.util.Locale.ROOT);
        return m.contains("reasoning") || m.contains("effort");
    }

    /** 错误是否明确说“字段名不认识”。这类才可以直接删字段。 */
    private static boolean mentionsField(String errMsg) {
        String m = errMsg == null ? "" : errMsg.toLowerCase(java.util.Locale.ROOT);
        boolean saysParam = m.contains("field") || m.contains("parameter") || m.contains("param")
            || m.contains("property") || m.contains("argument") || m.contains("input");
        boolean rejectsName = m.contains("unknown") || m.contains("unrecognized")
            || m.contains("unexpected") || m.contains("not permitted")
            || m.contains("not allowed") || m.contains("not supported")
            || m.contains("no such") || m.contains("unmapped")
            || m.contains("extra input") || m.contains("additional propert");
        if (saysParam && rejectsName) return true;
        return m.contains("unknown field") || m.contains("unknown parameter")
            || m.contains("unknown param") || m.contains("unexpected field")
            || m.contains("unrecognized field") || m.contains("unrecognized parameter")
            || m.contains("additional propert") || m.contains("extra input")
            || (m.contains("not permitted") && m.contains("reasoning"))
            || m.contains("unmapped");
    }

    private static boolean isHighEffort(String v) {
        return "none".equals(v) || "minimal".equals(v) || "high".equals(v)
            || "xhigh".equals(v) || "max".equals(v);
    }

    /**
     * 根据服务端错误信息降级一个参数，返回是否做了修改。
     * 顺序：chat_template_kwargs → 顶层 enable_thinking → max_tokens 改名 → 去掉不支持的参数
     */
    public static boolean degrade(JSONObject body, String errMsg) {
        if (body == null || errMsg == null) return false;

        // 关闭思考的参数名不兼容
        if (errMsg.contains("chat_template_kwargs") && body.has("chat_template_kwargs")) {
            // 换成顶层 enable_thinking，保留原来“开/关”的取值（不能一律写成 false）
            boolean want = false;
            Object tpl = body.remove("chat_template_kwargs");
            if (tpl instanceof JSONObject) want = ((JSONObject) tpl).optBoolean("enable_thinking", false);
            try { body.put("enable_thinking", want); } catch (Exception ignore) { }
            return true;
        }
        if (errMsg.contains("enable_thinking") && body.has("enable_thinking")) {
            body.remove("enable_thinking");
            return true;
        }
        // 某些网关（如 AMD）不认 thinking、要求用 reasoning_effort，或反过来
        if ((errMsg.contains("thinking") || errMsg.contains("budget_tokens")) && body.has("thinking")) {
            body.remove("thinking");
            return true;
        }
        if (body.has("output_config") && (isEffortError(errMsg) || errMsg.contains("output_config"))) {
            // 数值被拒（不是字段名不认识）→ 先降档，避免删字段后模型默认深度思考
            if (!mentionsField(errMsg)) {
                try {
                    JSONObject oc = body.getJSONObject("output_config");
                    String v = oc.optString("effort", "");
                    if (isHighEffort(v)) { oc.put("effort", "low"); return true; }
                    if ("medium".equals(v)) { oc.put("effort", "low"); return true; }
                } catch (Exception ignore) { }
            }
            if (errMsg.contains("output_config")) {
                body.remove("output_config");
                return true;
            }
        }
        if (body.has("reasoning_effort") && isEffortError(errMsg)) {
            String v = body.optString("reasoning_effort", "");
            // 字段名不认识 → 去掉；只是取值被拒（如 GLM 不认 none、Qwen 不认 high）
            // → 先降一档 low/medium，仍不行再交给下一轮去掉。直接删会让模型回到默认深度思考。
            if (!mentionsField(errMsg) && isHighEffort(v)) {
                try { body.put("reasoning_effort", "low"); return true; } catch (Exception ignore) { }
            }
            if (!mentionsField(errMsg) && "medium".equals(v)) {
                try { body.put("reasoning_effort", "low"); return true; } catch (Exception ignore) { }
            }
            body.remove("reasoning_effort");
            return true;
        }
        // token 上限字段名兼容（新接口叫 max_completion_tokens）
        if (errMsg.contains("max_tokens") && body.has("max_tokens")) {
            try {
                Object v = body.remove("max_tokens");
                body.put("max_completion_tokens", v);
            } catch (Exception ignore) { }
            return true;
        }
        // 其他被点名的可选参数直接去掉
        String[] optional = {"temperature", "top_p", "stream", "max_completion_tokens", "chat_template_kwargs",
                             "reasoning", "reasoning_effort"};
        for (String p : optional) {
            if (errMsg.contains(p) && body.has(p)) {
                body.remove(p);
                return true;
            }
        }
        return false;
    }

    /** Anthropic 请求的参数降级（max_tokens 必须保留，不能沿用 max_completion_tokens 改名）。 */
    public static boolean degradeAnthropic(JSONObject body, String errMsg) {
        if (body == null || errMsg == null) return false;
        if ((errMsg.contains("thinking") || errMsg.contains("budget_tokens")) && body.has("thinking")) {
            body.remove("thinking");
            return true;
        }
        if (body.has("output_config") && (isEffortError(errMsg) || errMsg.contains("output_config"))) {
            if (!mentionsField(errMsg)) {
                try {
                    JSONObject oc = body.getJSONObject("output_config");
                    String v = oc.optString("effort", "");
                    if (isHighEffort(v)) { oc.put("effort", "low"); return true; }
                    if ("medium".equals(v)) { oc.put("effort", "low"); return true; }
                } catch (Exception ignore) { }
            }
            if (errMsg.contains("output_config")) {
                body.remove("output_config");
                return true;
            }
        }
        if (errMsg.contains("temperature") && body.has("temperature")) {
            body.remove("temperature");
            return true;
        }
        if (errMsg.contains("system") && body.has("system")) {
            // 极少数网关不接受顶层 system：尽量合并进首条 user，而不是直接丢掉
            String sys = body.optString("system", "");
            JSONArray msgs = body.optJSONArray("messages");
            if (msgs != null && msgs.length() > 0) {
                JSONObject m0 = msgs.optJSONObject(0);
                if (m0 != null && "user".equals(m0.optString("role", ""))) {
                    try {
                        m0.put("content", sys + "\n\n" + m0.optString("content", ""));
                        body.remove("system");
                        return true;
                    } catch (Exception ignore) { }
                }
            }
        }
        return false;
    }
}
