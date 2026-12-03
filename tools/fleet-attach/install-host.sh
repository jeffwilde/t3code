#!/bin/sh
# Install the fleet attach grant beside the existing T3 base directory.
# The running server stays up. The database is not copied.
set -eu
umask 077

HOST_NAME=""
BASE=""
HOME_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST_NAME="$2"; shift 2 ;;
    --base) BASE="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    *) echo "usage: install-host.sh --host NAME --base DIR --home DIR" >&2; exit 2 ;;
  esac
done

case "$HOST_NAME" in
  mack|macked|apex|p1) ;;
  *) echo "host_rejected" >&2; exit 2 ;;
esac

if [ ! -d "$BASE/userdata" ] || [ ! -f "$BASE/userdata/statev2.sqlite" ]; then
  echo "base_missing" >&2
  exit 3
fi

SHARE="$HOME_DIR/.local/share/t3code-fleet"
ATTACH="$SHARE/attach"
ALLOW="$SHARE/fleet-attach-allow"
T3="/etc/profiles/per-user/jeffwilde/bin/t3"
if [ ! -x "$T3" ]; then
  echo "t3_missing" >&2
  exit 2
fi
if [ ! -f "$ATTACH/fleet-attach.mjs" ] || [ ! -f "$ATTACH/verifyRobo.mjs" ]; then
  echo "grant_missing" >&2
  exit 2
fi
if [ ! -f "$ALLOW" ]; then
  echo "allow_missing" >&2
  exit 2
fi
chmod 700 "$SHARE" "$ATTACH"
chmod 600 "$ALLOW" "$ATTACH/fleet-attach.mjs" "$ATTACH/verifyRobo.mjs"

NODE=""
for candidate in \
  /etc/profiles/per-user/jeffwilde/bin/node \
  /run/current-system/sw/bin/node \
  "$(command -v node || true)"
do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    NODE="$candidate"
    break
  fi
done
if [ -z "$NODE" ]; then
  echo "node_missing" >&2
  exit 2
fi

ORIGIN="https://${HOST_NAME}.bee-lime.ts.net:8445"
PORT=3775
export FLEET_ATTACH_ALLOW="$ALLOW"
export FLEET_ATTACH_BASE="$BASE"
export FLEET_ATTACH_HOME="$HOME_DIR"
export FLEET_ATTACH_ORIGIN="$ORIGIN"
export FLEET_ATTACH_T3="$T3"
export FLEET_ATTACH_PORT="$PORT"
export HOME="$HOME_DIR"

start_grant_process() {
  nohup "$NODE" "$ATTACH/fleet-attach.mjs" >>"$ATTACH/attach.err" 2>&1 &
  echo $! >"$ATTACH/attach.pid"
}

threads="unknown"
if command -v sqlite3 >/dev/null 2>&1; then
  threads=$(sqlite3 "file:${BASE}/userdata/statev2.sqlite?mode=ro" "SELECT COUNT(*) FROM orchestration_v2_projection_threads;" 2>/dev/null || echo unknown)
elif command -v python3 >/dev/null 2>&1; then
  threads=$(python3 -c 'import sqlite3,sys; print(sqlite3.connect("file:"+sys.argv[1]+"?mode=ro", uri=True).execute("select count(*) from orchestration_v2_projection_threads").fetchone()[0])' "$BASE/userdata/statev2.sqlite" 2>/dev/null || echo unknown)
fi
bytes=$(wc -c < "$BASE/userdata/statev2.sqlite" | tr -d ' ')

server_matched=false
if ps -ax -o args= 2>/dev/null | grep -F -- "--base-dir $BASE" | grep -F -- "t3 serve" >/dev/null 2>&1; then
  server_matched=true
fi

