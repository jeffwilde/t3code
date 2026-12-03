#!/bin/sh
# Source from the fleet worktree before a RoboCode phone build.
# Sets the Liveplane reference and the local target pin. Prints nothing.
#   set -a
#   . tools/fleet-attach/phone-build-env.sh
#   set +a
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
pin="$HOME/.local/share/t3code-fleet/fleet-targets.json"
if [ ! -f "$pin" ]; then
  echo "fleet target pin missing" >&2
  exit 1
fi
T3CODE_FLEET_NO_CLOUD=1
T3CODE_FLEET_TARGETS_JSON=$(cat "$pin")
T3CODE_FLEET_LIVEPLANE_JSON='{"governingAuthorityId":"robo","liveplaneId":"nixfig","stateSetId":"fleet","audience":"https://liveplane-v1-t3fleet.robo-ai.workers.dev","exactKeys":["t3.fleet.v1"]}'
# Outer scheme this app registers. Sub-schemes and their targets live in the JSON.
# target "self" opens the link here. A scheme such as "codex" hands that sub-scheme to Codex.
T3CODE_LINK_ROUTER_SCHEME=robocode
T3CODE_LINK_ROUTER_JSON='{"scheme":"robocode","routes":[{"match":"t3-thread","target":"self"},{"match":"t3code","target":"self"},{"match":"t3code-dev","target":"self"},{"match":"t3code-preview","target":"self"},{"match":"t3code-fleet","target":"self"},{"match":"codex","target":"self"}]}'
export T3CODE_FLEET_NO_CLOUD T3CODE_FLEET_TARGETS_JSON T3CODE_FLEET_LIVEPLANE_JSON
export T3CODE_LINK_ROUTER_SCHEME T3CODE_LINK_ROUTER_JSON
unset root pin
