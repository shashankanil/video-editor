#!/bin/bash
# Builds a debug copy, opens it with a throwaway library, and presses its buttons.
set -euo pipefail
cd "$(dirname "$0")/.."
home=${1:?usage: tests/run.sh <folder> [setup.mjs]}
(cd src-tauri && cargo build 2>&1 | grep -E "^(warning|error)" -A8 || true)
pkill -f "target/debug/workprint" || true
WORKPRINT_HOME=$home ./src-tauri/target/debug/workprint > "$home/app.log" 2>&1 &
for _ in $(seq 40); do curl -qs -o /dev/null http://127.0.0.1:47800/mcp && break; sleep .25; done
sleep 1.5
node tests/ui.mjs "$home" "${WINDOW:-}"
