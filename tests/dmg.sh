#!/bin/bash
# Packs the built app into a disk image: tests/dmg.sh. Prints where it is.
set -euo pipefail
cd "$(dirname "$0")/.."
app=src-tauri/target/release/bundle/macos/Workprint.app
image=dist/Workprint-$(plutil -extract CFBundleShortVersionString raw $app/Contents/Info.plist)-arm64.dmg
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p dist
ditto $app "$work/Workprint.app"; ln -s /Applications "$work/Applications"
hdiutil create -quiet -ov -volname Workprint -srcfolder "$work" -format UDZO "$image"
hdiutil verify -quiet "$image"
echo "$image"
