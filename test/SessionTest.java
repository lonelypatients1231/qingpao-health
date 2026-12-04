package com.tricy.health;


/** 会话续期：refresh_token 优先、无则返回 null 交回降级 */
public class SessionTest {
    public static void main(String[] a) {
        int fail = 0;
        // refreshAccessToken 对各种无效输入必须安全返回 null（不能崩）
        check(Api.refreshAccessToken(null) == null, "null refresh_token 安全返回 null", fail);
        check(Api.refreshAccessToken("") == null, "空 refresh_token 返回 null", fail);
        check(Api.refreshAccessToken("short") == null, "过短 refresh_token 返回 null", fail);
        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
    static int check(boolean c, String m, int f){
        System.out.println((c ? "ok: " : "FAIL: ") + m);
        return c ? f : f + 1;
    }
}
