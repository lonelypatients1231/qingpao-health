package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * OpenAI 兼容响应的正文提取。
 *
 * 为什么单独拿出来：推理型模型（nemotron、o 系列等）的返回结构不一致：
 *   - 普通模型：choices[0].message.content = "文本"
 *   - 多模态/分段：content = [{"type":"text","text":"..."}]
 *   - 推理模型：content 为空，思考过程在 message.reasoning_content
 *   - 旧式补全：choices[0].text
 * 只读 content 会误判成「模型返回空内容」。
 */
public final class AiJson {

    private AiJson() {}

    /** 取正式回答正文（**不包含思考过程**），取不到返回空串 */
    public static String extractContent(JSONObject choice) {
        if (choice == null) return "";
        JSONObject m = choice.optJSONObject("message");
        if (m != null) {
            Object c = m.opt("content");
            if (c instanceof String) {
                String sv = (String) c;
                if (!sv.isEmpty()) return sv;
            } else if (c instanceof JSONArray) {
                JSONArray arr = (JSONArray) c;
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < arr.length(); i++) {
                    Object it = arr.opt(i);
                    if (it instanceof JSONObject) {
                        JSONObject o = (JSONObject) it;
                        String t = o.optString("text", "");
                        if (t.isEmpty()) t = o.optString("content", "");
                        sb.append(t);
                    } else if (it instanceof String) {
                        sb.append(it);
                    }
                }
                if (sb.length() > 0) return sb.toString();
            }
        }
        return choice.optString("text", "");
    }

    /**
     * 取模型的思考过程（reasoning_content）。
     *
     * ⚠️ 这是推理模型的中间产物，**永远不能当作回答显示给用户**。
     * 之前把它当兜底正文，结果把整段"用户要求我…检查…草稿…"的思考直接输出，
     * 体验极差。现在只用于诊断：判断是不是 token 不足导致正文为空。
     */
    public static String extractReasoning(JSONObject choice) {
        if (choice == null) return "";
        JSONObject m = choice.optJSONObject("message");
        if (m == null) return "";
        String rc = m.optString("reasoning_content", "");
        if (!rc.isEmpty()) return rc;
        return m.optString("reasoning", "");
    }

    /** 从完整响应体取第一条 choice 的正文 */
    public static String extractFromResponse(String body) {
        try {
            JSONObject o = new JSONObject(body == null ? "{}" : body);
            JSONArray choices = o.optJSONArray("choices");
            if (choices == null || choices.length() == 0) return "";
            return extractContent(choices.optJSONObject(0));
        } catch (Exception e) {
            return "";
        }
    }

    /** 给用户的失败原因（区分：只有思考过程 / 长度截断 / 真空 / 结构不认识） */
    public static String emptyReason(String body, int maxClip) {
        String finish = "", reasoning = "";
        try {
            JSONObject o = new JSONObject(body == null ? "{}" : body);
            JSONArray ch = o.optJSONArray("choices");
            if (ch != null && ch.length() > 0) {
                JSONObject c0 = ch.optJSONObject(0);
                finish = c0.optString("finish_reason", "");
                reasoning = extractReasoning(c0);
            }
        } catch (Exception ignore) { }

        if (!reasoning.isEmpty()) {
            return "模型只输出了思考过程、没有给出正式回答（这是推理型模型，token 大多花在思考上，"
                 + "finish_reason=" + (finish.isEmpty() ? "无" : finish) + "）。"
                 + "建议在「AI 问答 → 设置」换成非推理模型（如 deepseek-chat / gpt-4o-mini / qwen-plus 等），"
                 + "或再问一次。若已把「思考模式」设为关，说明当前接口没有采纳关闭参数。";
        }
        String snippet = body == null ? "" : (body.length() <= maxClip ? body : body.substring(0, maxClip) + "…");
        if ("length".equals(finish)) {
            return "模型输出被长度截断（finish_reason=length），请换非推理模型或再试。";
        }
        return "模型返回空内容（finish_reason=" + (finish.isEmpty() ? "无" : finish) + "）。原始响应：" + snippet;
    }
}
