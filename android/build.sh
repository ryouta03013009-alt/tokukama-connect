#!/usr/bin/env bash
# tokukama Connect APK 手動ビルド (Gradle不使用: aapt2 / javac / d8 / zipalign / apksigner)
# 前提: JDK17 と Android SDK (platform-34 / build-tools 34.0.0)
#   JAVA_HOME / ANDROID_HOME 環境変数で指定可能。未指定時は ~/workspace/tools, ~/workspace/android-sdk を探す。
set -euo pipefail

PROJ="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME="${JAVA_HOME:-$(echo "$HOME"/workspace/tools/jdk-17* 2>/dev/null | cut -d' ' -f1)}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/workspace/android-sdk}"
export PATH="$JAVA_HOME/bin:$PATH"

BT="$ANDROID_HOME/build-tools/34.0.0"
ANDROID_JAR="$ANDROID_HOME/platforms/android-34/android.jar"
SRC="$PROJ/app/src/main"
BUILD="$PROJ/build"
OUT_APK="${OUT_APK:-$HOME/workspace/your_files/tokukama-connect.apk}"
KEYSTORE="$PROJ/debug.keystore"

echo "JAVA_HOME=$JAVA_HOME"
echo "ANDROID_HOME=$ANDROID_HOME"

python3 "$PROJ/tools/make_icons.py"

rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$(dirname "$OUT_APK")"

echo "== aapt2 compile =="
"$BT/aapt2" compile --dir "$SRC/res" -o "$BUILD/compiled.zip"

echo "== aapt2 link =="
"$BT/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest "$SRC/AndroidManifest.xml" \
  --java "$BUILD/gen" \
  -o "$BUILD/unsigned.apk" \
  "$BUILD/compiled.zip"

echo "== javac =="
find "$SRC/java" "$BUILD/gen" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 11 -target 11 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD/classes" @"$BUILD/sources.txt"

echo "== d8 =="
"$BT/d8" --lib "$ANDROID_JAR" --min-api 26 \
  --output "$BUILD/dex" $(find "$BUILD/classes" -name '*.class')

echo "== package =="
cp "$BUILD/unsigned.apk" "$BUILD/with-dex.apk"
(cd "$BUILD/dex" && zip -q "$BUILD/with-dex.apk" classes.dex)
"$BT/zipalign" -f 4 "$BUILD/with-dex.apk" "$BUILD/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  echo "== generate debug keystore =="
  keytool -genkeypair -keystore "$KEYSTORE" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=tokukama,C=JP" >/dev/null 2>&1
fi

echo "== sign =="
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android \
  --out "$OUT_APK" "$BUILD/aligned.apk"

echo "== verify =="
"$BT/apksigner" verify --verbose "$OUT_APK" | head -5
"$BT/aapt2" dump badging "$OUT_APK" | head -5
ls -lh "$OUT_APK"
echo "APK built: $OUT_APK"
