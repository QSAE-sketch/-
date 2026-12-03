#!/usr/bin/env bash
set -e
P="D:/.workbuddy/2026-11-10-21-12-56/apk-manager-android"
BT="/d/android-sdk/build-tools/34.0.0"
JAR="/d/android-sdk/platforms/android-34/android.jar"
JDK="/c/Program Files/Java/jdk-22/bin"
SRC="$P/app/src/main"
OUT="$P/build"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "[1/6] aapt2 compile 资源"
"$BT/aapt2.exe" compile --dir "$SRC/res" -o "$OUT/gen/res.zip"

echo "[2/6] aapt2 link（Manifest + 资源 + assets -> 基础 APK）"
"$BT/aapt2.exe" link -o "$OUT/base.apk" -I "$JAR" \
  --manifest "$SRC/AndroidManifest.xml" \
  -A "$SRC/assets" \
  --java "$OUT/gen" --min-sdk-version 21 --target-sdk-version 34 \
  "$OUT/gen/res.zip"

echo "[3/6] javac 编译 Activity"
"$JDK/javac.exe" -source 8 -target 8 -bootclasspath "$JAR" \
  -d "$OUT/classes" "$SRC/java/com/qsae/downloadmgr/MainActivity.java" \
  "$OUT/gen/com/qsae/downloadmgr/R.java" 2>&1 | grep -v "bootstrap class path" || true

echo "[4/6] d8 转 dex"
"$BT/d8.bat" --lib "$JAR" --min-api 21 --output "$OUT/dex" $(find "$OUT/classes" -name "*.class")

echo "[5/6] 合并 classes.dex 进 APK（用 Java jar 工具）"
cp "$OUT/base.apk" "$OUT/unsigned.apk"
"$JDK/jar.exe" uf "$OUT/unsigned.apk" -C "$OUT/dex" classes.dex

echo "[6/6] zipalign + apksigner 签名"
"$BT/zipalign.exe" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
java -jar "$BT/lib/apksigner.jar" sign --ks "$OUT/my-release.jks" \
  --ks-key-alias downloadmgr --ks-pass pass:123456 --key-pass pass:123456 \
  --v1-signing-enabled true --v2-signing-enabled true \
  --out "$P/下载站管理.apk" "$OUT/aligned.apk"

echo "=== 校验签名 ==="
java -jar "$BT/lib/apksigner.jar" verify --print-certs "$P/下载站管理.apk" | head -8
echo "=== APK 信息 ==="
"$BT/aapt.exe" dump badging "$P/下载站管理.apk" | grep -E "package:|sdkVersion:|targetSdkVersion:|application-label:|uses-permission" | head -8
ls -lh "$P/下载站管理.apk"
