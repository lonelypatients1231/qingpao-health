package com.tricy.health;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * App 自更新。
 *
 * 流程：
 *  1. 请求 GitHub Releases API 拿最新 tag 与 APK 附件
 *  2. 比较版本号（语义化比较，1.10.0 > 1.9.0）
 *  3. 下载 APK 到应用外部目录
 *  4. 拉起系统安装器
 *
 * 之所以自己实现而不接第三方更新库：
 *  - 项目无 Gradle，接库成本高
 *  - 只需要「查版本 + 下文件 + 拉起安装」三件事
 *
 * 注意：安装需要用户系统层面允许「安装未知来源应用」，
 * 这个权限无法由 App 自己授予，只能引导用户去设置里开。
 */
public final class Updater {

    /** 仓库（owner/name） */
    static final String REPO = "lonelypatients1231/qingpao-health";

    private Updater() {}

    /**
     * 判断 remote 是否比 current 新。
     * 语义化比较：按 '.' 切分逐段比数字，段数不同时短的补 0。
     * 不能直接字符串比大小 —— "1.10.0" 字符串上小于 "1.9.0"。
     */
    static boolean isNewer(String remote, String current) {
        if (remote == null || remote.isEmpty()) return false;
        if (current == null || current.isEmpty()) return true;
        try {
            String[] r = remote.trim().split("[.\\-+]");
            String[] c = current.trim().split("[.\\-+]");
            int len = Math.max(r.length, c.length);
            for (int i = 0; i < len; i++) {
                int ri = parseIntSafe(i < r.length ? r[i] : "0");
                int ci = parseIntSafe(i < c.length ? c[i] : "0");
                if (ri > ci) return true;
                if (ri < ci) return false;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private static int parseIntSafe(String s) {
        try {
            // 只取前导数字（"0-beta" → 0）
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < s.length(); i++) {
                char ch = s.charAt(i);
                if (ch >= '0' && ch <= '9') sb.append(ch);
                else break;
            }
            return sb.length() == 0 ? 0 : Integer.parseInt(sb.toString());
        } catch (Exception e) {
            return 0;
        }
    }

    /**
     * 下载 APK 到公共 Download 目录（用户也能直接找到），返回本地路径。
     * 放公共目录的好处：安装时不需要 FileProvider，用户还能自行重试。
     */
    static String download(Context c, String urlStr, String fileName) {
        HttpURLConnection conn = null;
        try {
            // 存 app 私有外部目录：无需存储权限，安装时由 ApkProvider 以 content:// 提供。
            // 装完会被 cleanupOldApks 自动删掉，不占空间也不留垃圾。
            File dir = c.getExternalFilesDir(null);
            if (dir == null) dir = c.getCacheDir();
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, fileName);
            if (out.exists()) out.delete();

            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "Qingpao-Health");
            int code = conn.getResponseCode();
            if (code != 200) {
                Logger.w("Update", "下载 HTTP " + code);
                return null;
            }
            InputStream in = conn.getInputStream();
            FileOutputStream fo = new FileOutputStream(out);
            byte[] buf = new byte[16384];
            int n;
            long total = 0;
            while ((n = in.read(buf)) > 0) {
                fo.write(buf, 0, n);
                total += n;
            }
            fo.close();
            in.close();
            Logger.i("Update", "下载 " + total + " 字节");
            return out.getAbsolutePath();
        } catch (Exception e) {
            Logger.e("Update", "下载异常", e);
            return null;
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignore) { }
        }
    }

    /**
     * 清理残留的更新包。
     *
     * 调用时机：每次 App 启动完成登录检查之后。
     * 原因：APK 已安装成功就不需要留着；下载中断的残包也该清掉。
     * 只删本应用私有目录里的 .apk，不碰用户其他文件。
     */
    static int cleanupOldApks(Context c) {
        int n = 0;
        try {
            File[] dirs = {c.getExternalFilesDir(null), c.getCacheDir()};
            for (File dir : dirs) {
                if (dir == null || !dir.isDirectory()) continue;
                File[] fs = dir.listFiles();
                if (fs == null) continue;
                for (File f : fs) {
                    if (f == null || !f.isFile()) continue;
                    String nm = f.getName().toLowerCase();
                    if (!nm.endsWith(".apk")) continue;
                    // 只删自己下载的更新包，避免误删其他用途的 apk
                    if (!nm.startsWith("qingpao-health")) continue;
                    if (f.delete()) {
                        n++;
                        Logger.i("Update", "已清理旧安装包: " + f.getName());
                    }
                }
            }
            if (n == 0) Logger.i("Update", "无需清理旧安装包");
        } catch (Exception e) {
            Logger.w("Update", "清理旧安装包失败: " + e.getMessage());
        }
        return n;
    }

    /**
     * 拉起系统安装器。
     *
     * Android 8+ 需要「安装未知来源应用」权限（按应用授权），
     * 无法由代码授予 —— 用户没开时会跳到设置页，并给出提示。
     */
    static void install(Context c, File apk) {
        try {
            if (apk == null || !apk.exists()) {
                Logger.w("Update", "APK 不存在，无法安装");
                return;
            }
            // Android 8.0+ 先检查安装权限，没有就引导用户开启。
            // canRequestPackageInstalls 是 API 26 方法，编译目标是 23，用反射调用。
            if (Build.VERSION.SDK_INT >= 26 && !canInstall(c)) {
                Logger.w("Update", "缺少「安装未知来源应用」权限，跳转设置");
                try {
                    Intent st = new Intent("android.settings.MANAGE_UNKNOWN_APP_SOURCES");
                    st.setData(Uri.parse("package:" + c.getPackageName()));
                    st.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    c.startActivity(st);
                    return;
                } catch (Exception ignore) { }
            }

            // Android 7+ 必须用 content:// （file:// 会抛 FileUriExposedException，
            // 表现就是「下载完成但没有弹出安装界面」）
            Uri uri = ApkProvider.uriFor(apk.getName());
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            c.grantUriPermission(c.getPackageName(), uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            c.startActivity(i);
            Logger.i("Update", "已拉起安装器: " + uri);
        } catch (Exception e) {
            Logger.e("Update", "安装失败（可能需要手动去 Download 点击）", e);
        }
    }

    /** API 26+ 是否允许本应用安装未知来源（反射调用，兼容低版本编译目标） */
    private static boolean canInstall(Context c) {
        try {
            Object pm = c.getPackageManager();
            java.lang.reflect.Method m =
                pm.getClass().getMethod("canRequestPackageInstalls");
            Object r = m.invoke(pm);
            return r instanceof Boolean && (Boolean) r;
        } catch (Exception e) {
            return true;   // 取不到就按「可以」处理，交给系统拦截
        }
    }

    private static void copy(File src, File dst) throws Exception {
        InputStream in = new java.io.FileInputStream(src);
        FileOutputStream out = new FileOutputStream(dst);
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.close();
        in.close();
    }
}