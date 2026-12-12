#!/usr/bin/env python3
"""Check that a built RoboCode APK is a fleet build; exit 1 and say why if it is not.

Usage: verify-robocode-apk.py <apk> <versionName> <sourceCommit> <fleet-bootstrap.json>

A phone build made without the fleet environment is a stock "T3 Code" app whose embedded
assets/app.config says so, while the native parts left over from an earlier prebuild still say
RoboCode. This reads the embedded config the app reads at runtime, so that mix cannot ship.
"""
import hashlib
import json
import sys
import zipfile

apk, version, commit, bootstrap_path = sys.argv[1:5]
failures = []


def expect(label, actual, wanted):
    if actual != wanted:
        failures.append(f"{label}: {actual!r}, expected {wanted!r}")


with zipfile.ZipFile(apk) as z:
    config = json.loads(z.read("assets/app.config"))
    shipped_bootstrap = z.read("assets/fleet-bootstrap.json")
    bundle = z.read("assets/index.android.bundle")

expect("name", config.get("name"), "RoboCode")
expect("version", config.get("version"), version)
expect("scheme", config.get("scheme"), "robocode")
expect("android.package", config.get("android", {}).get("package"), "ai.robo.t3code")
expect("updates.enabled", config.get("updates", {}).get("enabled"), False)
expect("icon", config.get("icon"), "./assets/robocode-icon.png")
expect("android.icon", config.get("android", {}).get("icon"), "./assets/robocode-icon.png")

router = config.get("extra", {}).get("linkRouter")
try:
    expect("extra.linkRouter.scheme", json.loads(router)["scheme"] if isinstance(router, str) else router["scheme"], "robocode")
except Exception as error:  # noqa: BLE001 - any shape other than a router with a scheme fails
    failures.append(f"extra.linkRouter: {router!r} ({error})")

plugins = {p[0] if isinstance(p, list) else p: p[1] if isinstance(p, list) else None for p in config.get("plugins", [])}
if "./plugins/withFleetBootstrap.cjs" not in plugins:
    failures.append("plugins: withFleetBootstrap is missing")
source = plugins.get("./plugins/withRoboDiagnosticsSourceCommit.cjs")
if source is None:
    failures.append("plugins: withRoboDiagnosticsSourceCommit is missing")
else:
    expect("source commit", source.get("commit"), commit)

with open(bootstrap_path, "rb") as f:
    wanted = f.read()
if hashlib.sha256(shipped_bootstrap).digest() != hashlib.sha256(wanted).digest():
    failures.append("assets/fleet-bootstrap.json differs from the installation's fleet-bootstrap.json")
if b"t3code-build-flavor:fleet" not in bundle or b"t3code-build-flavor:vendor" in bundle:
    failures.append("the JS bundle was not compiled with the fleet flag (stock bundle, or a stale Metro cache)")
if any(marker in bundle for marker in (b"fleetFixtureBridge", b"T3CODE_FLEET_FIXTURE", b"com.t3tools.t3code.dev")):
    failures.append("the bundle contains a fixture or dev-client marker")

if failures:
    print(f"NOT A FLEET BUILD: {apk}")
    for failure in failures:
        print(f"  - {failure}")
    sys.exit(1)
print(f"fleet build ok: {apk.rsplit('/', 1)[-1]} (RoboCode {version}, scheme robocode, source {commit[:10]})")
