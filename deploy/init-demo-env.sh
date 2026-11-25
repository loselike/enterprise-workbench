#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
destination="${1:-$root/.env}"
umask 077
# Generate all secrets before opening the destination.
database=$(openssl rand -hex 24)
team_a=$(openssl rand -hex 24)
team_a_second=$(openssl rand -hex 24)
team_b=$(openssl rand -hex 24)
# noclobber protects an existing configuration even if another process creates it first.
set -C
printf '%s\n' "WB_DB_PASSWORD=$database" "WB_DEMO_TEAM_A_TOKEN=$team_a" \
  "WB_DEMO_TEAM_A_SECOND_TOKEN=$team_a_second" "WB_DEMO_TEAM_B_TOKEN=$team_b" \
  'WB_BIND_ADDRESS=127.0.0.1' 'WB_PORT=18147' > "$destination" || exit 1
printf 'Created %s\n' "$destination"
