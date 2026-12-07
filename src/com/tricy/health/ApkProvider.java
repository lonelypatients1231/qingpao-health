package com.tricy.health;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * 极简 FileProvider：把下载好的 APK 以 content:// 形式暴露给系统安装器。
 *
 * 为什么自己写而不用 androidx/support 的 FileProvider：
 * 本项目无 Gradle、不打包 support 库，APK 里没有那些类，
 * 直接在 manifest 里引用会导致安装器启动失败（ClassNotFound）。
 *
 * 只做一件事：把 content://com.tricy.health.apkprovider/<filename>
 * 映射到 app 外部私有目录下的同名文件，只读。
 */
public class ApkProvider extends ContentProvider {

    static final String AUTHORITY = "com.tricy.health.apkprovider";

    /** 构造给安装器用的 content URI */
    static Uri uriFor(String fileName) {
        return Uri.parse("content://" + AUTHORITY + "/" + Uri.encode(fileName));
    }

    @Override public boolean onCreate() { return true; }

    private File resolve(Uri uri) {
        try {
            String name = uri.getLastPathSegment();
            if (name == null || name.isEmpty()) return null;
            if (name.contains("/") || name.contains("..")) return null;   // 防目录穿越

            // 依次在几个可能的位置找：公共下载 → app 私有外部 → 缓存
            File[] dirs = {
                new File("/sdcard/Download"),
                getContext().getExternalFilesDir(null),
                getContext().getCacheDir(),
                getContext().getFilesDir(),
            };
            for (File dir : dirs) {
                if (dir == null) continue;
                File f = new File(dir, name);
                if (f.exists() && f.isFile()) return f;
            }
            return null;
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = resolve(uri);
        if (f == null) throw new FileNotFoundException("找不到文件: " + uri);
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        File f = resolve(uri);
        if (f == null) return null;
        String[] cols = projection != null ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor c = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = f.getName();
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = f.length();
            else row[i] = null;
        }
        c.addRow(row);
        return c;
    }

    @Override public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
