#!/usr/bin/env bash
set -euo pipefail

# Usage: package-macos.sh [TAG] [TARGET]
#   TAG defaults to $RELEASE_TAG, then v<version>.
#   v<version>: validate Tauri's DMG for TARGET and sign it for the updater
#     (the multi-platform release workflow).
#   v<version>-macos.N: this repository's own Apple Silicon build. Runs
#     `pnpm tauri build --target aarch64-apple-darwin --bundles app` with
#     AI_HELPER_RELEASE_TAG=<tag> (compiled into the app for its new-version
#     notice; SKIP_BUILD=1 reuses an existing build with the same tag and
#     updater public key). Produces the DMG, PKG, signed update archive,
#     latest.json, latest.json.sig and SHA256SUMS.txt in release/<tag>.
#     AI_HELPER_MACOS_SIGNING_KEY_PATH selects the fork's updater signing key;
#     AI_HELPER_MACOS_SIGNING_KEY_PASSWORD supplies its optional passphrase.
#     AI_HELPER_MACOS_DISTRIBUTION=developer-id signs and notarizes the app
#     and DMG; this mode omits the unsigned local-use PKG.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_JSON="$REPO_ROOT/package.json"
TAURI_CONFIG="$REPO_ROOT/src-tauri/tauri.conf.json"
# node when present (CI); plutil reads the same JSON on any Mac without it.
json_field() {
  if command -v node >/dev/null 2>&1; then
    node -p 'require(process.argv[1])[process.argv[2]]' "$1" "$2"
  else
    plutil -extract "$2" raw -o - "$1" 2>/dev/null || echo undefined
  fi
}
VERSION="$(json_field "$PACKAGE_JSON" version)"
CONFIG_VERSION="$(json_field "$TAURI_CONFIG" version)"
PRODUCT_NAME="$(json_field "$TAURI_CONFIG" productName)"
PRODUCT_ID="$(json_field "$TAURI_CONFIG" identifier)"
TAG="${1:-${RELEASE_TAG:-v$VERSION}}"
TARGET="${2:-aarch64-apple-darwin}"

# vX.Y.Z-macos.N, where X.Y.Z is the configured version.
FORK_BUILD=false
if [[ "$TAG" == "v$VERSION-macos."* && "${TAG#"v$VERSION-macos."}" =~ ^(0|[1-9][0-9]*)$ ]]; then
  FORK_BUILD=true
fi
if [[ "${AI_HELPER_MACOS_DISTRIBUTION:-local}" != local && "$FORK_BUILD" != true ]]; then
  echo "The Developer ID release path requires a v<version>-macos.N tag." >&2
  exit 1
fi

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ( "$TAG" != "v$VERSION" && "$FORK_BUILD" != true ) || "$CONFIG_VERSION" != "$VERSION" ]]; then
  echo "Release tag, package.json and tauri.conf.json versions must match." >&2
  exit 1
fi
if [[ "${GITHUB_REF_TYPE:-}" == tag && "${GITHUB_REF_NAME:-}" != "$TAG" ]]; then
  echo "GitHub trigger tag must match the release tag and configured version." >&2
  exit 1
fi
if [[ -z "$PRODUCT_NAME" || "$PRODUCT_NAME" == undefined || "$PRODUCT_NAME" == *'/'* || "$PRODUCT_NAME" == *'\'* || -z "$PRODUCT_ID" || "$PRODUCT_ID" == undefined ]]; then
  echo "Missing or invalid Tauri product identity." >&2
  exit 1
fi
case "$TARGET" in
  aarch64-apple-darwin) ARCH_NAME="aarch64"; BINARY_ARCH="arm64" ;;
  x86_64-apple-darwin) ARCH_NAME="x64"; BINARY_ARCH="x86_64" ;;
  *) echo "Unsupported macOS release target: $TARGET" >&2; exit 1 ;;
esac

