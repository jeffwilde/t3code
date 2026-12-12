#!/usr/bin/env bash
# Build the four RoboCode catalog APKs (one per ABI) from this checkout, and refuse to leave behind
# any APK that is not a fleet build. This is the only way a RoboCode Android release is built.
#
#   apps/mobile/scripts/build-robocode-android.sh <versionName> <versionCode> <output-dir> [--allow-dirty]
#
# Why one script: the app is a stock "T3 Code" app unless the fleet environment is present
# (T3CODE_FLEET_NO_CLOUD=1 and what goes with it) when the JS bundle and the embedded app.config are
# made. Releases 2.9.9-2.9.11 were built by running gradle in a leftover android/ directory without
# it: the manifest still said RoboCode, the app said T3 Code and showed a Beta badge.
#
# A second way to ship a stock bundle is a stale Metro transform cache (it is keyed on file contents, not
# on this environment); metro.config.js puts the environment in the cache key, and the verifier reads a
# build-flavor marker out of the bundle itself.
#
# It does what the 2.9.6-2.9.8 builds did: fleet environment, `expo prebuild --clean`,
# robocode-fleet-gradle.py (versionCode, signing with the fleet key, per-ABI splits), assembleRelease.
# Then it checks every APK (package, versionCode, versionName, label, signer, embedded app.config).
set -euo pipefail

usage() { sed -n '2,15p' "$0" >&2; exit 64; }
[ $# -ge 3 ] || usage
version_name=$1
version_code=$2
out=$3
shift 3
allow_dirty=0
for arg in "$@"; do
  case "$arg" in
    --allow-dirty) allow_dirty=1 ;;
    *) usage ;;
  esac
done
case "$version_name" in [0-9]*.[0-9]*.[0-9]*) ;; *) echo "versionName must look like 2.9.12" >&2; exit 64 ;; esac
case "$version_code" in ''|*[!0-9]*) echo "versionCode must be a number" >&2; exit 64 ;; esac

here=$(cd "$(dirname "$0")" && pwd)
mobile=$(cd "$here/.." && pwd)
repo=$(cd "$mobile/../.." && pwd)

# The signer every published RoboCode APK carries (public certificate digest).
signer_sha256=4f9177c5110ba4e911deb8201c277d251703750e78d3e04630518ab8f9ee0f8d
bootstrap=${T3CODE_FLEET_BOOTSTRAP_FILE:-/etc/robocode/fleet-bootstrap.json}
fleet_dir=${ROBOCODE_FLEET_DIR:-$HOME/.local/share/t3code-fleet}
sdk=${ANDROID_HOME:-$HOME/lab/work/untitled-vun-mul-bet/scratch/android-sdk}
account_client=${T3CODE_ROBO_ACCOUNT_CLIENT_SRC:-$HOME/lab/work/airlock/robo-account-client/src/main/kotlin}

die() { echo "build-robocode-android: $*" >&2; exit 1; }
[ -f "$bootstrap" ] || die "the fleet bootstrap $bootstrap is missing (it is the installation's fleet-bootstrap.json)"
[ -f "$fleet_dir/signing/t3.jks" ] && [ -f "$fleet_dir/signing/t3.password" ] || die "the fleet signing key is missing under $fleet_dir/signing"
[ -d "$account_client" ] || die "the Robo account client source $account_client is missing"
[ -d "$sdk/build-tools" ] || die "no Android SDK at $sdk"
[ ! -e "$out" ] || [ -z "$(ls -A "$out")" ] || die "$out is not empty"
mkdir -p "$out"
if [ "$allow_dirty" = 0 ] && [ -n "$(git -C "$repo" status --porcelain)" ]; then
  die "the checkout has uncommitted changes (release builds come from a commit; --allow-dirty is for trials)"
fi
commit=$(git -C "$repo" rev-parse HEAD)

