#!/bin/sh
# Tricy 运动健康 App 构建脚本（无 Gradle，纯命令行工具链）
# 依赖：JDK、aapt2/aapt、zipalign、apksigner（Ubuntu: aapt apksigner android-sdk-build-tools android-sdk-platform-23）、r8.jar
set -e
cd "$(dirname "$0")"
AJ=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
R8=${R8_JAR:-/root/workspace/buildchain/r8.jar}
OUT=build

rm -rf "$OUT" && mkdir -p "$OUT/obj" "$OUT/gen" "$OUT/dex"
echo "== 1/6 资源编译 =="
aapt2 compile --dir res -o "$OUT/res.zip"
echo "== 2/6 资源链接 + R.java =="
aapt2 link -o "$OUT/base.apk" -I "$AJ" --manifest AndroidManifest.xml \
  --java "$OUT/gen" -A assets --auto-add-overlay "$OUT/res.zip"
echo "== 3/6 javac =="
javac -nowarn -encoding UTF-8 -source 8 -target 8 -bootclasspath "$AJ" \
  -d "$OUT/obj" $(find src "$OUT/gen" -name "*.java")
echo "== 4/6 dex =="
java -cp "$R8" com.android.tools.r8.D8 --release --lib "$AJ" --min-api 21 \
  --output "$OUT/dex" $(find "$OUT/obj" -name "*.class")
echo "== 5/6 打包 dex =="
python3 -c "
import zipfile,shutil; shutil.copy('$OUT/base.apk','$OUT/unsigned.apk')
z=zipfile.ZipFile('$OUT/unsigned.apk','a'); z.write('$OUT/dex/classes.dex','classes.dex'); z.close()"
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
echo "== 6/6 签名 =="
if [ ! -f debug.keystore ]; then
  keytool -genkeypair -keystore debug.keystore -storepass android -keypass android \
    -alias androiddebugkey -dname "CN=Tricy Health,O=Tricy,C=CN" \
    -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
fi
apksigner sign --ks debug.keystore --ks-pass pass:android --key-pass pass:android \
  --out "$OUT/Tricy-Health.apk" "$OUT/aligned.apk"
apksigner verify "$OUT/Tricy-Health.apk" && echo "完成：$OUT/Tricy-Health.apk"
