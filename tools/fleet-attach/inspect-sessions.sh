#!/bin/sh
# Read-only. Run as root on Macked. Prints server base directories and sqlite sizes.
# Does not copy databases, restart servers, or print tokens.
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "need_root" >&2
  exit 1
fi
SSH="/usr/bin/ssh"
for HOST_NAME in mack p1 apex; do
  echo "---- $HOST_NAME ----"
  "$SSH" -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes \
    "${HOST_NAME}.bee-lime.ts.net" /bin/sh -s <<'EOF'
set -eu
cd /
export PATH="/run/current-system/sw/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
echo "remote_user=$(id -un)"
ps -ax -o args= 2>/dev/null | awk '/t3 serve/ && $0 !~ /awk/ { print }' || true
python3 - <<'PY' || true
import os, sqlite3
roots = ["/Users", "/home", "/root", "/var/lib", "/nix/var"]
seen = []
for root in roots:
    if not os.path.isdir(root):
        continue
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in {".git", "node_modules", "nix", "store"}]
        if "statev2.sqlite" in filenames:
            seen.append(os.path.join(dirpath, "statev2.sqlite"))
        if dirpath.count(os.sep) - root.count(os.sep) > 7:
            dirnames.clear()
for path in seen:
    try:
        size = os.path.getsize(path)
    except OSError:
        continue
    threads = "query_fail"
    try:
        uri = "file:" + path + "?mode=ro"
        con = sqlite3.connect(uri, uri=True)
        try:
            threads = con.execute("select count(*) from orchestration_v2_projection_threads").fetchone()[0]
        except sqlite3.Error:
            threads = "no_thread_table"
        finally:
            con.close()
    except Exception:
        threads = "unreadable"
    print(f"sqlite bytes={size} threads={threads} path={path}")
if not seen:
    print("sqlite_none")
PY
EOF
done
