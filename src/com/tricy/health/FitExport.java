package com.tricy.health;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * FIT（Flexible and Interoperable Data Transfer）编码 + 压缩包导出。
 *
 * 标准依据：Garmin FIT Protocol（公开规范）
 *   文件头 14 字节：size(1) protocol(1) profile(2) dataSize(4) ".FIT"(4) crc(2)
 *   消息：定义消息 0x40|localType + 数据消息 localType + 小端字段
 *   FIT 时间纪元：1989-12-31 00:00:00 UTC（unix - 631065600）
 *
 * 输出：每个活动一个标准 .fit 文件，一起打进 zip。
 * 单位换算：距离 cm（×100）、速度 mm/s（×1000）、海拔 (m+500)×5、坐标 semicircles。
 */
public final class FitExport {

    private static final long FIT_EPOCH_OFFSET = 631065600L; // 1989-12-31 → unix

    // 全局消息号
    private static final int MSG_FILE_ID = 0;
    private static final int MSG_RECORD = 20;
    private static final int MSG_LAP = 19;
    private static final int MSG_SESSION = 18;
    private static final int MSG_ACTIVITY = 34;

    // 基础类型
    private static final int T_ENUM = 0x00;
    private static final int T_UINT8 = 0x02;
    private static final int T_UINT16 = 0x84;
    private static final int T_UINT32 = 0x86;
    private static final int T_SINT32 = 0x85;

    private final ByteArrayOutputStream buf = new ByteArrayOutputStream();
    private long dataSize = 0;

    private FitExport() {}

    // ---------------- 底层写入 ----------------

    private void u8(int v) { buf.write(v & 0xFF); dataSize++; }
    private void u16(int v) { u8(v); u8(v >> 8); }
    private void u32(long v) { u8((int) v); u8((int) (v >> 8)); u8((int) (v >> 16)); u8((int) (v >> 24)); }

    /** 写定义消息 */
    private void def(int local, int global, int[][] fields) {
        u8(0x40 | (local & 0x0F));   // 定义消息头
        u8(0);                        // reserved
        u8(0);                        // architecture = little endian
        u16(global);
        u8(fields.length);
        for (int[] f : fields) {
            u8(f[0]);   // field def num
            u8(f[1]);   // size
            u8(f[2]);   // base type
        }
    }

    private static long fitTs(long unixSec) {
        return unixSec - FIT_EPOCH_OFFSET;
    }

