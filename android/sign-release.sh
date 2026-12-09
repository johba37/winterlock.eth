#!/usr/bin/env bash
# Builds the release APK and signs it with the release key:
#   app/build/outputs/apk/release/winterlock-admin-<version>.apk
# The key and its password stay outside the repository, in files only their owner can read:
#   WINTERLOCK_ANDROID_KEYSTORE   (default ~/.config/winterlock/android-release.p12, alias winterlock-admin)
#   WINTERLOCK_ANDROID_PASS_FILE  (default ~/.config/winterlock/android-release.pass)
# apksigner reads the password from that file, so it never appears on a command line. The APK is
# signed with schemes v1, v2 and v3, so Android 6 (the app's minimum) checks it too. Afterwards the
# script prints the signer's certificate; its SHA-256 must be the one in README.md.
# usage: android/sign-release.sh [--no-build]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ks="${WINTERLOCK_ANDROID_KEYSTORE:-$HOME/.config/winterlock/android-release.p12}"
pass="${WINTERLOCK_ANDROID_PASS_FILE:-$HOME/.config/winterlock/android-release.pass}"
[ -r "$ks" ] || { echo "no keystore at $ks" >&2; exit 1; }
[ -r "$pass" ] || { echo "no password file at $pass" >&2; exit 1; }

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
# JDK 17 for Gradle and apksigner: JAVA_HOME, else ~/Android/jdk-17 when it is there
if [ -z "${JAVA_HOME:-}" ] && [ -x "$HOME/Android/jdk-17/bin/java" ]; then export JAVA_HOME="$HOME/Android/jdk-17"; fi
[ -n "${JAVA_HOME:-}" ] && export PATH="$JAVA_HOME/bin:$PATH"
bt="$sdk/build-tools/35.0.0"
[ -x "$bt/apksigner" ] || { echo "no build-tools 35.0.0 under $sdk" >&2; exit 1; }

cd "$here"
if [ "${1:-}" != "--no-build" ]; then
  ./gradlew -q assembleRelease
fi
version="$(sed -n 's/.*versionName = "\(.*\)".*/\1/p' app/build.gradle.kts)"
dir=app/build/outputs/apk/release
unsigned="$dir/app-release-unsigned.apk"
[ -f "$unsigned" ] || { echo "no $unsigned" >&2; exit 1; }
aligned="$dir/app-release-aligned.apk"
out="$dir/winterlock-admin-$version.apk"

"$bt/zipalign" -P 16 -f 4 "$unsigned" "$aligned"
"$bt/apksigner" sign --ks "$ks" --ks-key-alias winterlock-admin --ks-pass "file:$pass" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out "$out" "$aligned"
rm -f "$aligned" "$out.idsig"
"$bt/apksigner" verify --verbose --print-certs "$out" | grep -E '^Verified using|^Signer #1 certificate (DN|SHA-256)'
echo "$out"
