package com.tricy.health;

/** 验证各种模型响应结构都能取到正文（这是"模型返回空内容"的根因） */
public class AiJsonTest {
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    public static void main(String[] a) throws Exception {
        // 1) 普通 content 字符串
        ck("你好".equals(AiJson.extractFromResponse(
            "{\"choices\":[{\"message\":{\"content\":\"你好\"}}]}")), "普通 content 字符串");

        // 2) content 为数组（多模态/分段返回）
        ck("第一段第二段".equals(AiJson.extractFromResponse(
            "{\"choices\":[{\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"第一段\"},{\"type\":\"text\",\"text\":\"第二段\"}]}}]}")),
            "content 数组拼接");

        // 3) 推理模型：content 空 + reasoning_content 有内容
        //    ⚠️ 思考过程绝不能当回答显示（这是本次 bug 的根因）
        String reasoning = "{\"choices\":[{\"message\":{\"content\":null,\"reasoning_content\":\"先分析睡眠再给建议\"},\"finish_reason\":\"length\"}]}";
        ck("".equals(AiJson.extractFromResponse(reasoning)), "只有思考过程时不当作回答");
        ck("先分析睡眠再给建议".equals(
            AiJson.extractReasoning(new org.json.JSONObject(reasoning).getJSONArray("choices").getJSONObject(0))),
            "能单独取出思考过程用于诊断");
        ck(AiJson.emptyReason(reasoning, 100).contains("思考过程"), "提示用户「只输出了思考过程」");
        ck(AiJson.emptyReason(reasoning, 100).contains("非推理模型"), "建议换非推理模型");

        // 4) 旧式补全 text 字段
        ck("旧式文本".equals(AiJson.extractFromResponse(
            "{\"choices\":[{\"text\":\"旧式文本\"}]}")), "choices[0].text");

        // 5) 真空 + finish_reason=length → 提示截断
        String empty = "{\"choices\":[{\"message\":{\"content\":\"\"},\"finish_reason\":\"length\"}]}";
        String why = AiJson.emptyReason(empty, 100);
        ck(why.contains("截断"), "长度截断给出明确原因");
        ck(why.contains("截断") && why.contains("非推理模型"), "截断时建议换非推理模型");

        // 6) 真空 + stop → 普通空内容原因
        String empty2 = "{\"choices\":[{\"message\":{\"content\":\"\"},\"finish_reason\":\"stop\"}]}";
        String why2 = AiJson.emptyReason(empty2, 100);
        ck(why2.contains("空内容") && why2.contains("原始响应"), "空内容附带原始响应片段");

        // 7) 非 JSON / 异常结构不崩
        ck("".equals(AiJson.extractFromResponse("not json")), "非 JSON 安全返回空");
        ck("".equals(AiJson.extractFromResponse("{}")), "空对象安全返回空");
        ck("".equals(AiJson.extractFromResponse(null)), "null 安全返回空");

        // 8) 响应顶层 error 不崩
        ck(AiJson.extractFromResponse("{\"error\":{\"message\":\"bad\"}}").isEmpty(), "顶层 error 时返回空");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
}