if [[ "$FORK_BUILD" == true ]]; then
  if [[ "$TARGET" != aarch64-apple-darwin ]]; then
    echo "vX.Y.Z-macos.N releases are Apple Silicon only (target aarch64-apple-darwin)." >&2
    exit 1
  fi
  DISTRIBUTION="${AI_HELPER_MACOS_DISTRIBUTION:-local}"
  case "$DISTRIBUTION" in
    developer-id)
      : "${AI_HELPER_MACOS_SIGNING_IDENTITY:?Developer ID Application signing identity required}"
      : "${AI_HELPER_MACOS_NOTARY_PROFILE:?notarytool keychain profile required}"
      if [[ ! "${AI_HELPER_MACOS_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]]; then
        echo "A 10-character Apple Developer Team ID is required." >&2
        exit 1
      fi
      # Verify Apple's Developer ID Application leaf OID and the expected team.
      DEVELOPER_REQUIREMENT="=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$AI_HELPER_MACOS_TEAM_ID\""
      NOTARY_ARGS=(--keychain-profile "$AI_HELPER_MACOS_NOTARY_PROFILE" --output-format json)
      if [[ -n "${AI_HELPER_MACOS_NOTARY_KEYCHAIN:-}" ]]; then
        NOTARY_ARGS+=(--keychain "$AI_HELPER_MACOS_NOTARY_KEYCHAIN")
      fi
      ;;
    local) ;;
    *) echo "Unknown macOS distribution mode: $DISTRIBUTION" >&2; exit 1 ;;
  esac
  ASSET_ROOT="$REPO_ROOT/release/$TAG"
  DMG_NAME="AI-Helper-$TAG-macOS-aarch64.dmg"
  PKG_NAME="AI-Helper-$TAG-macOS-arm64.pkg"
  ARCHIVE_NAME="AI-Helper-$TAG-macOS-$ARCH_NAME.app.tar.gz"
  SIGNING_KEY_PATH="${AI_HELPER_MACOS_SIGNING_KEY_PATH:-$HOME/.config/ai-helper/macos-updater.key}"
  PUBLIC_KEY="$REPO_ROOT/src-tauri/macos-updater.pub"
  if [[ ! -f "$SIGNING_KEY_PATH" || ! -s "$PUBLIC_KEY" ]]; then
    echo "The fork's signing key and src-tauri/macos-updater.pub are required for an update release." >&2
    exit 1
  fi
  [[ "$SIGNING_KEY_PATH" == /* ]] || SIGNING_KEY_PATH="$PWD/$SIGNING_KEY_PATH"

  # The app compiles AI_HELPER_RELEASE_TAG in (src-tauri/build.rs reruns when
  # it changes) and compares it with newer -macos.N releases.
  APP_CANDIDATES=("$REPO_ROOT/src-tauri/target/$TARGET/release/bundle/macos/$PRODUCT_NAME.app")
  if [[ "${SKIP_BUILD:-}" == 1 ]]; then
    # A plain build on an Apple Silicon Mac writes target/release/... The
    # bundle's version, architecture and embedded tag are checked below.
    APP_CANDIDATES+=("$REPO_ROOT/src-tauri/target/release/bundle/macos/$PRODUCT_NAME.app")
  else
    # The final signed app is archived below, after codesign.
    (cd "$REPO_ROOT" && AI_HELPER_RELEASE_TAG="$TAG" pnpm tauri build --target "$TARGET" --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}')
  fi
  APP_SOURCE=""
  for candidate in "${APP_CANDIDATES[@]}"; do
    if [[ -d "$candidate" && ! -L "$candidate" ]]; then APP_SOURCE="$candidate"; break; fi
  done
  if [[ -z "$APP_SOURCE" ]]; then
    echo "App bundle not found. Run: AI_HELPER_RELEASE_TAG=$TAG pnpm tauri build --target $TARGET --bundles app" >&2
    exit 1
  fi
  echo "Packaging $APP_SOURCE"

  WORK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/ai-helper-fork-package.XXXXXX")"
  MOUNT_POINT="$WORK_ROOT/mounted"
  DMG_MOUNTED=false
  NEXT_RELEASE=""
  cleanup_fork_package() {
    if [[ "$DMG_MOUNTED" == true ]] &&
      ! hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 &&
      ! hdiutil detach -force "$MOUNT_POINT" >/dev/null 2>&1; then
      echo "Could not detach validation mount: $MOUNT_POINT" >&2
      return
    fi
    if [[ -n "$NEXT_RELEASE" ]]; then rm -rf -- "$NEXT_RELEASE"; fi
    rm -rf -- "$WORK_ROOT"
  }
  trap cleanup_fork_package EXIT

  notarize_and_staple() {
    local upload="$1" target="$2" receipt="$WORK_ROOT/notarization.json" submission
    xcrun notarytool submit "$upload" "${NOTARY_ARGS[@]}" >"$receipt"
    submission="$(plutil -extract id raw -o - "$receipt")"
    echo "Awaiting Apple notarization for ${target##*/} (submission $submission)."
    if ! xcrun notarytool wait "$submission" "${NOTARY_ARGS[@]}" >"$receipt" ||
      [[ "$(plutil -extract status raw -o - "$receipt")" != Accepted ]]; then
      echo "Apple did not accept submission $submission." >&2
      xcrun notarytool log "$submission" "${NOTARY_ARGS[@]}" >&2 || true
      return 1
    fi
    xcrun stapler staple "$target"
    xcrun stapler validate "$target"
  }

  check_app_bundle() {
    local app="$1" plist="$1/Contents/Info.plist" executable binary
    if [[ ! -d "$app" || -L "$app" || -L "$app/Contents" || ! -f "$plist" || -L "$plist" ]]; then
      echo "Not the expected application bundle: $app" >&2
      return 1
    fi
    executable="$(plutil -extract CFBundleExecutable raw -o - "$plist")"
    if [[ "$(plutil -extract CFBundleShortVersionString raw -o - "$plist")" != "$VERSION" ||
      "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" != "$PRODUCT_ID" ||
      "$(plutil -extract CFBundleDisplayName raw -o - "$plist")" != "$PRODUCT_NAME" ]]; then
      echo "Application version/product identity does not match release metadata." >&2
      return 1
    fi
    if [[ -z "$executable" || "$executable" == . || "$executable" == .. || "$executable" == *'/'* || "$executable" == *'\'* ]]; then
      echo "Invalid application executable name." >&2
      return 1
    fi
    binary="$app/Contents/MacOS/$executable"
    if [[ -L "$app/Contents/MacOS" || ! -f "$binary" || -L "$binary" || "$(lipo -archs "$binary")" != "$BINARY_ARCH" ]]; then
      echo "Application binary does not match target architecture: $BINARY_ARCH" >&2
      return 1
    fi
  }

  STAGED_APP="$WORK_ROOT/dmg-root/$PRODUCT_NAME.app"
  mkdir -p "$WORK_ROOT/dmg-root" "$WORK_ROOT/pkg-root/Applications" "$WORK_ROOT/packages" "$MOUNT_POINT"
  ditto "$APP_SOURCE" "$STAGED_APP"
  check_app_bundle "$STAGED_APP"
  STAGED_BINARY="$STAGED_APP/Contents/MacOS/$(plutil -extract CFBundleExecutable raw -o - "$STAGED_APP/Contents/Info.plist")"
  if ! LC_ALL=C grep -aqF -- "AI_HELPER_FORK_BUILD[$TAG]" "$STAGED_BINARY"; then
    echo "The app was not built with AI_HELPER_RELEASE_TAG=$TAG. Rebuild without SKIP_BUILD=1." >&2
    exit 1
  fi
  if ! LC_ALL=C grep -aqF -- "$(cat "$PUBLIC_KEY")" "$STAGED_BINARY"; then
    echo "The app does not contain the fork's updater public key. Rebuild it before packaging." >&2
    exit 1
  fi
  if [[ "$DISTRIBUTION" == developer-id ]]; then
    codesign --force --options runtime --timestamp --sign "$AI_HELPER_MACOS_SIGNING_IDENTITY" "$STAGED_APP"
    codesign --verify --deep --strict --test-requirement "$DEVELOPER_REQUIREMENT" "$STAGED_APP"
    ditto -c -k --keepParent "$STAGED_APP" "$WORK_ROOT/app.zip"
    notarize_and_staple "$WORK_ROOT/app.zip" "$STAGED_APP"
  elif ! codesign -dv --verbose=2 "$STAGED_APP" 2>&1 | grep '^Authority=' >/dev/null; then
    # Preserve an existing distribution identity for local packaging.
    codesign --force --deep --sign - "$STAGED_APP"
  fi
  codesign --verify --deep --strict "$STAGED_APP"

  # DMG: the app plus an Applications link to drag it onto.
  ln -s /Applications "$WORK_ROOT/dmg-root/Applications"
  hdiutil create -quiet -fs HFS+ -format UDZO -volname "$PRODUCT_NAME" \
    -srcfolder "$WORK_ROOT/dmg-root" "$WORK_ROOT/$DMG_NAME"
  if [[ "$DISTRIBUTION" == developer-id ]]; then
    codesign --force --timestamp --sign "$AI_HELPER_MACOS_SIGNING_IDENTITY" "$WORK_ROOT/$DMG_NAME"
    notarize_and_staple "$WORK_ROOT/$DMG_NAME" "$WORK_ROOT/$DMG_NAME"
    codesign --verify --strict --test-requirement "$DEVELOPER_REQUIREMENT" "$WORK_ROOT/$DMG_NAME"
  fi
  # Inspect the bytes we will distribute, as install-macos.sh will.
  hdiutil attach "$WORK_ROOT/$DMG_NAME" -readonly -nobrowse -mountpoint "$MOUNT_POINT" >/dev/null
  DMG_MOUNTED=true
  check_app_bundle "$MOUNT_POINT/$PRODUCT_NAME.app"
  codesign --verify --deep --strict "$MOUNT_POINT/$PRODUCT_NAME.app"
  if [[ "$DISTRIBUTION" == developer-id ]]; then
    xcrun stapler validate "$MOUNT_POINT/$PRODUCT_NAME.app"
  fi
  hdiutil detach "$MOUNT_POINT" >/dev/null
  DMG_MOUNTED=false

  # PKG: installs Applications/<product>.app into the current user's home only
  # (`installer -target CurrentUserHomeDirectory`, i.e. ~/Applications), no sudo.
  if [[ "$DISTRIBUTION" == local ]]; then
    ditto "$STAGED_APP" "$WORK_ROOT/pkg-root/Applications/$PRODUCT_NAME.app"
    pkgbuild --quiet --analyze --root "$WORK_ROOT/pkg-root" "$WORK_ROOT/component.plist"
    plutil -replace 0.BundleIsRelocatable -bool false "$WORK_ROOT/component.plist"
    pkgbuild --quiet --root "$WORK_ROOT/pkg-root" --component-plist "$WORK_ROOT/component.plist" \
      --identifier "$PRODUCT_ID.pkg" --version "$VERSION" --install-location / \
      "$WORK_ROOT/packages/component.pkg"
    xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' <<<"$1"; }
    TITLE_XML="$(xml_escape "$PRODUCT_NAME")"
    cat >"$WORK_ROOT/Distribution" <<DISTRIBUTION
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>$TITLE_XML</title>
    <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
    <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
    <allowed-os-versions><os-version min="11.0"/></allowed-os-versions>
    <choices-outline>
        <line choice="default"/>
    </choices-outline>
    <choice id="default" title="$TITLE_XML">
        <pkg-ref id="$PRODUCT_ID.pkg"/>
    </choice>
    <pkg-ref id="$PRODUCT_ID.pkg" version="$VERSION">#component.pkg</pkg-ref>
</installer-gui-script>
DISTRIBUTION
    productbuild --quiet --distribution "$WORK_ROOT/Distribution" --package-path "$WORK_ROOT/packages" \
      "$WORK_ROOT/$PKG_NAME"
    if ! pkgutil --payload-files "$WORK_ROOT/$PKG_NAME" | grep -qxF "./Applications/$PRODUCT_NAME.app/Contents/Info.plist"; then
      echo "PKG payload does not contain Applications/$PRODUCT_NAME.app" >&2
      exit 1
    fi
  fi

  # Tauri's macOS updater strips the single top-level .app directory when
  # extracting. AppleDouble files outside the bundle would corrupt that layout.
  COPYFILE_DISABLE=1 /usr/bin/tar --no-mac-metadata --no-xattrs --no-acls --no-fflags \
    -czf "$WORK_ROOT/$ARCHIVE_NAME" -C "$WORK_ROOT/dmg-root" "$PRODUCT_NAME.app"
  if [[ "$DISTRIBUTION" == developer-id ]]; then
    mkdir "$WORK_ROOT/extracted"
    /usr/bin/tar -xzf "$WORK_ROOT/$ARCHIVE_NAME" -C "$WORK_ROOT/extracted"
    codesign --verify --deep --strict --test-requirement "$DEVELOPER_REQUIREMENT" "$WORK_ROOT/extracted/$PRODUCT_NAME.app"
    xcrun stapler validate "$WORK_ROOT/extracted/$PRODUCT_NAME.app"
  fi

  sign_and_verify() {
    local payload="$1"
    (
      cd "$REPO_ROOT"
      unset TAURI_PRIVATE_KEY TAURI_PRIVATE_KEY_PATH
      TAURI_PRIVATE_KEY_PASSWORD="${AI_HELPER_MACOS_SIGNING_KEY_PASSWORD:-}" \
        pnpm exec tauri signer sign --private-key-path "$SIGNING_KEY_PATH" "$payload" >/dev/null
      verifier_args=(run --quiet --locked --manifest-path "$REPO_ROOT/src-tauri/Cargo.toml")
      if [[ "$DISTRIBUTION" == developer-id ]]; then verifier_args+=(--release --target "$TARGET"); fi
      cargo "${verifier_args[@]}" --example verify-update-artifact -- "$payload" "$payload.sig" "$PUBLIC_KEY"
    )
  }
  sign_and_verify "$WORK_ROOT/$ARCHIVE_NAME"
  node - "$TAG" "$ARCH_NAME" "$ARCHIVE_NAME" "$WORK_ROOT" <<'MANIFEST'
const fs = require('node:fs');
const path = require('node:path');
const [tag, arch, name, directory] = process.argv.slice(2);
const platform = arch === 'x64' ? 'darwin-x86_64' : 'darwin-aarch64';
const signature = fs.readFileSync(path.join(directory, name + '.sig'), 'utf8').trim();
const url = `https://github.com/d100000/AI-Helper/releases/download/${tag}/${name}`;
const manifest = {
  version: tag.slice(1),
  pub_date: new Date().toISOString(),
  platforms: { [platform]: { url, signature } },
};
fs.writeFileSync(path.join(directory, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
MANIFEST
  sign_and_verify "$WORK_ROOT/latest.json"
  PAYLOADS=("$DMG_NAME" "$ARCHIVE_NAME" latest.json latest.json.sig)
  if [[ "$DISTRIBUTION" == local ]]; then PAYLOADS+=("$PKG_NAME"); fi
  (cd "$WORK_ROOT" && shasum -a 256 "${PAYLOADS[@]}" >SHA256SUMS.txt)

  # Publish one complete set on the release volume. Preserve any additional
  # files already in the directory; a failed retry leaves the previous set.
  mkdir -p "$REPO_ROOT/release"
  NEXT_RELEASE="$(mktemp -d "$REPO_ROOT/release/.$TAG.XXXXXX")"
  if [[ -L "$ASSET_ROOT" || ( -e "$ASSET_ROOT" && ! -d "$ASSET_ROOT" ) ]]; then
    echo "Unexpected release destination: $ASSET_ROOT" >&2
    exit 1
  fi
  if [[ -d "$ASSET_ROOT" ]]; then ditto "$ASSET_ROOT" "$NEXT_RELEASE"; fi
  if [[ "$DISTRIBUTION" == developer-id ]]; then rm -f -- "$NEXT_RELEASE/$PKG_NAME"; fi
  rm -f -- "$NEXT_RELEASE/$DMG_NAME.sig" "$NEXT_RELEASE/$ARCHIVE_NAME.sig"
  for name in "${PAYLOADS[@]}" SHA256SUMS.txt; do
    rm -f -- "$NEXT_RELEASE/$name"
    cp "$WORK_ROOT/$name" "$NEXT_RELEASE/$name"
  done
  /usr/bin/python3 - "$NEXT_RELEASE" "$ASSET_ROOT" <<'PUBLISH'
import ctypes
import os
import sys

staged, destination = sys.argv[1:]
if not os.path.exists(destination):
    os.rename(staged, destination)
else:
    # Darwin's RENAME_SWAP works for nonempty directories on the same volume.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(staged), os.fsencode(destination), 2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), destination)
PUBLISH
  echo "Packaged Apple Silicon release $TAG:"
  ls -la "$ASSET_ROOT"
  cat "$ASSET_ROOT/SHA256SUMS.txt"
  exit 0
fi

# A failed retry for this exact validated tag/target must not leave an earlier
# signature available for publication alongside unchecked or replaced bytes.
ASSET_ROOT="$REPO_ROOT/release/$TAG"
TARGET_DMG="$ASSET_ROOT/Bob-Work-$TAG-macOS-$ARCH_NAME.dmg"
rm -f "$TARGET_DMG.sig"

BUILD_ROOT="$REPO_ROOT/src-tauri/target/$TARGET/release"
if [ ! -d "$BUILD_ROOT" ]; then
  echo "Target-specific release directory not found: $BUILD_ROOT" >&2
  exit 1
fi

# Pinned Tauri CLI: <product>_<version>_{aarch64,x64}.dmg, containing <product>.app.
# Never relabel the first file found or fall back to another target's output.
DMG_FILE="$BUILD_ROOT/bundle/dmg/${PRODUCT_NAME}_${VERSION}_${ARCH_NAME}.dmg"
if [ ! -s "$DMG_FILE" ]; then
  echo "Exact version/architecture DMG not found: $DMG_FILE" >&2
  exit 1
fi

# Inspect the bytes we will distribute. `tauri build --bundles dmg` removes its
# intermediate .app, so checking a neighbouring build directory is insufficient.
CHECK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/ai-helper-dmg-check.XXXXXX")"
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
APP_ID="$(plutil -extract CFBundleIdentifier raw -o - "$PLIST_PATH")"
APP_NAME="$(plutil -extract CFBundleDisplayName raw -o - "$PLIST_PATH")"
APP_EXECUTABLE="$(plutil -extract CFBundleExecutable raw -o - "$PLIST_PATH")"
if [[ "$APP_VERSION" != "$VERSION" || "$APP_ID" != "$PRODUCT_ID" || "$APP_NAME" != "$PRODUCT_NAME" ]]; then
  echo "DMG application version/product identity does not match release metadata." >&2
  exit 1
fi
if [[ -z "$APP_EXECUTABLE" || "$APP_EXECUTABLE" == . || "$APP_EXECUTABLE" == .. || "$APP_EXECUTABLE" == *'/'* || "$APP_EXECUTABLE" == *'\'* ]]; then
  echo "Invalid DMG application executable name." >&2
  exit 1
fi
APP_BINARY="$APP_PATH/Contents/MacOS/$APP_EXECUTABLE"
if [[ -L "$APP_PATH/Contents/MacOS" || ! -f "$APP_BINARY" || -L "$APP_BINARY" || "$(lipo -archs "$APP_BINARY")" != "$BINARY_ARCH" ]]; then
  echo "DMG application binary does not match target architecture: $BINARY_ARCH" >&2
  exit 1
fi
if ! hdiutil detach "$MOUNT_POINT" >/dev/null; then
  echo "Cannot detach DMG validation mount; packaging stopped." >&2
  exit 1
fi
DMG_MOUNTED=false
rmdir "$MOUNT_POINT"

# This custom updater consumes DMGs, not Tauri's optional .app.tar.gz artifacts.
# With --bundles dmg the pinned CLI does not create the latter; do not require or
# relabel a leftover archive from an earlier build.
mkdir -p "$ASSET_ROOT"
# Remove only the known obsolete outputs for this exact version/architecture so
# a reused local release directory cannot re-publish an unchecked old archive.
rm -f "$ASSET_ROOT/Bob-Work-$TAG-macOS-$ARCH_NAME.app.tar.gz" \
  "$ASSET_ROOT/Bob-Work-$TAG-macOS-$ARCH_NAME.app.tar.gz.sig"
cp "$STAGED_DMG" "$TARGET_DMG"
rm -f "$TARGET_DMG.sig"
# Tauri CLI 2.8.1's standalone signer still uses these legacy env names.
SIGNING_KEY="${TAURI_SIGNING_PRIVATE_KEY:-${TAURI_PRIVATE_KEY:-}}"
SIGNING_KEY="${SIGNING_KEY#"${SIGNING_KEY%%[![:space:]]*}"}"
SIGNING_KEY="${SIGNING_KEY%"${SIGNING_KEY##*[![:space:]]}"}"
if [[ -n "$SIGNING_KEY" ]]; then
  (
    cd "$REPO_ROOT"
    if [[ -f "$SIGNING_KEY" ]]; then
      SIGNING_KEY="$(cat "$SIGNING_KEY")"
      SIGNING_KEY="${SIGNING_KEY#"${SIGNING_KEY%%[![:space:]]*}"}"
      SIGNING_KEY="${SIGNING_KEY%"${SIGNING_KEY##*[![:space:]]}"}"
    fi
    SIGNING_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD-${TAURI_PRIVATE_KEY_PASSWORD:-}}"
    while [[ "$SIGNING_PASSWORD" == *$'\r' || "$SIGNING_PASSWORD" == *$'\n' ]]; do
      SIGNING_PASSWORD="${SIGNING_PASSWORD%$'\r'}"
      SIGNING_PASSWORD="${SIGNING_PASSWORD%$'\n'}"
    done
    TAURI_PRIVATE_KEY="$SIGNING_KEY" \
      TAURI_PRIVATE_KEY_PASSWORD="$SIGNING_PASSWORD" \
      pnpm exec tauri signer sign "$TARGET_DMG"
  )
  if [ ! -s "$TARGET_DMG.sig" ]; then
    echo "Signed DMG signature not generated: $TARGET_DMG.sig" >&2
    exit 1
  fi
  echo "Copied and signed macOS DMG: $TARGET_DMG"
else
  echo "TAURI_SIGNING_PRIVATE_KEY not set; copied unsigned macOS DMG: $TARGET_DMG"
fi

ls -la "$ASSET_ROOT"
