#!/bin/sh
# Runs inside the container. /app is this folder (read only), /out receives the APK and keeps the signing key.
set -eu
jar=$(find /usr/lib/android-sdk /usr/share/java -name 'android.jar' -o -name 'com.android.android-23.jar' | head -1); cp -r /app /tmp/app; cd /tmp/app; mkdir -p gen classes
[ -s /out/app-topic.txt ] || echo "cgmi-demo-$(tr -dc a-z0-9 < /dev/urandom | head -c 32)" > /out/app-topic.txt
printf '<?xml version="1.0" encoding="utf-8"?>\n<resources><string name="topic">%s</string></resources>\n' "$(cat /out/app-topic.txt)" > res/values/topic.xml
aapt package -f -m -J gen -M AndroidManifest.xml -S res -I "$jar" --min-sdk-version 26 --target-sdk-version 34 --version-code "$1" --version-name "demo $1" -0 arsc -F app.apk
javac -nowarn -source 8 -target 8 -bootclasspath "$jar" -d classes $(find src gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=classes.dex classes
aapt add app.apk classes.dex > /dev/null
zipalign -f 4 app.apk aligned.apk
[ -f /out/android-key.jks ] || keytool -genkeypair -keystore /out/android-key.jks -storepass cgmi-demo -keypass cgmi-demo -alias demo -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=CGMI Demo" 2> /dev/null
apksigner sign --ks /out/android-key.jks --ks-pass pass:cgmi-demo --out /out/CGMI-demo.apk aligned.apk; rm -f /out/CGMI-demo.apk.idsig
apksigner verify --verbose --min-sdk-version 26 /out/CGMI-demo.apk | grep -E '^Verif|v[23] scheme'; aapt dump badging /out/CGMI-demo.apk | grep -E '^package|sdkVersion|target|launchable|uses-perm'
