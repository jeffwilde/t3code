#!/usr/bin/env python3
"""Apply the RoboCode fleet release settings to an Expo-generated app/build.gradle.

Usage: python3 robocode-fleet-gradle.py <apps/mobile/android/app/build.gradle> <versionCode>

Sets the versionCode, adds signingConfigs.fleet (t3.jks, alias robo, password read by
Gradle from t3.password), signs release with it, and adds per-ABI splits without a universal
APK. Each edit must match exactly once or the script stops without writing.
Called by build-robocode-android.sh; do not run it by hand.
"""
import re
import sys

path, code = sys.argv[1], int(sys.argv[2])
src = open(path, encoding="utf-8").read()
if "signingConfigs.fleet" in src:
    sys.exit("already patched")
if re.search(r"ndk\s*\{[^}]*abiFilters", src):
    sys.exit("defaultConfig.ndk.abiFilters present: AGP rejects it together with splits.abi")

def sub_once(pattern, repl, text, what):
    new, n = re.subn(pattern, repl, text, count=0, flags=re.M)
    if n != 1:
        sys.exit(f"{what}: expected 1 match, found {n}")
    return new

src = sub_once(r"^(\s*)versionCode \d+\s*$", rf"\g<1>versionCode {code}", src, "versionCode")
src = sub_once(
    r"^(\s*)signingConfigs \{\n",
    "\\g<1>signingConfigs {\n"
    "\\g<1>    fleet {\n"
    '\\g<1>        storeFile file("/Users/jeffwilde/.local/share/t3code-fleet/signing/t3.jks")\n'
    '\\g<1>        def fleetPassword = file("/Users/jeffwilde/.local/share/t3code-fleet/signing/t3.password").text.trim()\n'
    "\\g<1>        storePassword fleetPassword\n"
    '\\g<1>        keyAlias "robo"\n'
    "\\g<1>        keyPassword fleetPassword\n"
    "\\g<1>    }\n",
    src,
    "signingConfigs",
)
src = sub_once(
    r"(\brelease \{\n(?:(?!^\s*\}).*\n)*?\s*)signingConfig signingConfigs\.debug",
    r"\1signingConfig signingConfigs.fleet",
    src,
    "release signingConfig",
)
src += """
// RoboCode fleet catalog: one APK per ABI, no universal APK.
def fleetReleaseAbis = (findProperty("fleetReleaseAbis") ?: "arm64-v8a,armeabi-v7a,x86,x86_64")
    .toString().split(",").collect { it.trim() }.findAll { it }
android {
    splits {
        abi {
            enable true
            reset()
            include(*fleetReleaseAbis)
            universalApk false
        }
    }
}
"""
open(path, "w", encoding="utf-8").write(src)
print(f"patched {path}: versionCode {code}, release signed with fleet, ABI splits")
