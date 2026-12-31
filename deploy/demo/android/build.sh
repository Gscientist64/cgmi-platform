#!/bin/sh
# Runs inside the container. /app is this folder (read only), /out receives the APK and keeps the signing key and google-services.json.
# "practice" is used once while making the image: invented settings, and the result is thrown away.
set -eu
rm -rf /tmp/app; cp -r /app /tmp/app; cd /tmp/app; offline=--offline; out=/out; number=$1
if [ "$1" = practice ]; then
  offline=; out=/tmp/practice; number=1; mkdir -p $out
  echo '{"project_info":{"project_number":"1","project_id":"practice"},"client":[{"client_info":{"mobilesdk_app_id":"1:1:android:1","android_client_info":{"package_name":"org.cgmi.demo"}},"api_key":[{"current_key":"practice"}]}]}' > $out/google-services.json
fi
[ -s $out/app-topic.txt ] || echo "cgmi-demo-$(tr -dc a-z0-9 < /dev/urandom | head -c 32)" > $out/app-topic.txt
# These identify the project to Firebase. They are not secret, but they are the owner's, so they stay out of git.
python3 - $out > res/values/settings.xml <<'PY'
import json, sys
from xml.sax.saxutils import escape
g = json.load(open(sys.argv[1] + "/google-services.json", encoding="utf-8")); c = next(c for c in g["client"] if c["client_info"]["android_client_info"]["package_name"] == "org.cgmi.demo")
values = {"topic": open(sys.argv[1] + "/app-topic.txt").read().strip(), "google_app_id": c["client_info"]["mobilesdk_app_id"], "gcm_defaultSenderId": g["project_info"]["project_number"], "google_api_key": c["api_key"][0]["current_key"], "project_id": g["project_info"]["project_id"]}
print('<?xml version="1.0" encoding="utf-8"?>\n<resources>' + "".join(f'<string name="{k}" translatable="false">{escape(v)}</string>' for k, v in values.items()) + "</resources>")
PY
[ -f $out/android-key.jks ] || keytool -genkeypair -keystore $out/android-key.jks -storepass cgmi-demo -keypass cgmi-demo -alias demo -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=CGMI Demo" 2> /dev/null
gradle $offline -q assembleRelease -Pnumber="$number" -Pkey=$out/android-key.jks
cp build/outputs/apk/release/cgmi-demo-release.apk $out/CGMI-demo.apk
tools=$(ls -d $ANDROID_HOME/build-tools/* | tail -1)
$tools/apksigner verify --verbose --min-sdk-version 26 $out/CGMI-demo.apk | grep -E '^Verif|v[23] scheme'; $tools/aapt2 dump badging $out/CGMI-demo.apk | grep -E '^package|dkVersion|launchable|uses-perm'; ls -l $out/CGMI-demo.apk
