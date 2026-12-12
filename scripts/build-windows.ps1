$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$harnessRoot = Join-Path $repoRoot 'harness'

Write-Host "Building Bob Work Desktop (Windows x64)..."
& pnpm --dir $harnessRoot --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned
if ($LASTEXITCODE -ne 0) { throw "Electron Windows x64 build failed" }

$pkg = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$tag = "v$($pkg.version)"

& (Join-Path $PSScriptRoot 'package-release.ps1') -Tag $tag
if ($LASTEXITCODE -ne 0) { throw "package-release.ps1 failed" }
