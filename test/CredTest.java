package com.tricy.health;

import org.json.JSONObject;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.Charset;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * 凭据加密：验证 AES-GCM 往返正确、密文不含明文、篡改可检测。
 * 不依赖 Android 运行时（CredentialStore 的设备因子部分在真机生效）。
 */
public class CredTest {
    static int fail = 0;
    static void ck(boolean c, String m){ System.out.println((c?"ok: ":"FAIL: ")+m); if(!c) fail++; }

    static final int ITER=12000, KEYBITS=256, IVLEN=12, TAG=128;

    static SecretKey key(String factor, byte[] salt) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(factor.toCharArray(), salt, ITER, KEYBITS);
        SecretKeyFactory f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1");
        byte[] raw = f.generateSecret(spec).getEncoded();
        spec.clearPassword();
        return new SecretKeySpec(raw, "AES");
    }

    static byte[] encrypt(String factor, byte[] salt, String plain) throws Exception {
        byte[] iv = new byte[IVLEN];
        new SecureRandom().nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key(factor, salt), new GCMParameterSpec(TAG, iv));
        byte[] enc = c.doFinal(plain.getBytes(Charset.forName("UTF-8")));
        byte[] blob = new byte[iv.length + enc.length];
        System.arraycopy(iv,0,blob,0,iv.length);
        System.arraycopy(enc,0,blob,iv.length,enc.length);
        return blob;
    }

    static String decrypt(String factor, byte[] salt, byte[] blob) throws Exception {
        byte[] iv = java.util.Arrays.copyOfRange(blob, 0, IVLEN);
        byte[] enc = java.util.Arrays.copyOfRange(blob, IVLEN, blob.length);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(factor, salt), new GCMParameterSpec(TAG, iv));
        return new String(c.doFinal(enc), Charset.forName("UTF-8"));
    }

    public static void main(String[] a) throws Exception {
        String factor = "Pixel 7|panther|fingerprint|com.tricy.health|4.0.0";
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);

        String plain = "{\"account\":\"13800138000\",\"password\":\"MyPassw0rd!\"}";

        System.out.println("--- 加密往返 ---");
        byte[] blob = encrypt(factor, salt, plain);
        ck(blob.length > plain.length(), "密文长度 " + blob.length + " > 明文");
        String back = decrypt(factor, salt, blob);
        ck(plain.equals(back), "解密结果与原文一致");

        JSONObject o = new JSONObject(back);
        ck("13800138000".equals(o.getString("account")), "账号解出正确");
        ck("MyPassw0rd!".equals(o.getString("password")), "密码解出正确");

        System.out.println("--- 密文不含明文 ---");
        String b64 = Base64.getEncoder().encodeToString(blob);
        ck(!b64.contains("13800138000"), "密文中搜不到账号");
        ck(!b64.contains("MyPassw0rd"), "密文中搜不到密码");

        System.out.println("--- 每次加密 IV 不同 ---");
        byte[] b1 = encrypt(factor, salt, plain);
        byte[] b2 = encrypt(factor, salt, plain);
        ck(!java.util.Arrays.equals(b1, b2), "两次加密结果不同（随机 IV）");
        ck(plain.equals(decrypt(factor, salt, b1)) && plain.equals(decrypt(factor, salt, b2)),
           "两个密文都能正确解密");

        System.out.println("--- 篡改检测（GCM 认证）---");
        byte[] t = blob.clone();
        t[t.length - 1] ^= 0x01;
        boolean detected = false;
        try { decrypt(factor, salt, t); } catch (Exception e) { detected = true; }
        ck(detected, "篡改密文会解密失败（而非返回脏数据）");

        System.out.println("--- 换设备无法解密 ---");
        boolean failOnOther = false;
        try { decrypt("OtherPhone|dev|x|com.tricy.health|4.0.0", salt, blob); }
        catch (Exception e) { failOnOther = true; }
        ck(failOnOther, "不同设备因子解密失败");

        System.out.println("--- 错误盐无法解密 ---");
        byte[] salt2 = new byte[16];
        new SecureRandom().nextBytes(salt2);
        boolean failOnSalt = false;
        try { decrypt(factor, salt2, blob); } catch (Exception e) { failOnSalt = true; }
        ck(failOnSalt, "不同盐解密失败");

        System.out.println("--- 非 ASCII 密码 ---");
        String zh = "{\"account\":\"user@huawei.com\",\"password\":\"密码Abc123!@#\"}";
        ck(zh.equals(decrypt(factor, salt, encrypt(factor, salt, zh))), "中文+符号密码往返正确");

        System.out.println(fail == 0 ? "\n全部通过" : "\n" + fail + " 项失败");
        System.exit(fail == 0 ? 0 : 1);
    }
}
