param(
    [string]$Version,
    [switch]$LocalBuild
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$harnessRoot = Join-Path $repoRoot 'harness'

Set-Location $repoRoot

$desktopRelPath = 'harness/apps/desktop/package.json'
$desktopPkg = Get-Content -LiteralPath (Join-Path $repoRoot $desktopRelPath) -Encoding UTF8 -Raw | ConvertFrom-Json
$currentVer = $desktopPkg.version

$headVer = $null
try {
    $headJson = (& git show "HEAD:$desktopRelPath" 2>$null | Out-String)
    if ($LASTEXITCODE -eq 0 -and $headJson.Trim()) {
        $headVer = ($headJson | ConvertFrom-Json).version
    }
} catch {
    $headVer = $null
}

$alreadyBumped = ($headVer -ne $null) -and ($currentVer -ne $headVer) -and (-not $Version)

if ($alreadyBumped) {
    Write-Host ""
    Write-Host "==== Step 1: version already bumped ($headVer -> $currentVer), skipping auto-bump ====" -ForegroundColor Yellow
} else {
    Write-Host ""
    Write-Host "==== Step 1: bump version ====" -ForegroundColor Cyan
    if ($Version) {
        & (Join-Path $PSScriptRoot 'bump-version.ps1') -NewVersion $Version
    } else {
        & (Join-Path $PSScriptRoot 'bump-version.ps1')
    }
    if ($LASTEXITCODE -ne 0) { throw "bump-version.ps1 failed" }
}

$desktopPkg = Get-Content -LiteralPath (Join-Path $repoRoot $desktopRelPath) -Encoding UTF8 -Raw | ConvertFrom-Json
$newVersion = $desktopPkg.version
$tag = "v$newVersion"

Write-Host ""
Write-Host "==== Step 2: verify release notes ====" -ForegroundColor Cyan
$relNotesPath = Join-Path $repoRoot "docs/releases/$tag.md"
if (-not (Test-Path -LiteralPath $relNotesPath)) {
    throw "Missing release notes: $relNotesPath`nPlease create this file before releasing."
}
$notesContent = Get-Content -LiteralPath $relNotesPath -Encoding UTF8 -Raw
$placeholders = @(
    "待补充本次更新内容",
    "Automatic updates and feature enhancements"
)
$isPlaceholder = $false
foreach ($ph in $placeholders) {
    if ($notesContent -match [regex]::Escape($ph)) { $isPlaceholder = $true; break }
}
if ($isPlaceholder) {
    Write-Host ""
    Write-Host "  WARNING: Release notes still contain placeholder text." -ForegroundColor Yellow
    Write-Host "  File: $relNotesPath" -ForegroundColor Yellow
    Write-Host ""
    $confirm = Read-Host "  Continue releasing with placeholder notes? (y/N)"
    if ($confirm -ne 'y' -and $confirm -ne 'Y') {
        Write-Host "  Aborted. Please edit $relNotesPath and run 'pnpm run release' again." -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "  Release notes look good: $relNotesPath" -ForegroundColor Green
}

Write-Host ""
Write-Host "==== Step 3: preflight & regression checks ====" -ForegroundColor Cyan
Write-Host "  Running workflow security contracts..." -ForegroundColor DarkGray
& pnpm run test:workflows
if ($LASTEXITCODE -ne 0) { throw "test:workflows failed" }

Write-Host "  Running release artifact regressions..." -ForegroundColor DarkGray
& pnpm run test:release-artifacts
if ($LASTEXITCODE -ne 0) { throw "test:release-artifacts failed" }

Write-Host "  Running desktop updater unit tests..." -ForegroundColor DarkGray
& pnpm --dir $harnessRoot exec vitest run `
    apps/desktop/tests/update-github-feed.spec.ts `
    apps/desktop/tests/update-github-releases.spec.ts `
    apps/desktop/tests/update-github-updater.spec.ts `
    apps/desktop/tests/macos-signature.spec.ts
if ($LASTEXITCODE -ne 0) { throw "Desktop updater unit tests failed" }

Write-Host "  Checking Windows packaging toolchain..." -ForegroundColor DarkGray
& pnpm --dir $harnessRoot --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned -- --check
if ($LASTEXITCODE -ne 0) { throw "Packaging preflight check failed" }

if ($LocalBuild) {
    Write-Host ""
    Write-Host "==== Step 3b: local Windows x64 build ====" -ForegroundColor Cyan
    & (Join-Path $PSScriptRoot 'build-windows.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build-windows.ps1 failed" }
}

Write-Host ""
Write-Host "==== Step 4: git commit ====" -ForegroundColor Cyan
& git add -A
& git status --short
& git commit -m "release: $tag"
if ($LASTEXITCODE -ne 0) { throw "git commit failed" }

Write-Host ""
Write-Host "==== Step 5: git push ====" -ForegroundColor Cyan
$branch = (& git rev-parse --abbrev-ref HEAD).Trim()
& git push origin $branch
if ($LASTEXITCODE -ne 0) { throw "git push failed" }

Write-Host ""
Write-Host "Done! $tag committed and pushed to origin/$branch." -ForegroundColor Green
Write-Host "GitHub Actions (update-release.yml -> release.yml) will build Windows x64, macOS arm64, macOS x64 and publish $tag automatically." -ForegroundColor Green
Write-Host "Once published, existing desktop clients can check for updates and install $tag automatically." -ForegroundColor Green