# The environment of a fleet build. Nothing here is optional.
unset APP_VARIANT T3CODE_MOBILE_UPDATES_ENABLED EXPO_PUBLIC_APP_VARIANT
export T3CODE_FLEET_NO_CLOUD=1
export T3CODE_LINK_ROUTER_SCHEME=robocode
export T3CODE_LINK_ROUTER_JSON='{"scheme":"robocode","routes":[{"match":"t3-thread","target":"self"},{"match":"t3code","target":"self"},{"match":"t3code-dev","target":"self"},{"match":"t3code-preview","target":"self"},{"match":"t3code-fleet","target":"self"},{"match":"codex","target":"self"}]}'
export T3CODE_MOBILE_VERSION=$version_name
export T3CODE_FLEET_BOOTSTRAP_FILE=$bootstrap
export T3CODE_ROBO_ACCOUNT_CLIENT_SRC=$account_client
export ANDROID_HOME=$sdk ANDROID_SDK_ROOT=$sdk
export GRADLE_USER_HOME=${GRADLE_USER_HOME:-$HOME/.gradle}
export JAVA_HOME=${JAVA_HOME:-/nix/store/sv1a2l1bxzxh63rhy64fgds4hiy1awaj-zulu-ca-jdk-17.0.19}
export CI=1 EXPO_NO_GIT_STATUS=1
# The repository's pinned Node first: another Node fails bundling with EBADF.
node_wanted=$(sed -n 's/.*"node": "\([0-9.]*\)".*/\1/p' "$repo/package.json" | head -1)
node_bin=$HOME/.local/share/vite-plus/js_runtime/node/$node_wanted/bin
[ -x "$node_bin/node" ] || die "Node $node_wanted (the repository's pin) is not at $node_bin"
export PATH="$node_bin:$JAVA_HOME/bin:$PATH"
echo "build-robocode-android: $version_name ($version_code) from $commit, fleet environment set"

cd "$mobile"
rm -rf android
./node_modules/.bin/expo prebuild --clean --platform android
grep -q "applicationId 'ai.robo.t3code'" android/app/build.gradle || die "prebuild did not produce the ai.robo.t3code application id: this was not a fleet prebuild"
python3 -I "$here/robocode-fleet-gradle.py" android/app/build.gradle "$version_code"
(cd android && ./gradlew :app:assembleRelease --console=plain)

bt=$sdk/build-tools/$(ls "$sdk/build-tools" | sort -V | tail -1)
abis=(arm64-v8a armeabi-v7a x86 x86_64)
for abi in "${abis[@]}"; do
  apk=android/app/build/outputs/apk/release/app-$abi-release.apk
  [ -f "$apk" ] || die "$apk was not built"
  badging=$("$bt/aapt2" dump badging "$apk")
  grep -q "^package: name='ai.robo.t3code' versionCode='$version_code' versionName='$version_name'" <<<"$badging" || die "$abi: wrong package, versionCode or versionName"
  grep -q "^application-label:'RoboCode'" <<<"$badging" || die "$abi: the launcher label is not RoboCode"
  grep -q "^native-code: '$abi'$" <<<"$badging" || die "$abi: wrong native code"
  digest=$("$bt/apksigner" verify --print-certs "$apk" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1)
  [ "$digest" = "$signer_sha256" ] || die "$abi: signer $digest is not the fleet signer"
  python3 -I "$here/verify-robocode-apk.py" "$apk" "$version_name" "$commit" "$bootstrap" || die "$abi: not a fleet build"
  cp "$apk" "$out/ai.robo.t3code_$version_code+$abi.apk"
done
(cd "$out" && shasum -a 256 ./*.apk | sed 's#\./##' > SHA256SUMS)
printf '{"package":"ai.robo.t3code","versionCode":%s,"versionName":"%s","abis":["arm64-v8a","armeabi-v7a","x86","x86_64"],"signer":"MATCH","fleetBuild":"VERIFIED","sourceRev":"%s","checked":"%s"}\n' \
  "$version_code" "$version_name" "${commit:0:10}" "$(date +%F)" > "$out/apk.json"
echo "build-robocode-android: four fleet APKs in $out"
