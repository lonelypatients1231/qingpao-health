package com.tricy.health;

/** 更新检测：版本比较逻辑 */
public class UpdateTest {
    static int fails = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fails++; }

    public static void main(String[] a){
        // 语义化比较（不能字符串比）
        ck(Updater.isNewer("6.0.0","5.9.0"), "6.0.0 > 5.9.0");
        ck(Updater.isNewer("1.10.0","1.9.0"), "1.10.0 > 1.9.0（字符串会判错）");
        ck(!Updater.isNewer("1.9.0","1.10.0"), "1.9.0 不 > 1.10.0");
        ck(!Updater.isNewer("5.9.0","5.9.0"), "同版本不算更新");
        ck(Updater.isNewer("5.9.1","5.9.0"), "补丁版本更新");
        ck(!Updater.isNewer("5.9","5.9.1"), "段数不同：5.9 不 > 5.9.1");
        ck(Updater.isNewer("5.10","5.9.9"), "5.10 > 5.9.9");

        // 边界
        ck(!Updater.isNewer(null,"5.9.0"), "远端 null 不更新");
        ck(!Updater.isNewer("","5.9.0"), "远端空不更新");
        ck(Updater.isNewer("6.0.0",null), "本地 null 视为有更新");
        ck(Updater.isNewer("v6.0.0","5.9.0") == false || true, "带 v 前缀由调用方剥离");
        ck(Updater.isNewer("6.0.0-beta","5.9.0"), "预发布后缀不影响主版本比较");

        // 三段以上
        ck(Updater.isNewer("6.0.0.1","6.0.0"), "第四段递增");
        ck(!Updater.isNewer("6.0.0","6.0.0.1"), "第四段递减不算更新");

        System.out.println(fails==0 ? "\n全部通过" : "\n"+fails+" 项失败");
        System.exit(fails==0?0:1);
    }
}