if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME_DIR/Library/LaunchAgents/ai.robo.t3code.fleet-attach.plist"
  mkdir -p "$HOME_DIR/Library/LaunchAgents"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.robo.t3code.fleet-attach</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE}</string>
    <string>${ATTACH}/fleet-attach.mjs</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>FLEET_ATTACH_ALLOW</key><string>${ALLOW}</string>
    <key>FLEET_ATTACH_BASE</key><string>${BASE}</string>
    <key>FLEET_ATTACH_HOME</key><string>${HOME_DIR}</string>
    <key>FLEET_ATTACH_ORIGIN</key><string>${ORIGIN}</string>
    <key>FLEET_ATTACH_T3</key><string>${T3}</string>
    <key>FLEET_ATTACH_PORT</key><string>${PORT}</string>
    <key>HOME</key><string>${HOME_DIR}</string>
  </dict>
  <key>StandardErrorPath</key><string>${ATTACH}/attach.err</string>
  <key>StandardOutPath</key><string>${ATTACH}/attach.out</string>
</dict></plist>
EOF
  chmod 644 "$PLIST"
  UID_NUM=$(id -u)
  launchctl bootout "gui/${UID_NUM}/ai.robo.t3code.fleet-attach" >/dev/null 2>&1 || true
  # A remote shell is not the GUI session. The process still has to listen if launchd refuses.
  if launchctl bootstrap "gui/${UID_NUM}" "$PLIST" \
    && launchctl enable "gui/${UID_NUM}/ai.robo.t3code.fleet-attach" \
    && launchctl kickstart -k "gui/${UID_NUM}/ai.robo.t3code.fleet-attach"
  then
    :
  else
    start_grant_process
  fi
else
  UNIT_DIR="$HOME_DIR/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/t3-fleet-attach.service" <<EOF
[Unit]
Description=T3 fleet attach grant
[Service]
ExecStart=${NODE} ${ATTACH}/fleet-attach.mjs
Environment=FLEET_ATTACH_ALLOW=${ALLOW}
Environment=FLEET_ATTACH_BASE=${BASE}
Environment=FLEET_ATTACH_HOME=${HOME_DIR}
Environment=FLEET_ATTACH_ORIGIN=${ORIGIN}
Environment=FLEET_ATTACH_T3=${T3}
Environment=FLEET_ATTACH_PORT=${PORT}
Environment=HOME=${HOME_DIR}
Restart=always
RestartSec=2
[Install]
WantedBy=default.target
EOF
  chmod 644 "$UNIT_DIR/t3-fleet-attach.service"
  uid_num=$(id -u)
  if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/${uid_num}" ]; then
    export XDG_RUNTIME_DIR="/run/user/${uid_num}"
  fi
  if systemctl --user daemon-reload \
    && systemctl --user enable --now t3-fleet-attach.service \
    && systemctl --user restart t3-fleet-attach.service
  then
    :
  else
    # A missing user manager still gets a process. The unit file remains for the next login.
    start_grant_process
  fi
fi

sleep 1
local_status=$(curl -sS -o /dev/null -m 5 -w "%{http_code}" -X POST "http://127.0.0.1:${PORT}/v1/fleet/attach" || echo fail)
environment_status=$(curl -sS -o /dev/null -m 15 -w "%{http_code}" "${ORIGIN}/.well-known/t3/environment" || echo fail)

serve_8446=skipped
if command -v tailscale >/dev/null 2>&1; then
  if tailscale serve --bg --yes --https=8446 "http://127.0.0.1:${PORT}" >/dev/null 2>&1; then
    serve_8446=ok
  else
    serve_8446=fail
  fi
fi

cat > "$SHARE/migration-${HOST_NAME}.txt" <<EOF
host=${HOST_NAME}
base=${BASE}
sqlite_bytes=${bytes}
thread_count=${threads}
server_base_matched=${server_matched}
attach_unauthenticated=${local_status}
environment_https=${environment_status}
serve_8446=${serve_8446}
database_copied=false
server_replaced=false
EOF
chmod 644 "$SHARE/migration-${HOST_NAME}.txt"
cat "$SHARE/migration-${HOST_NAME}.txt"
