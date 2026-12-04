package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

/** 验证生成的 FIT 字节符合协议：头 14 字节、dataSize 一致、CRC 正确、消息可解析 */
public class FitExportTest {
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    public static void main(String[] a) throws Exception {
        // 构造一条带采样的活动
        JSONObject act = new JSONObject();
        act.put("activityType", 56);
        act.put("startTime", 1764664800000L);
        act.put("endTime", 1764668400000L);
        act.put("distance", 5200.0);
        act.put("avgHr", 148);
        act.put("maxHr", 172);
        act.put("calories", 320);
        act.put("ascent", 12);
        act.put("descent", 10);
        JSONArray samples = new JSONArray();
        for (int i = 0; i < 20; i++) {
            JSONObject s = new JSONObject();
            s.put("t", 1764664800000L + i * 60000L);
            s.put("hr", 120 + i);
            s.put("speed", 2.5 + i * 0.01);
            s.put("cadence", 170);
            s.put("altitude", 20 + i);
            s.put("distance", i * 260.0);
            samples.put(s);
        }
        act.put("samples", samples);

        byte[] fit = FitExport.build(act);
        ck(fit != null && fit.length > 20, "生成 FIT 字节，长度=" + (fit == null ? 0 : fit.length));

        // 1) 头部
        ck((fit[0] & 0xFF) == 14, "header size = 14");
        ck((fit[1] & 0xFF) == 0x10, "protocol version 1.0");
        ck(fit[8]=='.' && fit[9]=='F' && fit[10]=='I' && fit[11]=='T', "签名 .FIT");
        int dataSize = (fit[4]&0xFF) | ((fit[5]&0xFF)<<8) | ((fit[6]&0xFF)<<16) | ((fit[7]&0xFF)<<24);
        ck(dataSize == fit.length - 16, "dataSize(" + dataSize + ") = 总长-16(" + (fit.length-16) + ")");

        // 2) 头部 CRC
        int hdrCrc = (fit[12]&0xFF) | ((fit[13]&0xFF)<<8);
        ck(hdrCrc == crc16(fit, 0, 12), "头部 CRC 正确");

        // 3) 文件 CRC
        int fileCrc = (fit[fit.length-2]&0xFF) | ((fit[fit.length-1]&0xFF)<<8);
        ck(fileCrc == crc16(fit, 0, fit.length-2), "文件 CRC 正确");

        // 4) 解析消息：统计定义消息与数据消息
        int pos = 14, defs = 0, datas = 0, records = 0;
        while (pos < fit.length - 2) {
            int b = fit[pos] & 0xFF;
            if ((b & 0x80) != 0) break;   // 压缩时间戳头，本实现不用
            if ((b & 0x40) != 0) {
                defs++;
                int n = fit[pos + 5] & 0xFF;   // num fields
                pos += 6;
                int total = 0;
                for (int i = 0; i < n; i++) { total += fit[pos + i*3 + 1] & 0xFF; }
                pos += n * 3;
                // 记录最后一个定义的数据长度用于跳过
                LAST_DEF_SIZE = total;
                LAST_DEF_LOCAL = b & 0x0F;
                DEF_SIZE[LAST_DEF_LOCAL] = total;
            } else {
                datas++;
                int local = b & 0x0F;
                int sz = DEF_SIZE[local];
                if (sz <= 0) { ck(false, "数据消息引用了未定义 local=" + local); break; }
                pos += 1 + sz;
                if (local == 1) records++;
            }
        }
        ck(defs >= 5, "定义消息数 = " + defs + "（file_id/record/lap/session/activity）");
        ck(records == 20, "record 数据消息 = " + records + "（应 20 条采样）");
        ck(pos >= fit.length - 2, "消息解析完整走到末尾 pos=" + pos);

        // 5) 无采样记录也要合法
        JSONObject bare = new JSONObject();
        bare.put("activityType", 79);
        bare.put("startTime", 1764664800000L);
        bare.put("endTime", 1764666000000L);
        bare.put("distance", 0.0);
        byte[] fit2 = FitExport.build(bare);
        ck(fit2 != null && fit2.length > 20, "无采样也能生成合法 FIT，长度=" + fit2.length);
        int ds2 = (fit2[4]&0xFF) | ((fit2[5]&0xFF)<<8) | ((fit2[6]&0xFF)<<16) | ((fit2[7]&0xFF)<<24);
        ck(ds2 == fit2.length - 16, "无采样文件 dataSize 一致");

        // 6) sport 映射
        ck(FitExport.mapSport(56) == 1, "类型56(跑步) → FIT sport=1 running");
        ck(FitExport.mapSport(13) == 2, "类型13(骑行) → FIT sport=2 cycling");
        ck(FitExport.mapSport(79) == 0, "类型79(力量) → generic");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }

    static int[] DEF_SIZE = new int[16];
    static int LAST_DEF_SIZE = 0, LAST_DEF_LOCAL = 0;

    /** 与 FitExport 相同的 CRC-16（0xA001） */
    static int crc16(byte[] d, int off, int len) {
        int crc = 0;
        for (int i = off; i < off + len; i++) {
            crc ^= (d[i] & 0xFF);
            for (int j = 0; j < 8; j++) {
                crc = (crc & 1) != 0 ? ((crc >>> 1) ^ 0xA001) : (crc >>> 1);
            }
        }
        return crc & 0xFFFF;
    }
}
