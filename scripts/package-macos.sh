#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_JSON="$REPO_ROOT/package.json"
DESKTOP_PACKAGE_JSON="$REPO_ROOT/harness/apps/desktop/package.json"
VERSION="$(node -p 'require(process.argv[1]).version' "$PACKAGE_JSON")"
DESKTOP_VERSION="$(node -p 'require(process.argv[1]).version' "$DESKTOP_PACKAGE_JSON")"
TAG="${1:-v$VERSION}"
TARGET="${2:-mac-arm64}"
PRODUCT_NAME="Bob Work"

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ || "$TAG" != "v$VERSION" || "$DESKTOP_VERSION" != "$VERSION" ]]; then
  echo "Release tag, package.json and harness/apps/desktop/package.json versions must match." >&2
  exit 1
fi
if [[ "${GITHUB_REF_TYPE:-}" == tag && "${GITHUB_REF_NAME:-}" != "$TAG" ]]; then
  echo "GitHub trigger tag must match the release tag and configured version." >&2
  exit 1
fi

case "$TARGET" in
  mac-arm64|aarch64-apple-darwin)
    DESKTOP_TARGET="mac-arm64"
    ARCH_NAME="arm64"
    BINARY_ARCH="arm64"
    ;;
  mac-x64|x86_64-apple-darwin)
    DESKTOP_TARGET="mac-x64"
    ARCH_NAME="x64"
    BINARY_ARCH="x86_64"
    ;;
  *)
    echo "Unsupported macOS release target: $TARGET" >&2
    exit 1
    ;;
esac

DMG_FILE="$REPO_ROOT/harness/apps/desktop/.desktop-build/targets/${DESKTOP_TARGET}/unsigned-artifacts/bob-work-${VERSION}-${DESKTOP_TARGET}-unsigned.dmg"
if [ ! -s "$DMG_FILE" ]; then
  echo "Exact version/architecture DMG not found: $DMG_FILE" >&2
  exit 1
fi

CHECK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/bobwork-dmg-check.XXXXXX")"
MOUNT_POINT="$CHECK_ROOT/mounted"
STAGED_DMG="$CHECK_ROOT/payload.dmg"
DMG_MOUNTED=false
cleanup_dmg_check() {
  if [[ "$DMG_MOUNTED" == true ]]; then
    if ! hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 && ! hdiutil detach -force "$MOUNT_POINT" >/dev/null 2>&1; then
      echo "Could not detach validation mount: $MOUNT_POINT" >&2
      return
    fi
  fi
  rmdir "$MOUNT_POINT" 2>/dev/null || true
  rm -f "$STAGED_DMG"
  rmdir "$CHECK_ROOT" 2>/dev/null || true
}
trap cleanup_dmg_check EXIT

mkdir "$MOUNT_POINT"
cp "$DMG_FILE" "$STAGED_DMG"
if ! hdiutil attach "$STAGED_DMG" -readonly -nobrowse -mountpoint "$MOUNT_POINT" >/dev/null; then
  echo "Cannot mount DMG for identity validation." >&2
  exit 1
fi
DMG_MOUNTED=true

APP_PATH="$MOUNT_POINT/$PRODUCT_NAME.app"
PLIST_PATH="$APP_PATH/Contents/Info.plist"
if [[ ! -d "$APP_PATH" || -L "$APP_PATH" || -L "$APP_PATH/Contents" || ! -f "$PLIST_PATH" || -L "$PLIST_PATH" ]]; then
  echo "DMG does not contain the expected application: $PRODUCT_NAME.app" >&2
  exit 1
fi

APP_VERSION="$(plutil -extract CFBundleShortVersionString raw -o - "$PLIST_PATH")"
APP_NAME="$(plutil -extract CFBundleDisplayName raw -o - "$PLIST_PATH" 2>/dev/null || plutil -extract CFBundleName raw -o - "$PLIST_PATH")"
APP_EXECUTABLE="$(plutil -extract CFBundleExecutable raw -o - "$PLIST_PATH")"
if [[ "$APP_VERSION" != "$VERSION" || "$APP_NAME" != "$PRODUCT_NAME" ]]; then
  echo "DMG application version/product identity does not match release metadata." >&2
  exit 1
fi
if [[ -z "$APP_EXECUTABLE" || "$APP_EXECUTABLE" == . || "$APP_EXECUTABLE" == .. || "$APP_EXECUTABLE" == *'/'* || "$APP_EXECUTABLE" == *'\'* ]]; then
  echo "Invalid DMG application executable name." >&2
  exit 1
fi

APP_BINARY="$APP_PATH/Contents/MacOS/$APP_EXECUTABLE"
if [[ -L "$APP_PATH/Contents/MacOS" || ! -f "$APP_BINARY" || -L "$APP_BINARY" ]]; then
  echo "DMG application binary not found: $APP_BINARY" >&2
  exit 1
fi
BINARY_ARCHS="$(lipo -archs "$APP_BINARY")"
if [[ " $BINARY_ARCHS " != *" $BINARY_ARCH "* ]]; then
  echo "DMG application binary does not match target architecture: $BINARY_ARCH (got: $BINARY_ARCHS)" >&2
  exit 1
fi

if ! hdiutil detach "$MOUNT_POINT" >/dev/null; then
  echo "Cannot detach DMG validation mount; packaging stopped." >&2
  exit 1
fi
DMG_MOUNTED=false
rmdir "$MOUNT_POINT"

ASSET_ROOT="$REPO_ROOT/release/$TAG"
TARGET_DMG="$ASSET_ROOT/BobWork-${VERSION}-macos-${ARCH_NAME}.dmg"
mkdir -p "$ASSET_ROOT"
cp "$STAGED_DMG" "$TARGET_DMG"
echo "Validated and staged macOS DMG: $TARGET_DMG"
ls -la "$ASSET_ROOT"
