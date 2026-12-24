package com.tricy.health;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.Charset;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 华为账号密码的本地加密存储。
 *
 * 为什么这样设计：
 *  1) 华为登录是网页表单，App 无法调用它的私有加密接口，只能「代填 + 代点登录」。
 *     所以这里存的是给 WebView 自动填表用的明文凭据（加密后落盘）。
 *  2) API 23 的 android.jar stub 里没有 AndroidKeyStore，无法用系统 Keystore 保护密钥，
 *     因此用 PBKDF2-HMAC-SHA256 从「设备标识 + 固定盐」派生 AES 密钥，
 *     再用 AES/GCM/NoPadding 加密（带认证标签，防篡改）。
 *
 * 安全边界（必须在 UI 上说清楚）：
 *  - 这不是硬件级保护。设备被 root 且攻击者拿到 App 私有目录时可解密。
 *  - 密码只用于本机自动登录，不上传任何服务器。
 *  - 用户可随时在「我的」里清除。
 */
public final class CredentialStore {

    private static final String PREF = "tricy_secure";
    private static final String K_BLOB = "cred_blob";
    private static final String K_SALT = "cred_salt";
    private static final String K_ENABLED = "cred_enabled";
    private static final String K_ACCOUNT = "cred_account";

    private static final int ITERATIONS = 12000;
    private static final int KEY_BITS = 256;
    private static final int SALT_LEN = 16;
    private static final int IV_LEN = 12;
    private static final int TAG_BITS = 128;

    private CredentialStore() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    /**
     * 设备绑定因子：把凭据绑到这台机器，拷贝到别的设备无法解密。
     *
     * ⚠️ 注意：这里绝不能包含 versionName！
     * 之前把版本号拼进了因子，结果每次发新版（6.3.2 → 6.3.3）密钥就变了，
     * 用户已保存的密码全部解不开 —— 表现就是「明明保存了密码，升级后又要重输」。
     */
    private static byte[] deviceFactor(Context c) {
        StringBuilder sb = new StringBuilder();
        try {
            sb.append(android.os.Build.MODEL).append('|');
            sb.append(android.os.Build.DEVICE).append('|');
            sb.append(android.os.Build.FINGERPRINT).append('|');
            sb.append(c.getPackageName()).append('|');
        } catch (Exception ignore) { }
        return sb.toString().getBytes(Charset.forName("UTF-8"));
    }

    /** 旧版（把 versionName 拼进因子）的因子，仅用于兼容迁移旧密文 */
    private static byte[] legacyDeviceFactor(Context c, String versionName) {
        StringBuilder sb = new StringBuilder();
        try {
            sb.append(android.os.Build.MODEL).append('|');
            sb.append(android.os.Build.DEVICE).append('|');
            sb.append(android.os.Build.FINGERPRINT).append('|');
            sb.append(c.getPackageName()).append('|');
            sb.append(versionName).append('|');
        } catch (Exception ignore) { }
        return sb.toString().getBytes(Charset.forName("UTF-8"));
    }

    /** 历史上可能出现过的版本号（从 5.5.0 开始），用于尝试解旧密文 */
    private static final String[] LEGACY_VERSIONS = {
        "5.5.0", "6.0.0", "6.1.0", "6.2.0", "6.3.0", "6.3.1", "6.3.2"
    };

    private static String currentVersion(Context c) {
        try {
            android.content.pm.PackageInfo pi = c.getPackageManager()
                    .getPackageInfo(c.getPackageName(), 0);
            return pi.versionName == null ? "" : pi.versionName;
        } catch (Exception e) { return ""; }
    }

    private static byte[] salt(Context c) {
        SharedPreferences p = sp(c);
        String s = p.getString(K_SALT, null);
        if (s != null && !s.isEmpty()) {
            try { return Base64.decode(s, Base64.NO_WRAP); } catch (Exception ignore) { }
        }
        byte[] fresh = new byte[SALT_LEN];
        new SecureRandom().nextBytes(fresh);
        p.edit().putString(K_SALT, Base64.encodeToString(fresh, Base64.NO_WRAP)).apply();
        return fresh;
    }

    private static SecretKey deriveKey(Context c) throws Exception {
        return deriveKeyFrom(deviceFactor(c), c);
    }

    private static SecretKey deriveKeyFrom(byte[] factor, Context c) throws Exception {
        byte[] salt = salt(c);
        PBEKeySpec spec = new PBEKeySpec(
                new String(factor, Charset.forName("UTF-8")).toCharArray(),
                salt, ITERATIONS, KEY_BITS);
        SecretKeyFactory f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1");
        byte[] raw = f.generateSecret(spec).getEncoded();
        spec.clearPassword();
        return new SecretKeySpec(raw, "AES");
    }

