#!/bin/sh
# Run as root on Macked. SSH uses this host's own key and the pinned admin alias.
# The script installs the attach grant for one fleet host and does not print secrets.
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "need_root" >&2
  exit 1
fi
HOST_NAME="${1:?host}"
case "$HOST_NAME" in
  mack|apex|p1) ;;
  *) echo "host_rejected" >&2; exit 2 ;;
esac

SRC="/Users/jeffwilde/lab/work/nixfig/worktrees/t3code/jeffwilde-desktop-fleet-native"
ALLOW="/Users/jeffwilde/.local/share/t3code-fleet/fleet-attach-allow"
TARGET="${HOST_NAME}.bee-lime.ts.net"
SSH="/usr/bin/ssh"
SCP="/usr/bin/scp"

probe=$(
  "$SSH" -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes "$TARGET" 'id -un; if [ -d /home/jeffwilde ]; then echo HOME_DIR=/home/jeffwilde; elif [ -d /Users/jeffwilde ]; then echo HOME_DIR=/Users/jeffwilde; else echo HOME_DIR=; fi'
)
printf '%s\n' "$probe" | awk 'NR==1 {print "remote_user="$0} $1=="HOME_DIR=/home/jeffwilde" || $1=="HOME_DIR=/Users/jeffwilde" {print}'
home_dir=$(printf '%s\n' "$probe" | awk -F= '$1=="HOME_DIR" {print $2}' | tail -1)
if [ "$home_dir" != "/home/jeffwilde" ] && [ "$home_dir" != "/Users/jeffwilde" ]; then
  echo "remote_home_missing" >&2
  exit 3
fi

"$SSH" -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes "$TARGET" "mkdir -p '$home_dir/.local/share/t3code-fleet/attach' && chown -R jeffwilde '$home_dir/.local/share/t3code-fleet' && chmod 700 '$home_dir/.local/share/t3code-fleet' '$home_dir/.local/share/t3code-fleet/attach'"

"$SCP" -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes \
  "$SRC/tools/fleet-attach/fleet-attach.mjs" \
  "$SRC/packages/client-runtime/src/fleet/verifyRobo.mjs" \
  "$SRC/tools/fleet-attach/install-host.sh" \
  "$ALLOW" \
  "root@${TARGET}:${home_dir}/.local/share/t3code-fleet/attach/"

"$SSH" -o BatchMode=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=yes "$TARGET" /bin/sh -s <<EOF
set -eu
cd /
home_dir='$home_dir'
mv "\$home_dir/.local/share/t3code-fleet/attach/fleet-attach-allow" "\$home_dir/.local/share/t3code-fleet/fleet-attach-allow"
chown jeffwilde "\$home_dir/.local/share/t3code-fleet/fleet-attach-allow" "\$home_dir/.local/share/t3code-fleet/attach/fleet-attach.mjs" "\$home_dir/.local/share/t3code-fleet/attach/verifyRobo.mjs" "\$home_dir/.local/share/t3code-fleet/attach/install-host.sh"
chmod 600 "\$home_dir/.local/share/t3code-fleet/fleet-attach-allow" "\$home_dir/.local/share/t3code-fleet/attach/fleet-attach.mjs" "\$home_dir/.local/share/t3code-fleet/attach/verifyRobo.mjs"
chmod 700 "\$home_dir/.local/share/t3code-fleet/attach/install-host.sh"
if [ -d /home/jeffwilde/.local/state/t3-code ]; then base=/home/jeffwilde/.local/state/t3-code
elif [ -d /Users/jeffwilde/.local/state/t3-code ]; then base=/Users/jeffwilde/.local/state/t3-code
else echo base_missing >&2; exit 3
fi
uid_num=\$(id -u jeffwilde)
runtime=""
if [ -d "/run/user/\$uid_num" ]; then runtime="/run/user/\$uid_num"; fi
dropped=0
if [ -x /run/current-system/sw/bin/runuser ]; then
  /run/current-system/sw/bin/runuser -u jeffwilde -- /usr/bin/env HOME="\$home_dir" USER=jeffwilde LOGNAME=jeffwilde XDG_RUNTIME_DIR="\$runtime" /bin/sh "\$home_dir/.local/share/t3code-fleet/attach/install-host.sh" --host '$HOST_NAME' --base "\$base" --home "\$home_dir"
  dropped=1
elif [ -x /usr/bin/sudo ] && /usr/bin/sudo -n -u jeffwilde -- /usr/bin/env HOME="\$home_dir" USER=jeffwilde LOGNAME=jeffwilde XDG_RUNTIME_DIR="\$runtime" /bin/sh "\$home_dir/.local/share/t3code-fleet/attach/install-host.sh" --host '$HOST_NAME' --base "\$base" --home "\$home_dir"; then
  dropped=1
elif [ "\$(uname)" = "Darwin" ] && [ -x /bin/launchctl ]; then
  /bin/launchctl asuser "\$uid_num" /usr/bin/env HOME="\$home_dir" USER=jeffwilde LOGNAME=jeffwilde /bin/sh "\$home_dir/.local/share/t3code-fleet/attach/install-host.sh" --host '$HOST_NAME' --base "\$base" --home "\$home_dir"
  dropped=1
fi
if [ "\$dropped" -ne 1 ]; then
  echo no_drop >&2
  exit 4
fi
tailscale_bin=""
for candidate in \
  /run/current-system/sw/bin/tailscale \
  /usr/bin/tailscale \
  /etc/profiles/per-user/jeffwilde/bin/tailscale \
  /opt/homebrew/bin/tailscale \
  /usr/local/bin/tailscale \
  /Applications/Tailscale.app/Contents/MacOS/Tailscale
do
  if [ -x "\$candidate" ]; then
    tailscale_bin=\$candidate
    break
  fi
done
if [ -n "\$tailscale_bin" ]; then
  "\$tailscale_bin" serve --bg --yes --https=8446 http://127.0.0.1:3775 >/dev/null
  echo tailscale_serve=ok
else
  echo tailscale_serve=missing
fi
EOF
