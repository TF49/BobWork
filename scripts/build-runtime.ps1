param(
    [string]$HarnessDir,
    [ValidateSet('None', 'GZip', 'Brotli', 'Zstd')]
    [string]$Compress = 'GZip',
    [switch]$BuildArtifacts
)

# 从 DeepSeek Harness 源码构建 Windows x64 单文件运行时，并拷贝到 src-tauri/resources/runtime/。
# 用法：scripts/build-runtime.ps1 [-HarnessDir <harness 源码目录>] [-Compress <None|GZip|Brotli|Zstd>] [-BuildArtifacts]
# 前提：Node 24.22.3 以上（或 >=26.13.1）、pnpm 在 PATH 里；Harness 目录已执行过 pnpm install。
#       若未提前执行 pnpm run build:artifacts，可传入 -BuildArtifacts 自动构建。
# Windows 目前仅支持在 Windows x64 上构建 x64 运行时。

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot

if (-not $HarnessDir) {
    $HarnessDir = Join-Path $repoRoot 'harness'
}
$HarnessDir = [System.IO.Path]::GetFullPath($HarnessDir)

if (-not (Test-Path -LiteralPath (Join-Path $HarnessDir 'scripts/build-exe-for-python-sdk.ts') -PathType Leaf)) {
    throw "未找到 Harness 源码目录或缺少 scripts/build-exe-for-python-sdk.ts: $HarnessDir"
}

$arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
if ($arch -ne 'X64') {
    throw "Windows 运行时仅支持 x64 架构，当前系统架构为: $arch"
}

$outDir = Join-Path $repoRoot 'src-tauri/resources/runtime'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$buildFlag = if ($BuildArtifacts) { '--build-artifacts' } else { '--skip-build' }
$previousTelemetry = $env:DSH_TELEMETRY_DISABLED
$previousProfile = $env:DSH_BUILD_CLIENT_PROFILE
Push-Location $HarnessDir
try {
    $env:DSH_TELEMETRY_DISABLED = '1'
    $env:DSH_BUILD_CLIENT_PROFILE = 'official'
    pnpm exec tsx scripts/build-exe-for-python-sdk.ts $buildFlag --targets=node24-win-x64 "--compress=$Compress"
    if ($LASTEXITCODE -ne 0) {
        throw "构建 Harness 单文件运行时失败 (exit code: $LASTEXITCODE)"
    }
} finally {
    $env:DSH_TELEMETRY_DISABLED = $previousTelemetry
    $env:DSH_BUILD_CLIENT_PROFILE = $previousProfile
    Pop-Location
}

$product = Join-Path $HarnessDir 'dist-exe/deepseek-harness-sdk-runtime-win-x64.exe'
$ripgrep = Join-Path $HarnessDir 'dist-exe/deepseek-harness-sdk-runtime-win-x64-rg.exe'

foreach ($required in @($product, $ripgrep)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "未找到构建产物: $required"
    }
}

$destRuntime = Join-Path $outDir 'bob-work-runtime.exe'
$destRg = Join-Path $outDir 'bob-work-runtime-rg.exe'

Copy-Item -LiteralPath $product -Destination $destRuntime -Force
Copy-Item -LiteralPath $ripgrep -Destination $destRg -Force

Get-ChildItem -LiteralPath $outDir -File -Filter 'bob-work-runtime*' |
    Select-Object Name, @{ Name = 'SizeMB'; Expression = { [math]::Round($_.Length / 1MB, 1) } }