    /** 保存账号密码（enabled=false 时只记账号，不存密码） */
    public static synchronized boolean save(Context c, String account, String password, boolean remember) {
        try {
            SharedPreferences p = sp(c);
            if (!remember) {
                p.edit().putBoolean(K_ENABLED, false).putString(K_ACCOUNT, account == null ? "" : account)
                        .remove(K_BLOB).apply();
                return true;
            }
            JSONObject o = new JSONObject();
            o.put("account", account == null ? "" : account);
            o.put("password", password == null ? "" : password);
            o.put("at", System.currentTimeMillis());
            byte[] plain = o.toString().getBytes(Charset.forName("UTF-8"));

            byte[] iv = new byte[IV_LEN];
            new SecureRandom().nextBytes(iv);
            Cipher ci = Cipher.getInstance("AES/GCM/NoPadding");
            ci.init(Cipher.ENCRYPT_MODE, deriveKey(c), new GCMParameterSpec(TAG_BITS, iv));
            byte[] enc = ci.doFinal(plain);

            // blob = iv | ciphertext
            byte[] blob = new byte[iv.length + enc.length];
            System.arraycopy(iv, 0, blob, 0, iv.length);
            System.arraycopy(enc, 0, blob, iv.length, enc.length);

            p.edit()
                    .putBoolean(K_ENABLED, true)
                    .putString(K_ACCOUNT, account == null ? "" : account)
                    .putString(K_BLOB, Base64.encodeToString(blob, Base64.NO_WRAP))
                    .apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 读取账号密码；没有或解密失败返回 null */
    public static synchronized String[] load(Context c) {
        try {
            SharedPreferences p = sp(c);
            if (!p.getBoolean(K_ENABLED, false)) return null;
            String b64 = p.getString(K_BLOB, null);
            if (b64 == null || b64.isEmpty()) return null;
            byte[] blob = Base64.decode(b64, Base64.NO_WRAP);
            if (blob.length <= IV_LEN) return null;

            String decoded = decryptBlob(blob, deriveKey(c));
            boolean migrated = false;
            if (decoded == null) {
                // 兼容旧版：旧密文的因子拼了 versionName。
                // 依次尝试当前版本号和历史版本号，成功就顺手迁移到新密钥。
                java.util.List<String> versions = new java.util.ArrayList<String>();
                String cur = currentVersion(c);
                if (!cur.isEmpty()) versions.add(cur);
                for (String v : LEGACY_VERSIONS) if (!versions.contains(v)) versions.add(v);
                for (String v : versions) {
                    try {
                        decoded = decryptBlob(blob, deriveKeyFrom(legacyDeviceFactor(c, v), c));
                    } catch (Exception ignore) { decoded = null; }
                    if (decoded != null) {
                        Logger.i("Cred", "旧版凭据已迁移到新密钥（原版本 " + v + "）");
                        migrated = true;
                        break;
                    }
                }
            }
            if (decoded == null) return null;
            JSONObject o = new JSONObject(decoded);
            String acc = o.optString("account", "");
            String pwd = o.optString("password", "");
            if (acc.isEmpty()) return null;
            if (migrated) {
                // 用新密钥重新落盘，避免下次还要逐个试旧版本
                try {
                    JSONObject nu = new JSONObject();
                    nu.put("account", acc);
                    nu.put("password", pwd);
                    nu.put("at", System.currentTimeMillis());
                    byte[] iv = new byte[IV_LEN];
                    new SecureRandom().nextBytes(iv);
                    Cipher ci = Cipher.getInstance("AES/GCM/NoPadding");
                    ci.init(Cipher.ENCRYPT_MODE, deriveKey(c), new GCMParameterSpec(TAG_BITS, iv));
                    byte[] enc = ci.doFinal(nu.toString().getBytes(Charset.forName("UTF-8")));
                    byte[] nb = new byte[iv.length + enc.length];
                    System.arraycopy(iv, 0, nb, 0, iv.length);
                    System.arraycopy(enc, 0, nb, iv.length, enc.length);
                    p.edit().putString(K_BLOB, Base64.encodeToString(nb, Base64.NO_WRAP)).apply();
                } catch (Exception ignore) { }
            }
            return new String[]{acc, pwd};
        } catch (Exception e) {
            return null;
        }
    }

    private static String decryptBlob(byte[] blob, SecretKey key) {
        try {
            byte[] iv = java.util.Arrays.copyOfRange(blob, 0, IV_LEN);
            byte[] enc = java.util.Arrays.copyOfRange(blob, IV_LEN, blob.length);
            Cipher ci = Cipher.getInstance("AES/GCM/NoPadding");
            ci.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            return new String(ci.doFinal(enc), Charset.forName("UTF-8"));
        } catch (Exception e) {
            return null;
        }
    }

    /** 只取账号（用于表单预填，即使不记住密码） */
    public static synchronized String account(Context c) {
        try { return sp(c).getString(K_ACCOUNT, ""); } catch (Exception e) { return ""; }
    }

    public static synchronized boolean enabled(Context c) {
        try { return sp(c).getBoolean(K_ENABLED, false); } catch (Exception e) { return false; }
    }

    /** 是否已有可用凭据（账号 + 密码都非空） */
    public static synchronized boolean hasUsable(Context c) {
        String[] v = load(c);
        return v != null && v[0] != null && !v[0].isEmpty()
                && v[1] != null && !v[1].isEmpty();
    }

    public static synchronized void clear(Context c) {
        try {
            sp(c).edit().putBoolean(K_ENABLED, false).remove(K_BLOB).remove(K_ACCOUNT).apply();
        } catch (Exception ignore) { }
    }
}