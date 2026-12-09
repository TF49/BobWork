#!/usr/bin/env bash
# 从 DeepSeek Harness 源码构建单文件运行时，并拷贝到 src-tauri/resources/runtime/。
# 用法：scripts/build-runtime.sh [harness 源码目录] [--build-artifacts] [--target <target|arch>] [--compress <None|GZip|Brotli|Zstd>]
# 前提：Node 24.22.3 以上、pnpm 在 PATH 里；Harness 目录已执行过 pnpm install。
#       若未提前执行 pnpm run build:artifacts，可传入 --build-artifacts 自动构建。
# 只构建当前系统和对应架构；Windows 请使用 scripts/build-runtime.ps1。
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
src=""
build_flag="--skip-build"
target_arg=""
compress="GZip"

while [ $# -gt 0 ]; do
  case "$1" in
    --build-artifacts)
      build_flag="--build-artifacts"
      shift
      ;;
    --skip-build)
      build_flag="--skip-build"
      shift
      ;;
    --target)
      target_arg="${2:?--target requires a value}"
      shift 2
      ;;
    --target=*)
      target_arg="${1#--target=}"
      shift
      ;;
    --compress)
      compress="${2:?--compress requires a value}"
      shift 2
      ;;
    --compress=*)
      compress="${1#--compress=}"
      shift
      ;;
    -*)
      echo "未知参数: $1" >&2
      exit 1
      ;;
    *)
      if [ -z "$src" ]; then
        src="$1"
      else
        echo "多余的位置参数: $1" >&2
        exit 1
      fi
      shift
      ;;
  esac
done

if [ -z "$src" ]; then
  src="$here/harness"
fi
if [ ! -f "$src/scripts/build-exe-for-python-sdk.ts" ]; then
  echo "未找到 Harness 源码目录或缺少 scripts/build-exe-for-python-sdk.ts: $src" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) platform=macos ;;
  Linux) platform=linux ;;
  *) echo "此脚本不支持当前系统" >&2; exit 1 ;;
esac

if [ -n "$target_arg" ]; then
  case "$target_arg" in
    aarch64-apple-darwin|aarch64-unknown-linux-gnu|arm64|aarch64) arch=arm64 ;;
    x86_64-apple-darwin|x86_64-unknown-linux-gnu|x64|x86_64) arch=x64 ;;
    *) echo "不支持的目标架构: $target_arg" >&2; exit 1 ;;
  esac
else
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) echo "不支持的架构" >&2; exit 1 ;;
  esac
fi

out="$here/src-tauri/resources/runtime"

(
  cd "$src"
  DSH_TELEMETRY_DISABLED=1 DSH_BUILD_CLIENT_PROFILE=official \
    pnpm exec tsx scripts/build-exe-for-python-sdk.ts "$build_flag" "--targets=node24-$platform-$arch" "--compress=$compress"
)

product="$src/dist-exe/deepseek-harness-sdk-runtime-$platform-$arch"
mkdir -p "$out"
rm -f "$out/bob-work-runtime" "$out/bob-work-runtime-rg" "$out/bob-work-runtime-spawn-helper"
cp "$product" "$out/bob-work-runtime"
cp "$product-rg" "$out/bob-work-runtime-rg"
if [ -f "$product-spawn-helper" ]; then cp "$product-spawn-helper" "$out/bob-work-runtime-spawn-helper"; fi
chmod 755 "$out"/bob-work-runtime*
ls -lh "$out"
