#!/usr/bin/env bash
# 从 DeepSeek Harness 源码构建单文件运行时，并拷贝到 src-tauri/resources/runtime/。
# 用法：scripts/build-runtime.sh <harness 源码目录>
# 前提：Node 24.22.3 以上、pnpm 在 PATH 里；Harness 目录已执行过 pnpm install 和 pnpm run build:artifacts。
# 只构建当前系统和架构；Windows 需在 Windows x64 上构建。
set -euo pipefail

src="${1:?用法：scripts/build-runtime.sh <harness 源码目录>}"
here="$(cd "$(dirname "$0")/.." && pwd)"
out="$here/src-tauri/resources/runtime"

(cd "$src" && pnpm exec tsx scripts/build-exe-for-python-sdk.ts --skip-build --compress=GZip)

case "$(uname -s)" in
  Darwin) platform=macos ;;
  Linux) platform=linux ;;
  *) echo "此脚本不支持当前系统" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo "不支持的架构" >&2; exit 1 ;;
esac

product="$src/dist-exe/deepseek-harness-sdk-runtime-$platform-$arch"
mkdir -p "$out"
cp "$product" "$out/bob-work-runtime"
cp "$product-rg" "$out/bob-work-runtime-rg"
if [ -f "$product-spawn-helper" ]; then cp "$product-spawn-helper" "$out/bob-work-runtime-spawn-helper"; fi
chmod 755 "$out"/bob-work-runtime*
ls -lh "$out"