    /** 生成单个活动的 FIT 字节 */
    static byte[] build(JSONObject act) throws Exception {
        FitExport f = new FitExport();

        long startMs = act.optLong("startTime", 0);
        long endMs = act.optLong("endTime", 0);
        if (startMs <= 0) return null;
        if (endMs <= startMs) endMs = startMs + 1000;
        long startSec = startMs / 1000, endSec = endMs / 1000;
        long elapsed = endSec - startSec;

        double distanceM = act.optDouble("distance", 0);
        int avgHr = (int) Math.round(act.optDouble("avgHr", 0));
        int maxHr = (int) Math.round(act.optDouble("maxHr", 0));
        double calories = act.optDouble("calories", 0);
        double ascent = act.optDouble("ascent", 0);
        double descent = act.optDouble("descent", 0);
        int sport = mapSport(act.optInt("activityType", 0));

        // ---- file_id（local 0）----
        f.def(0, MSG_FILE_ID, new int[][]{
            {0, 1, T_ENUM},     // type = 4 activity
            {1, 2, T_UINT16},   // manufacturer
            {2, 2, T_UINT16},   // product
            {3, 4, T_UINT32},   // serial
            {4, 4, T_UINT32},   // time_created
        });
        f.u8(0);
        f.u8(4);                // activity
        f.u16(255);             // development
        f.u16(1);
        f.u32(0x54524943L);     // "TRIC" 当序列号
        f.u32((int) fitTs(endSec));

        // ---- record（local 1）----
        JSONArray samples = act.optJSONArray("samples");
        boolean hasSamples = samples != null && samples.length() > 0;

        f.def(1, MSG_RECORD, new int[][]{
            {253, 4, T_UINT32},  // timestamp
            {3, 1, T_UINT8},     // heart_rate
            {4, 1, T_UINT8},     // cadence
            {5, 4, T_UINT32},    // distance (cm)
            {6, 2, T_UINT16},    // speed (mm/s)
            {2, 2, T_UINT16},    // altitude (raw)
        });

        if (hasSamples) {
            for (int i = 0; i < samples.length(); i++) {
                JSONObject s = samples.optJSONObject(i);
                if (s == null) continue;
                long t = s.optLong("t", 0) / 1000;
                if (t <= 0) continue;
                f.u8(1);
                f.u32((int) fitTs(t));
                int hr = s.has("hr") ? (int) Math.round(s.optDouble("hr")) : 255;
                f.u8(hr > 0 && hr < 255 ? hr : 255);
                int cad = s.has("cadence") ? (int) Math.round(s.optDouble("cadence")) : 255;
                f.u8(cad > 0 && cad < 255 ? cad : 255);
                double dist = s.optDouble("distance", -1);
                f.u32(dist >= 0 ? Math.round(dist * 100) : 0xFFFFFFFFL);
                double spd = s.optDouble("speed", -1);
                f.u16(spd >= 0 ? (int) Math.round(spd * 1000) : 0xFFFF);
                double alt = s.optDouble("altitude", -99999);
                f.u16(alt > -1000 ? (int) Math.round((alt + 500) * 5) : 0xFFFF);
            }
        } else {
            // 没有逐点采样：写起止两条，保证文件结构合法
            f.u8(1);
            f.u32((int) fitTs(startSec));
            f.u8(255); f.u8(255);
            f.u32(0);
            f.u16(0);
            f.u16(0xFFFF);

            f.u8(1);
            f.u32((int) fitTs(endSec));
            f.u8(avgHr > 0 ? avgHr : 255);
            f.u8(255);
            f.u32(Math.round(distanceM * 100));
            f.u16(elapsed > 0 ? (int) Math.round(distanceM / elapsed * 1000) : 0);
            f.u16(0xFFFF);
        }

        // ---- lap（local 2）----
        f.def(2, MSG_LAP, new int[][]{
            {253, 4, T_UINT32},
            {2, 4, T_UINT32},
            {7, 4, T_UINT32},   // total_elapsed_time (ms → 这里用秒*1000 会溢出，用秒)
            {8, 4, T_UINT32},   // total_timer_time
            {9, 4, T_UINT32},   // total_distance (cm)
            {13, 4, T_UINT32},  // total_calories
            {16, 1, T_UINT8},   // avg_hr
            {17, 1, T_UINT8},   // max_hr
        });
        f.u8(2);
        f.u32((int) fitTs(endSec));
        f.u32((int) fitTs(startSec));
        f.u32(elapsed * 1000L);
        f.u32(elapsed * 1000L);
        f.u32(Math.round(distanceM * 100));
        f.u32(Math.round(calories));
        f.u8(avgHr > 0 ? avgHr : 255);
        f.u8(maxHr > 0 ? maxHr : 255);

        // ---- session（local 3）----
        f.def(3, MSG_SESSION, new int[][]{
            {253, 4, T_UINT32},
            {2, 4, T_UINT32},   // start_time
            {5, 1, T_ENUM},     // sport
            {7, 4, T_UINT32},   // total_elapsed_time
            {8, 4, T_UINT32},   // total_timer_time
            {9, 4, T_UINT32},   // total_distance
            {11, 4, T_UINT32},  // total_calories
            {16, 1, T_UINT8},
            {17, 1, T_UINT8},
            {22, 4, T_UINT32},  // total_ascent
            {23, 4, T_UINT32},  // total_descent
            {34, 2, T_UINT16},  // num_laps
        });
        f.u8(3);
        f.u32((int) fitTs(endSec));
        f.u32((int) fitTs(startSec));
        f.u8(sport);
        f.u32(elapsed * 1000L);
        f.u32(elapsed * 1000L);
        f.u32(Math.round(distanceM * 100));
        f.u32(Math.round(calories));
        f.u8(avgHr > 0 ? avgHr : 255);
        f.u8(maxHr > 0 ? maxHr : 255);
        f.u32(Math.round(Math.max(0, ascent)));
        f.u32(Math.round(Math.max(0, descent)));
        f.u16(1);

        // ---- activity（local 4）----
        f.def(4, MSG_ACTIVITY, new int[][]{
            {253, 4, T_UINT32},
            {1, 2, T_UINT16},   // num_sessions
            {5, 4, T_UINT32},   // local_timestamp
        });
        f.u8(4);
        f.u32((int) fitTs(endSec));
        f.u16(1);
        f.u32((int) fitTs(endSec));

        return f.finish();
    }

