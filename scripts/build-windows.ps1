$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$harnessRoot = Join-Path $repoRoot 'harness'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

Write-Host "Building Bob Work Desktop (Windows x64)..."
& pnpm --dir $harnessRoot --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned
if ($LASTEXITCODE -ne 0) { throw "Electron Windows x64 build failed" }

$pkg = Get-Content -LiteralPath (Join-Path $harnessRoot 'apps/desktop/package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$version = $pkg.version
$srcDir = Join-Path $harnessRoot 'apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts'
$installer = Get-ChildItem -LiteralPath $srcDir -File -Filter 'bob-work-*-win-x64-unsigned.exe' | Select-Object -First 1
if (-not $installer) {
    throw "Expected unsigned Windows installer not found under $srcDir"
}

$outDir = Join-Path $repoRoot 'release/desktop-win-x64'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$installerName = "BobWork-$version-win-x64.exe"
$destInstaller = Join-Path $outDir $installerName
Copy-Item -LiteralPath $installer.FullName -Destination $destInstaller -Force

$hash = (Get-FileHash -LiteralPath $destInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText((Join-Path $outDir 'SHA256SUMS.txt'), "$hash  $installerName`n", $utf8NoBom)

Write-Host "Built installer: $destInstaller"
