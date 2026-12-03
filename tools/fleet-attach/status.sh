#!/bin/sh
# Report whether each fleet host's T3 server and attach grant answer.
# Prints statuses only.
set -eu
for host in mack macked apex p1; do
  server=$(curl -sS -o /dev/null -m 8 -w '%{http_code}' "https://${host}.bee-lime.ts.net:8445/.well-known/t3/environment" || echo fail)
  grant=$(curl -sS -o /dev/null -m 8 -w '%{http_code}' -X POST "https://${host}.bee-lime.ts.net:8446/v1/fleet/attach" || echo fail)
  printf '%s server=%s grant=%s\n' "$host" "$server" "$grant"
done
