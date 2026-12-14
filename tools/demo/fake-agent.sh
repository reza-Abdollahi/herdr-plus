#!/bin/sh
# fake-agent.sh <app> <state> <title> <msg> : reports a status (OSC 7501) and prints a few fictional lines
b64() { printf %s "$1" | base64 | tr -d '\n'; }
printf '\033]7501;state=%s:app=%s:title=%s:msg=%s\033\\' "$2" "$1" "$(b64 "$3")" "$(b64 "$4")"
printf '\n  %s · %s\n\n  > %s\n\n  %s\n\n' "$1" "$2" "$3" "$4"
sleep 100000 &
sleep_pid=$!
trap 'kill "$sleep_pid" 2>/dev/null || true' EXIT
wait "$sleep_pid"
