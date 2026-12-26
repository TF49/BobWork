#!/usr/bin/env bash
# Mount a finished Bob Work DMG read-only and check what users and the in-app
# updater rely on: one "Bob Work.app", its version, processor type and code
# signature. The updater refuses a DMG that fails any of these.
# Usage: scripts/check-macos-dmg.sh <dmg> <version> <arm64|x64>
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <dmg> <version> <arm64|x64>" >&2
  exit 2
fi
dmg="$1"
version="$2"
case "$3" in
  arm64) machine=arm64 ;;
  x64) machine=x86_64 ;;
  *) echo "Unknown processor type: $3" >&2; exit 2 ;;
esac

work="$(mktemp -d)"
mount="$work/image"
mkdir "$mount"
cleanup() {
  if mount | grep -qF " $mount "; then hdiutil detach "$mount" -force >/dev/null || true; fi
  rmdir "$mount" "$work" 2>/dev/null || true
}
trap cleanup EXIT
# mount(8) prints resolved paths, so /var must become /private/var before the comparison above.
work="$(cd "$work" && pwd -P)"
mount="$work/image"

hdiutil attach "$dmg" -readonly -nobrowse -noautoopen -mountpoint "$mount" >/dev/null

shopt -s nullglob
apps=("$mount"/*.app)
if [ "${#apps[@]}" -ne 1 ] || [ "${apps[0]}" != "$mount/Bob Work.app" ]; then
  echo "Expected exactly Bob Work.app in the DMG, found: ${apps[*]##*/}" >&2
  exit 1
fi
app="${apps[0]}"
plist="$app/Contents/Info.plist"

expect() {
  if [ "$2" != "$3" ]; then
    echo "$1 is '$2', expected '$3'." >&2
    exit 1
  fi
  echo "$1: $2"
}
expect "Bundle identifier" "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" com.bobapi.bobwork.harness
expect "Version" "$(plutil -extract CFBundleShortVersionString raw -o - "$plist")" "$version"
expect "Processor type" "$(lipo -archs "$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw -o - "$plist")")" "$machine"
codesign --verify --deep "$app"
echo "Code signature: valid"
