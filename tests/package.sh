#!/bin/bash
# Makes the disk image, then checks it by installing from it and exporting a film.
# tests/package.sh <folder with a library whose open film has clips>
set -euo pipefail
cd "$(dirname "$0")/.."
home=$(cd "${1:?usage: tests/package.sh <folder>}" && pwd)
app=src-tauri/target/release/bundle/macos/Workprint.app
work=$(mktemp -d)
image=dist/Workprint-$(plutil -extract CFBundleShortVersionString raw $app/Contents/Info.plist)-arm64.dmg
trap 'kill ${pid:-} 2>/dev/null || true; hdiutil detach -quiet "$work/mnt" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -p dist "$work/in" "$work/mnt"
ditto $app "$work/in/Workprint.app"; ln -s /Applications "$work/in/Applications"
hdiutil create -quiet -ov -volname Workprint -srcfolder "$work/in" -format UDZO "$image"
hdiutil verify -quiet "$image"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mnt" "$image"
ditto "$work/mnt/Workprint.app" "$work/Workprint.app"
codesign --verify --deep --strict "$work/Workprint.app"
WORKPRINT_HOME=$home "$work/Workprint.app/Contents/MacOS/workprint" & pid=$!
for n in $(seq 100); do curl -qs -o /dev/null http://127.0.0.1:47800/mcp && break; sleep .05; done
echo "open in about $((n * 50)) ms"
ask() { node tests/mcp.mjs "$home" "$@"; }
sleep 2
echo 'return 1' > "$home/eval.js"; sleep .5; test -f "$home/eval.js"; rm "$home/eval.js"; echo "test hook is off"
ask play '{"time":0}'; sleep 3; ask get_state | grep '"time"'
echo "app itself: $(($(ps -o rss= -p $pid) / 1024)) MB"
ask export; start=$SECONDS
while ask export_status | grep -q running; do sleep .5; done
ask export_status; echo "exported in $((SECONDS - start)) s"
ask export_status | grep -q done
echo "$image $(du -h "$image" | cut -f1) $(shasum -a 256 "$image" | cut -c1-16)"
