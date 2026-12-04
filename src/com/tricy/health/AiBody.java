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
        try {
            JSONObject body = new JSONObject();
            body.put("model", model);
            body.put("messages", messages);
            body.put("temperature", temperature);
            body.put("max_tokens", maxTokens);
            body.put("stream", false);
            if (!thinking) {
                JSONObject tpl = new JSONObject();
                tpl.put("enable_thinking", false);
                body.put("chat_template_kwargs", tpl);
            }
            return body;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /**
     * 根据服务端错误信息降级一个参数，返回是否做了修改。
     * 顺序：chat_template_kwargs → 顶层 enable_thinking → max_tokens 改名 → 去掉不支持的参数
     */
    public static boolean degrade(JSONObject body, String errMsg) {
        if (body == null || errMsg == null) return false;

        // 关闭思考的参数名不兼容
        if (errMsg.contains("chat_template_kwargs") && body.has("chat_template_kwargs")) {
            body.remove("chat_template_kwargs");
            try { body.put("enable_thinking", false); } catch (Exception ignore) { }
            return true;
        }
        if (errMsg.contains("enable_thinking") && body.has("enable_thinking")) {
            body.remove("enable_thinking");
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
        String[] optional = {"temperature", "top_p", "stream", "max_completion_tokens", "chat_template_kwargs"};
        for (String p : optional) {
            if (errMsg.contains(p) && body.has(p)) {
                body.remove(p);
                return true;
            }
        }
        return false;
    }
}