    /** 拼 14 字节头 + 校验，返回完整 FIT 字节 */
    private byte[] finish() throws Exception {
        byte[] data = buf.toByteArray();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        // header
        out.write(14);                  // header size
        out.write(0x10);                // protocol 1.0
        out.write(0x34); out.write(0x08); // profile 21.24 ≈ 0x0834
        writeLE(out, data.length, 4);   // data size
        out.write('.'); out.write('F'); out.write('I'); out.write('T');
        int hdrCrc = crc16(java.util.Arrays.copyOf(out.toByteArray(), 12), 0, 12);
        writeLE(out, hdrCrc, 2);
        // data
        out.write(data);
        // 文件 CRC（可选，但推荐）
        byte[] all = out.toByteArray();
        int fileCrc = crc16(all, 0, all.length);
        writeLE(out, fileCrc, 2);
        return out.toByteArray();
    }

    private static void writeLE(ByteArrayOutputStream out, int v, int bytes) {
        for (int i = 0; i < bytes; i++) out.write((v >> (8 * i)) & 0xFF);
    }

    /** FIT 用的 CRC-16（多项式 0xA001，初值 0） */
    private static int crc16(byte[] data, int off, int len) {
        int crc = 0;
        for (int i = off; i < off + len; i++) {
            crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[i]) & 0xFF];
        }
        return crc & 0xFFFF;
    }
    private static final int[] CRC_TABLE = new int[256];
    static {
        for (int i = 0; i < 256; i++) {
            int c = i;
            for (int j = 0; j < 8; j++) c = ((c & 1) != 0) ? ((c >>> 1) ^ 0xA001) : (c >>> 1);
            CRC_TABLE[i] = c;
        }
    }

    /** 华为 activityType → FIT sport 枚举（1 running 2 cycling 5 swimming 0 generic 等） */
    static int mapSport(int type) {
        if (type == 56 || type == 57 || type == 128 || type == 130) return 1; // running
        if (type == 13 || type == 97 || type == 92) return 2;                  // cycling
        if (type == 81 || type == 82 || type == 83) return 5;                  // swimming
        if (type == 90 || type == 127 || type == 45) return 0;                 // walking → generic
        if (type == 30 || type == 129) return 17;                              // hiking
        return 0;                                                             // generic
    }

    // ---------------- 对外：打包导出 ----------------

    /**
     * 导出为 zip。返回保存路径，失败抛异常。
     * spec: {"name":"tricy-fit-20260101","activities":[{...}]}
     */
    static String exportZip(File dir, String baseName, JSONArray acts) throws Exception {
        if (!dir.exists()) dir.mkdirs();
        String safe = baseName.replaceAll("[^A-Za-z0-9_\\-]", "_");
        File zipFile = new File(dir, safe + ".zip");

        ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(zipFile));
        int okCount = 0;
        try {
            for (int i = 0; i < acts.length(); i++) {
                JSONObject a = acts.optJSONObject(i);
                if (a == null) continue;
                byte[] fit = build(a);
                if (fit == null) continue;
                String name = String.format("tricy_%02d_%s.fit", i + 1, safeActivityId(a));
                zos.putNextEntry(new ZipEntry(name));
                zos.write(fit);
                zos.closeEntry();
                okCount++;
            }
        } finally {
            zos.close();
        }
        if (okCount == 0) {
            zipFile.delete();
            throw new Exception("没有可导出的运动记录");
        }
        return zipFile.getAbsolutePath() + "|" + okCount;
    }

    private static String safeActivityId(JSONObject a) {
        long st = a.optLong("startTime", 0) / 1000;
        int type = a.optInt("activityType", 0);
        return type + "_" + st;
    }
}
