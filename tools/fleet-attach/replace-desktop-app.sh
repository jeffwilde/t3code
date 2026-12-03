#!/bin/sh
# Install a fleet desktop build the way a new Android package replaces the old one.
# Quit every running copy of this bundle id whose app is not the new build, remove
# those older app bundles, and leave the new app running. The Nix t3 serve process
# stays up. Session databases are not copied.
set -eu
umask 077

if [ $# -ne 1 ] || [ ! -d "$1/Contents" ]; then
  echo "usage: replace-desktop-app.sh /path/to/RoboCode.app" >&2
  exit 2
fi

new=$(CDPATH= cd -- "$1" && pwd)
id=$(plutil -extract CFBundleIdentifier raw -o - "$new/Contents/Info.plist")
case "$id" in
  ai.robo.t3code.fleet) ;;
  *) echo "bundle_rejected" >&2; exit 2 ;;
esac

serve_pid=$(pgrep -f '/lib/t3/t3 serve' || true)

quit_app() {
  app=$1
  # Only processes whose executable lives inside this bundle. Never t3 serve.
  pgrep -lf . | while IFS= read -r line; do
    pid=${line%% *}
    [ "$pid" = "$serve_pid" ] && continue
    case "$line" in
      *"$app"/*) kill -TERM "$pid" 2>/dev/null || true ;;
    esac
  done
  i=0
  while [ "$i" -lt 8 ]; do
    still=0
    pgrep -lf . | while IFS= read -r line; do
      case "$line" in
        *"$app"/*) echo still ;;
      esac
    done | grep -q still && still=1 || true
    [ "$still" -eq 0 ] && return 0
    i=$((i + 1))
    sleep 1
  done
  pgrep -lf . | while IFS= read -r line; do
    pid=${line%% *}
    [ "$pid" = "$serve_pid" ] && continue
    case "$line" in
      *"$app"/*) kill -KILL "$pid" 2>/dev/null || true ;;
    esac
  done
}

for dir in "$HOME/Applications" /Applications; do
  [ -d "$dir" ] || continue
  for app in "$dir"/*.app; do
    [ -d "$app" ] || continue
    [ "$app" = "$new" ] && continue
    other=$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist" 2>/dev/null || true)
    [ "$other" = "$id" ] || continue
    quit_app "$app"
    rm -rf "$app"
    echo "removed=$app"
  done
done

if ! pgrep -f "$new/Contents/MacOS/" >/dev/null 2>&1; then
  open "$new"
fi
echo "running=$new"
if pgrep -f 't3 serve --base-dir' >/dev/null 2>&1; then
  echo "t3_serve=up"
else
  echo "t3_serve=absent"
fi
